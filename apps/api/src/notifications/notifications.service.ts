import { Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { notifications, pushSubscriptions, type Transaction, users } from '@wellbuddy/db';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { requireCompanyContext, runWithContext } from '../common/request-context.js';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import { JobsService } from '../jobs/jobs.service.js';
import type { MailMessage } from '../mail/mail.service.js';
import { renderMail } from '../mail/templates.js';
import { PushService } from './push.service.js';

export interface NotifyInput {
  userIds: string[];
  kind: string;
  title: string;
  body?: string | null;
  /** 웹 경로(/approval/docs/…) */
  link?: string | null;
}

/** 트랜잭션 안에서 넣은 알림. 커밋 뒤 dispatch 로 메일·푸시를 보낸다 */
export interface PendingNotice extends NotifyInput {
  companyId: string;
}

interface PushJob {
  companyId: string;
  userIds: string[];
  title: string;
  body: string | null;
  link: string | null;
}

/**
 * 알림(P5-07): 앱 안 알림(종) + 이메일 + 웹 푸시.
 * 업무 트랜잭션 안에서 notifyIn 으로 알림 행을 넣고, 커밋이 끝난 뒤 dispatch 로 메일·푸시를 큐에 넣는다
 * (트랜잭션이 되돌려지면 메일도 나가지 않는다).
 */
@Injectable()
export class NotificationsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly jobs: JobsService,
    private readonly push: PushService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.jobs.register<PushJob>('mail', 'push', (job) => this.sendPush(job));
  }

  async notifyIn(tx: Transaction, inputs: NotifyInput[]): Promise<PendingNotice[]> {
    const { companyId } = requireCompanyContext();
    const rows = inputs.flatMap((n) =>
      [...new Set(n.userIds)].map((userId) => ({
        companyId,
        userId,
        kind: n.kind,
        title: n.title,
        body: n.body ?? null,
        link: n.link ?? null,
      })),
    );
    if (rows.length) await tx.insert(notifications).values(rows);
    return inputs.filter((n) => n.userIds.length).map((n) => ({ ...n, companyId }));
  }

  /** 커밋 뒤: 메일과 푸시를 보낸다(실패해도 업무는 그대로) */
  async dispatch(pending: PendingNotice[]) {
    for (const n of pending) {
      const ids = [...new Set(n.userIds)];
      const recipients = await this.db.db
        .select({ id: users.id, email: users.email, name: users.name })
        .from(users)
        .where(inArray(users.id, ids));
      const url = n.link ? `${this.config.webOrigin}${n.link}` : this.config.webOrigin;
      for (const r of recipients) {
        const mail = renderMail({
          title: n.title,
          paragraphs: [`${r.name}님,`, ...(n.body ? [n.body] : [])],
          action: { label: '열어 보기', url },
        });
        await this.jobs
          .enqueue('mail', 'send', {
            to: r.email,
            subject: `[WellBuddy] ${n.title}`,
            ...mail,
          } satisfies MailMessage)
          .catch(() => undefined);
      }
      if (this.push.publicKey) {
        await this.jobs
          .enqueue('mail', 'push', {
            companyId: n.companyId,
            userIds: ids,
            title: n.title,
            body: n.body ?? null,
            link: n.link ?? null,
          } satisfies PushJob)
          .catch(() => undefined);
      }
    }
  }

  private async sendPush(job: PushJob) {
    await runWithContext({ companyId: job.companyId }, () =>
      this.db.tenant(async (tx) => {
        const subs = await tx
          .select()
          .from(pushSubscriptions)
          .where(inArray(pushSubscriptions.userId, job.userIds));
        for (const s of subs) {
          const r = await this.push.send(s, { title: job.title, body: job.body, link: job.link });
          if (r === 'gone')
            await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
        }
      }),
    );
  }

  // ── 내 알림 ───────────────────────────────────────────

  async list(unreadOnly = false) {
    const { userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            unreadOnly ? isNull(notifications.readAt) : undefined,
          ),
        )
        .orderBy(desc(notifications.createdAt))
        .limit(50);
      return rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        title: n.title,
        body: n.body,
        link: n.link,
        read: !!n.readAt,
        createdAt: n.createdAt.toISOString(),
      }));
    });
  }

  async unreadCount() {
    const { userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const [row] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(notifications)
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
      return { unread: row?.n ?? 0 };
    });
  }

  async markRead(id: string) {
    const { userId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      const updated = await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
        .returning({ id: notifications.id });
      if (!updated.length) throw new NotFoundException();
    });
    return this.unreadCount();
  }

  async markAllRead() {
    const { userId } = requireCompanyContext();
    await this.db.tenant((tx) =>
      tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt))),
    );
    return { unread: 0 };
  }

  /** 같은 링크(문서)의 알림을 읽음으로(문서를 열면 호출) */
  async markLinkReadIn(tx: Transaction, link: string) {
    const { userId } = requireCompanyContext();
    await tx
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.link, link),
          isNull(notifications.readAt),
        ),
      );
  }

  // ── 웹 푸시 구독 ──────────────────────────────────────

  pushKey() {
    return { publicKey: this.push.publicKey };
  }

  async subscribe(
    input: { endpoint: string; keys: { p256dh: string; auth: string } },
    userAgent?: string,
  ) {
    const { companyId, userId } = requireCompanyContext();
    await this.db.tenant((tx) =>
      tx
        .insert(pushSubscriptions)
        .values({
          companyId,
          userId,
          endpoint: input.endpoint,
          p256dh: input.keys.p256dh,
          auth: input.keys.auth,
          userAgent: userAgent?.slice(0, 300) ?? null,
        })
        .onConflictDoUpdate({
          target: [pushSubscriptions.companyId, pushSubscriptions.endpoint],
          set: { userId, p256dh: input.keys.p256dh, auth: input.keys.auth },
        }),
    );
    return { subscribed: true };
  }

  async unsubscribe(endpoint: string) {
    const { userId } = requireCompanyContext();
    await this.db.tenant((tx) =>
      tx
        .delete(pushSubscriptions)
        .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId))),
    );
    return { subscribed: false };
  }
}
