import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  boards,
  fileObjects,
  postAttachments,
  postComments,
  postReads,
  posts,
  type Transaction,
} from '@wellbuddy/db';
import {
  type BoardInput,
  type BoardUpdateInput,
  type CommentInput,
  hasPermission,
  type PostInput,
  type PostListQuery,
  type PostUpdateInput,
} from '@wellbuddy/shared';
import { and, asc, count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { isUniqueViolation } from '../common/db-errors.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { peopleIn } from '../hr/people.js';
import {
  NotificationsService,
  type PendingNotice,
} from '../notifications/notifications.service.js';

type BoardRow = typeof boards.$inferSelect;
type PostRow = typeof posts.$inferSelect;

/** 처음 쓸 때 만드는 기본 게시판 */
const DEFAULT_BOARDS = [
  { code: 'notice', name: '공지사항', kind: 'notice' as const, sortOrder: 0 },
  { code: 'free', name: '자유게시판', kind: 'general' as const, sortOrder: 10 },
];

const postLink = (id: string) => `/hr/boards/posts/${id}`;

/**
 * 게시판(P5-11): 공지사항·자유게시판(+직접 만든 게시판), 글·첨부·댓글·읽음 수.
 * - 공지 게시판 글쓰기·상단 고정·게시판 관리는 인사 관리(hr 변경) 권한, 일반 게시판은 구성원 누구나.
 * - 글·댓글은 쓴 사람이 고치고 지운다(인사 관리 권한자는 지울 수 있다).
 */
@Injectable()
export class BoardsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private manager() {
    return hasPermission(requireCompanyContext().permissions, 'hr', 'write');
  }

  private canWrite(board: BoardRow) {
    return board.isActive && (board.kind === 'general' || this.manager());
  }

  async ensureDefaultsIn(tx: Transaction) {
    const { companyId } = requireCompanyContext();
    await tx
      .insert(boards)
      .values(DEFAULT_BOARDS.map((b) => ({ ...b, companyId })))
      .onConflictDoNothing();
  }

  // ── 게시판 ───────────────────────────────────────────

  async listBoards() {
    return this.db.tenant(async (tx) => {
      await this.ensureDefaultsIn(tx);
      const rows = await tx
        .select({ b: boards, postCount: count(posts.id) })
        .from(boards)
        .leftJoin(posts, eq(posts.boardId, boards.id))
        .groupBy(boards.id)
        .orderBy(asc(boards.sortOrder), asc(boards.createdAt));
      const manager = this.manager();
      return rows
        .filter(({ b }) => b.isActive || manager)
        .map(({ b, postCount }) => ({
          id: b.id,
          code: b.code,
          name: b.name,
          kind: b.kind,
          sortOrder: b.sortOrder,
          isActive: b.isActive,
          postCount,
          canWrite: this.canWrite(b),
        }));
    });
  }

  async createBoard(input: BoardInput) {
    const { companyId } = requireCompanyContext();
    try {
      await this.db.tenant(async (tx) => {
        const [row] = await tx
          .insert(boards)
          .values({ companyId, ...input })
          .returning();
        await this.audit.record(
          { action: 'board.create', entity: 'board', entityId: row!.id, after: row },
          tx,
        );
      });
    } catch (e) {
      throw this.boardError(e);
    }
    return this.listBoards();
  }

  async updateBoard(id: string, input: BoardUpdateInput) {
    try {
      await this.db.tenant(async (tx) => {
        const [before] = await tx.select().from(boards).where(eq(boards.id, id));
        if (!before) throw new NotFoundException();
        if (before.code && input.isActive === false) {
          throw new AppException('BOARD_BUILTIN', '기본 게시판은 끌 수 없습니다.');
        }
        if (!Object.keys(input).length) return;
        const [after] = await tx.update(boards).set(input).where(eq(boards.id, id)).returning();
        await this.audit.record(
          { action: 'board.update', entity: 'board', entityId: id, before, after },
          tx,
        );
      });
    } catch (e) {
      throw this.boardError(e);
    }
    return this.listBoards();
  }

  private boardError(e: unknown) {
    if (isUniqueViolation(e)) {
      return new AppException(
        'BOARD_NAME_TAKEN',
        '같은 이름의 게시판이 있습니다.',
        HttpStatus.CONFLICT,
      );
    }
    return e;
  }

  // ── 글 ──────────────────────────────────────────────

  async listPosts(query: PostListQuery) {
    const { userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      await this.ensureDefaultsIn(tx);
      const like = query.q ? `%${query.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
      const rows = await tx
        .select({
          p: posts,
          boardName: boards.name,
          boardKind: boards.kind,
          comments: sql<number>`(select count(*)::int from ${postComments} c where c.post_id = ${posts.id})`,
          reads: sql<number>`(select count(*)::int from ${postReads} r where r.post_id = ${posts.id})`,
          read: sql<boolean>`exists (select 1 from ${postReads} r where r.post_id = ${posts.id} and r.user_id = ${userId})`,
          files: sql<number>`(select count(*)::int from ${postAttachments} a where a.post_id = ${posts.id})`,
        })
        .from(posts)
        .innerJoin(boards, eq(boards.id, posts.boardId))
        .where(
          and(
            eq(boards.isActive, true),
            query.boardId ? eq(posts.boardId, query.boardId) : undefined,
            query.kind ? eq(boards.kind, query.kind) : undefined,
            like ? or(ilike(posts.title, like), ilike(posts.body, like)) : undefined,
          ),
        )
        .orderBy(desc(posts.pinned), desc(posts.createdAt))
        .limit(query.limit);
      const people = await peopleIn(
        tx,
        rows.map((r) => r.p.authorUserId),
      );
      return rows.map(({ p, boardName, boardKind, comments, reads, read, files }) => ({
        id: p.id,
        boardId: p.boardId,
        boardName,
        boardKind,
        title: p.title,
        pinned: p.pinned,
        author: p.authorUserId ? (people.get(p.authorUserId)?.name ?? null) : null,
        createdAt: p.createdAt.toISOString(),
        commentCount: comments,
        readCount: reads,
        read,
        attachmentCount: files,
      }));
    });
  }

  async createPost(input: PostInput) {
    const { companyId, userId } = requireCompanyContext();
    const id = await this.db.tenant(async (tx) => {
      const board = await this.boardIn(tx, input.boardId);
      if (!this.canWrite(board)) {
        throw new AppException(
          'BOARD_READ_ONLY',
          board.isActive
            ? `${board.name}에는 관리자만 글을 쓸 수 있습니다.`
            : '사용하지 않는 게시판입니다.',
          HttpStatus.FORBIDDEN,
        );
      }
      if (input.pinned && !this.manager()) this.pinForbidden();
      const [row] = await tx
        .insert(posts)
        .values({
          companyId,
          boardId: board.id,
          authorUserId: userId,
          title: input.title,
          body: input.body,
          pinned: input.pinned,
        })
        .returning();
      await this.attachIn(tx, row!.id, input.attachmentIds ?? []);
      await this.audit.record(
        { action: 'post.create', entity: 'post', entityId: row!.id, after: row },
        tx,
      );
      return row!.id;
    });
    return this.getPost(id);
  }

  async getPost(id: string) {
    const { companyId, userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const [row] = await tx
        .select({ p: posts, b: boards })
        .from(posts)
        .innerJoin(boards, eq(boards.id, posts.boardId))
        .where(eq(posts.id, id));
      if (!row) throw new NotFoundException();
      const { p, b } = row;
      if (!b.isActive && !this.manager()) throw new NotFoundException();
      // 읽음 표시(처음 한 번)
      await tx.insert(postReads).values({ companyId, postId: id, userId }).onConflictDoNothing();
      const [{ reads } = { reads: 0 }] = await tx
        .select({ reads: count() })
        .from(postReads)
        .where(eq(postReads.postId, id));
      const comments = await tx
        .select()
        .from(postComments)
        .where(eq(postComments.postId, id))
        .orderBy(asc(postComments.createdAt));
      const files = await tx
        .select({
          id: fileObjects.id,
          filename: fileObjects.filename,
          mimeType: fileObjects.mimeType,
          sizeBytes: fileObjects.sizeBytes,
        })
        .from(postAttachments)
        .innerJoin(fileObjects, eq(fileObjects.id, postAttachments.fileId))
        .where(eq(postAttachments.postId, id))
        .orderBy(asc(postAttachments.createdAt));
      const people = await peopleIn(tx, [p.authorUserId, ...comments.map((c) => c.authorUserId)]);
      const name = (uid: string | null) => (uid ? (people.get(uid)?.name ?? null) : null);
      const manager = this.manager();
      const mine = p.authorUserId === userId;
      return {
        id: p.id,
        boardId: b.id,
        boardName: b.name,
        boardKind: b.kind,
        title: p.title,
        body: p.body,
        pinned: p.pinned,
        author: name(p.authorUserId),
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
        readCount: reads,
        attachments: files.map((f) => ({ ...f, sizeBytes: Number(f.sizeBytes) })),
        comments: comments.map((c) => ({
          id: c.id,
          author: name(c.authorUserId),
          body: c.body,
          createdAt: c.createdAt.toISOString(),
          canDelete: c.authorUserId === userId || manager,
        })),
        my: { canEdit: mine, canDelete: mine || manager, canPin: manager },
      };
    });
  }

  async updatePost(id: string, input: PostUpdateInput) {
    await this.db.tenant(async (tx) => {
      const before = await this.ownPostIn(tx, id, 'edit');
      if (input.pinned !== undefined && input.pinned !== before.pinned && !this.manager()) {
        this.pinForbidden();
      }
      const { attachmentIds, ...patch } = input;
      const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      if (Object.keys(set).length) {
        await tx
          .update(posts)
          .set({ ...set, updatedAt: new Date() })
          .where(eq(posts.id, id));
      }
      if (attachmentIds) {
        await tx.delete(postAttachments).where(eq(postAttachments.postId, id));
        await this.attachIn(tx, id, attachmentIds);
      }
      await this.audit.record(
        { action: 'post.update', entity: 'post', entityId: id, before, after: input },
        tx,
      );
    });
    return this.getPost(id);
  }

  async removePost(id: string) {
    await this.db.tenant(async (tx) => {
      const before = await this.ownPostIn(tx, id, 'delete');
      await tx.delete(posts).where(eq(posts.id, id));
      await this.audit.record({ action: 'post.delete', entity: 'post', entityId: id, before }, tx);
    });
  }

  // ── 댓글 ─────────────────────────────────────────────

  async addComment(postId: string, input: CommentInput) {
    const { companyId, userId } = requireCompanyContext();
    let pending: PendingNotice[] = [];
    await this.db.tenant(async (tx) => {
      const [p] = await tx.select().from(posts).where(eq(posts.id, postId));
      if (!p) throw new NotFoundException();
      await tx
        .insert(postComments)
        .values({ companyId, postId, authorUserId: userId, body: input.body });
      if (p.authorUserId && p.authorUserId !== userId) {
        const people = await peopleIn(tx, [userId]);
        pending = await this.notifications.notifyIn(tx, [
          {
            userIds: [p.authorUserId],
            kind: 'post.comment',
            title: `새 댓글: ${p.title}`,
            body: `${people.get(userId)?.name ?? ''}: ${input.body.slice(0, 100)}`,
            link: postLink(postId),
          },
        ]);
      }
    });
    await this.notifications.dispatch(pending);
    return this.getPost(postId);
  }

  async removeComment(id: string) {
    const { userId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      const [c] = await tx.select().from(postComments).where(eq(postComments.id, id));
      if (!c) throw new NotFoundException();
      if (c.authorUserId !== userId && !this.manager()) {
        throw new AppException('NOT_AUTHOR', '쓴 사람만 지울 수 있습니다.', HttpStatus.FORBIDDEN);
      }
      await tx.delete(postComments).where(eq(postComments.id, id));
    });
  }

  // ── 내부 ─────────────────────────────────────────────

  private async boardIn(tx: Transaction, id: string) {
    const [board] = await tx.select().from(boards).where(eq(boards.id, id));
    if (!board) throw new AppException('BOARD_NOT_FOUND', '게시판을 찾을 수 없습니다.');
    return board;
  }

  /** 고치기는 쓴 사람만, 지우기는 쓴 사람·인사 관리 권한자 */
  private async ownPostIn(tx: Transaction, id: string, op: 'edit' | 'delete'): Promise<PostRow> {
    const { userId } = requireCompanyContext();
    const [p] = await tx.select().from(posts).where(eq(posts.id, id)).for('update');
    if (!p) throw new NotFoundException();
    if (p.authorUserId !== userId && !(op === 'delete' && this.manager())) {
      throw new AppException(
        'NOT_AUTHOR',
        op === 'edit' ? '쓴 사람만 고칠 수 있습니다.' : '쓴 사람만 지울 수 있습니다.',
        HttpStatus.FORBIDDEN,
      );
    }
    return p;
  }

  private pinForbidden(): never {
    throw new AppException(
      'PIN_FORBIDDEN',
      '상단 고정은 인사 관리 권한자만 할 수 있습니다.',
      HttpStatus.FORBIDDEN,
    );
  }

  private async attachIn(tx: Transaction, postId: string, fileIds: string[]) {
    const { companyId } = requireCompanyContext();
    const ids = [...new Set(fileIds)];
    if (!ids.length) return;
    const found = await tx
      .select({ id: fileObjects.id })
      .from(fileObjects)
      .where(inArray(fileObjects.id, ids));
    if (found.length !== ids.length) {
      throw new AppException('FILE_NOT_FOUND', '첨부 파일을 찾을 수 없습니다.');
    }
    await tx
      .insert(postAttachments)
      .values(ids.map((fileId) => ({ companyId, postId, fileId })))
      .onConflictDoNothing();
  }
}
