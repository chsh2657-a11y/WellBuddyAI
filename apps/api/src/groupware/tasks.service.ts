import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { taskComments, tasks, type Transaction } from '@wellbuddy/db';
import {
  type CommentInput,
  hasPermission,
  TASK_STATUS_LABELS,
  type TaskInput,
  type TaskListQuery,
  type TaskUpdateInput,
} from '@wellbuddy/shared';
import { and, asc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { todayKst } from '../common/dates.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { assertMemberIn, membersIn, peopleIn } from '../hr/people.js';
import {
  type NotifyInput,
  NotificationsService,
  type PendingNotice,
} from '../notifications/notifications.service.js';

type TaskRow = typeof tasks.$inferSelect;

const taskLink = (id: string) => `/hr/tasks?open=${id}`;
const PRIORITY_ORDER = sql`case ${tasks.priority} when 'high' then 0 when 'normal' then 1 else 2 end`;

/**
 * 업무관리(P5-13): 할 일을 담당자에게 맡기고 상태(할 일·진행 중·완료)를 바꾼다.
 * - 업무는 요청자·담당자(와 인사 관리 권한자)만 본다.
 * - 내용·담당자·마감은 요청자가, 상태는 담당자·요청자가 바꾼다.
 * - 맡기거나 담당이 바뀌면 담당자에게, 담당자가 상태를 바꾸면 요청자에게 알린다.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private manager() {
    return hasPermission(requireCompanyContext().permissions, 'hr', 'write');
  }

  /** 업무 배정용 구성원 목록 */
  async people() {
    return this.db.tenant((tx) => membersIn(tx));
  }

  async list(query: TaskListQuery) {
    const { userId } = requireCompanyContext();
    if (query.box === 'all' && !this.manager()) {
      throw new AppException(
        'TASKS_FORBIDDEN',
        '전체 업무는 인사 관리 권한자만 봅니다.',
        HttpStatus.FORBIDDEN,
      );
    }
    return this.db.tenant(async (tx) => {
      const like = query.q ? `%${query.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
      const rows = await tx
        .select({
          t: tasks,
          comments: sql<number>`(select count(*)::int from ${taskComments} c where c.task_id = ${tasks.id})`,
        })
        .from(tasks)
        .where(
          and(
            query.box === 'mine'
              ? eq(tasks.assigneeUserId, userId)
              : query.box === 'requested'
                ? and(eq(tasks.requesterUserId, userId), ne(tasks.assigneeUserId, userId))
                : undefined,
            like ? or(ilike(tasks.title, like), ilike(tasks.description, like)) : undefined,
          ),
        )
        .orderBy(sql`${tasks.dueDate} asc nulls last`, PRIORITY_ORDER, asc(tasks.createdAt));
      const people = await peopleIn(
        tx,
        rows.flatMap((r) => [r.t.assigneeUserId, r.t.requesterUserId]),
      );
      return rows.map(({ t, comments }) => this.row(t, people, comments));
    });
  }

  async get(id: string) {
    return this.db.tenant(async (tx) => {
      const t = await this.visibleIn(tx, id);
      const comments = await tx
        .select()
        .from(taskComments)
        .where(eq(taskComments.taskId, id))
        .orderBy(asc(taskComments.createdAt));
      const people = await peopleIn(tx, [
        t.assigneeUserId,
        t.requesterUserId,
        ...comments.map((c) => c.authorUserId),
      ]);
      return {
        ...this.row(t, people, comments.length),
        description: t.description,
        comments: comments.map((c) => ({
          id: c.id,
          author: c.authorUserId ? (people.get(c.authorUserId)?.name ?? null) : null,
          body: c.body,
          createdAt: c.createdAt.toISOString(),
        })),
      };
    });
  }

  async create(input: TaskInput) {
    const { companyId, userId } = requireCompanyContext();
    const pending: PendingNotice[] = [];
    const id = await this.db.tenant(async (tx) => {
      await assertMemberIn(tx, input.assigneeUserId);
      const [row] = await tx
        .insert(tasks)
        .values({
          companyId,
          title: input.title,
          description: input.description ?? null,
          assigneeUserId: input.assigneeUserId,
          requesterUserId: userId,
          dueDate: input.dueDate ?? null,
          priority: input.priority,
        })
        .returning();
      await this.audit.record(
        { action: 'task.create', entity: 'task', entityId: row!.id, after: row },
        tx,
      );
      if (row!.assigneeUserId !== userId) {
        pending.push(...(await this.notifyIn(tx, [this.assignedNotice(row!)])));
      }
      return row!.id;
    });
    await this.notifications.dispatch(pending);
    return this.get(id);
  }

  async update(id: string, input: TaskUpdateInput) {
    const { userId } = requireCompanyContext();
    const pending: PendingNotice[] = [];
    await this.db.tenant(async (tx) => {
      const before = await this.visibleIn(tx, id, true);
      const requester = before.requesterUserId === userId || this.manager();
      const { status, ...fields } = input;
      const changes = Object.fromEntries(
        Object.entries(fields).filter(([, v]) => v !== undefined),
      ) as Partial<TaskRow>;
      if (Object.keys(changes).length && !requester) {
        throw new AppException(
          'TASK_FORBIDDEN',
          '업무 내용·담당자·마감은 요청한 사람이 바꿉니다.',
          HttpStatus.FORBIDDEN,
        );
      }
      if (changes.assigneeUserId) await assertMemberIn(tx, changes.assigneeUserId);
      if (status !== undefined && status !== before.status) {
        changes.status = status;
        changes.completedAt = status === 'done' ? new Date() : null;
      }
      if (!Object.keys(changes).length) return;
      const [after] = await tx.update(tasks).set(changes).where(eq(tasks.id, id)).returning();
      await this.audit.record(
        { action: 'task.update', entity: 'task', entityId: id, before, after },
        tx,
      );
      const notices: NotifyInput[] = [];
      if (after!.assigneeUserId !== before.assigneeUserId && after!.assigneeUserId !== userId) {
        notices.push(this.assignedNotice(after!));
      }
      if (after!.status !== before.status) {
        // 상태를 바꾼 사람이 아닌 쪽(요청자 또는 담당자)에게
        const other = [after!.requesterUserId, after!.assigneeUserId].filter(
          (u): u is string => !!u && u !== userId,
        );
        if (other.length) {
          const people = await peopleIn(tx, [userId]);
          notices.push({
            userIds: other,
            kind: 'task.status',
            title: `업무 ${TASK_STATUS_LABELS[after!.status]}: ${after!.title}`,
            body: `${people.get(userId)?.name ?? ''}님이 상태를 "${TASK_STATUS_LABELS[after!.status]}"(으)로 바꿨습니다.`,
            link: taskLink(id),
          });
        }
      }
      pending.push(...(await this.notifyIn(tx, notices)));
    });
    await this.notifications.dispatch(pending);
    return this.get(id);
  }

  async remove(id: string) {
    const { userId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      const before = await this.visibleIn(tx, id, true);
      if (before.requesterUserId !== userId && !this.manager()) {
        throw new AppException(
          'TASK_FORBIDDEN',
          '요청한 사람만 지울 수 있습니다.',
          HttpStatus.FORBIDDEN,
        );
      }
      await tx.delete(tasks).where(eq(tasks.id, id));
      await this.audit.record({ action: 'task.delete', entity: 'task', entityId: id, before }, tx);
    });
  }

  async addComment(id: string, input: CommentInput) {
    const { companyId, userId } = requireCompanyContext();
    const pending: PendingNotice[] = [];
    await this.db.tenant(async (tx) => {
      const t = await this.visibleIn(tx, id);
      await tx
        .insert(taskComments)
        .values({ companyId, taskId: id, authorUserId: userId, body: input.body });
      const other = [t.requesterUserId, t.assigneeUserId].filter(
        (u): u is string => !!u && u !== userId,
      );
      if (other.length) {
        const people = await peopleIn(tx, [userId]);
        pending.push(
          ...(await this.notifyIn(tx, [
            {
              userIds: other,
              kind: 'task.comment',
              title: `업무 댓글: ${t.title}`,
              body: `${people.get(userId)?.name ?? ''}: ${input.body.slice(0, 100)}`,
              link: taskLink(id),
            },
          ])),
        );
      }
    });
    await this.notifications.dispatch(pending);
    return this.get(id);
  }

  // ── 내부 ─────────────────────────────────────────────

  private row(
    t: TaskRow,
    people: Map<string, { name: string; department: string | null }>,
    commentCount: number,
  ) {
    const { userId } = requireCompanyContext();
    const person = (uid: string | null) =>
      uid && people.get(uid)
        ? { id: uid, name: people.get(uid)!.name, department: people.get(uid)!.department }
        : null;
    const requester = t.requesterUserId === userId || this.manager();
    return {
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      dueDate: t.dueDate,
      overdue: t.status !== 'done' && !!t.dueDate && t.dueDate < todayKst(),
      assignee: person(t.assigneeUserId),
      requester: person(t.requesterUserId),
      commentCount,
      completedAt: t.completedAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
      my: {
        canEdit: requester,
        canChangeStatus: requester || t.assigneeUserId === userId,
        canDelete: requester,
      },
    };
  }

  /** 요청자·담당자·인사 관리 권한자만 본다(나머지에겐 없는 업무) */
  private async visibleIn(tx: Transaction, id: string, lock = false) {
    const { userId } = requireCompanyContext();
    const q = tx.select().from(tasks).where(eq(tasks.id, id));
    const [t] = lock ? await q.for('update') : await q;
    if (!t || (t.assigneeUserId !== userId && t.requesterUserId !== userId && !this.manager())) {
      throw new NotFoundException();
    }
    return t;
  }

  private assignedNotice(t: TaskRow): NotifyInput {
    return {
      userIds: [t.assigneeUserId],
      kind: 'task.assigned',
      title: `새 업무: ${t.title}`,
      body: t.dueDate ? `마감 ${t.dueDate}` : null,
      link: taskLink(t.id),
    };
  }

  private notifyIn(tx: Transaction, notices: NotifyInput[]) {
    return notices.length ? this.notifications.notifyIn(tx, notices) : Promise.resolve([]);
  }
}
