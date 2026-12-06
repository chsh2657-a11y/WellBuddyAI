import { Injectable, NotFoundException } from '@nestjs/common';
import { partners, salesActivities, tradeDocs, type Transaction, users } from '@wellbuddy/db';
import {
  SALES_ACTIVITY_KIND_LABELS,
  type SalesActivityInput,
  type SalesActivityUpdateInput,
  TRADE_DOC_KIND_LABELS,
} from '@wellbuddy/shared';
import { and, asc, desc, eq, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import { FiscalYearsService } from '../accounting/fiscal-years.service.js';
import { ReportsService } from '../accounting/reports.service.js';
import { AuditService } from '../audit/audit.service.js';
import { todayKst } from '../common/dates.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';

type ActivityRow = typeof salesActivities.$inferSelect;

/** 판매 쪽 문서(거래처 상세의 최근 문서) */
const SALES_KINDS = ['quote', 'sales_order', 'shipment', 'sale', 'sales_return'] as const;

/**
 * 영업 거래처 관리(P3-15): 매출처별 미수금·올해 매출·진행 중 견적/주문과 영업 활동(이력·다음 할 일).
 * 미수금은 장부(외상매출금·받을어음·미수금)의 거래처별 잔액과 연령 구간을 그대로 쓴다.
 */
@Injectable()
export class CrmService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly reports: ReportsService,
    private readonly fiscal: FiscalYearsService,
  ) {}

  /** 매출처 목록: 미수금 많은 순 */
  async customers(date = todayKst()) {
    const aging = await this.reports.aging('receivable', date);
    const receivable = new Map(aging.rows.filter((r) => r.partnerId).map((r) => [r.partnerId!, r]));
    const rows = await this.db.tenant(async (tx) => {
      const list = await tx
        .select({
          id: partners.id,
          code: partners.code,
          name: partners.name,
          bizRegNo: partners.bizRegNo,
        })
        .from(partners)
        .where(
          or(
            and(inArray(partners.kind, ['customer', 'both']), eq(partners.isActive, true)),
            receivable.size ? inArray(partners.id, [...receivable.keys()]) : undefined,
          ),
        );
      const stats = await this.statsIn(
        tx,
        list.map((p) => p.id),
        date,
      );
      return list.map((p) => ({ ...p, ...stats.get(p.id)! }));
    });
    const ko = (a: string, b: string) => a.localeCompare(b, 'ko');
    const result = rows
      .map((p) => {
        const r = receivable.get(p.id);
        const buckets = r?.buckets ?? aging.bucketLabels.map(() => 0);
        return {
          partnerId: p.id,
          code: p.code,
          name: p.name,
          bizRegNo: p.bizRegNo,
          receivable: r?.balance ?? 0,
          /** 30일을 넘긴 미수금 */
          overdue: buckets.slice(1).reduce((s, v) => s + v, 0),
          buckets,
          yearSales: p.yearSales,
          lastSaleDate: p.lastSaleDate,
          openOrders: p.openOrders,
          lastActivityDate: p.lastActivityDate,
          nextAction: p.nextAction,
        };
      })
      .sort((a, b) => b.receivable - a.receivable || ko(a.name, b.name));
    return {
      date,
      bucketLabels: aging.bucketLabels,
      rows: result,
      totals: {
        receivable: result.reduce((s, r) => s + r.receivable, 0),
        overdue: result.reduce((s, r) => s + r.overdue, 0),
        yearSales: result.reduce((s, r) => s + r.yearSales, 0),
      },
    };
  }

  /** 거래처 상세: 요약·최근 판매 문서·영업 활동 */
  async customer(partnerId: string, date = todayKst()) {
    const aging = await this.reports.aging('receivable', date);
    const r = aging.rows.find((x) => x.partnerId === partnerId);
    return this.db.tenant(async (tx) => {
      const [partner] = await tx
        .select({
          id: partners.id,
          code: partners.code,
          name: partners.name,
          kind: partners.kind,
          bizRegNo: partners.bizRegNo,
          representative: partners.representative,
          phone: partners.phone,
          email: partners.email,
          contactName: partners.contactName,
          address: partners.address,
        })
        .from(partners)
        .where(eq(partners.id, partnerId));
      if (!partner) throw new NotFoundException();
      const stats = (await this.statsIn(tx, [partnerId], date)).get(partnerId)!;
      const buckets = r?.buckets ?? aging.bucketLabels.map(() => 0);
      const docs = await tx
        .select({
          id: tradeDocs.id,
          kind: tradeDocs.kind,
          docNo: tradeDocs.docNo,
          docDate: tradeDocs.docDate,
          status: tradeDocs.status,
          total: tradeDocs.total,
        })
        .from(tradeDocs)
        .where(and(eq(tradeDocs.partnerId, partnerId), inArray(tradeDocs.kind, [...SALES_KINDS])))
        .orderBy(desc(tradeDocs.docDate), desc(tradeDocs.docNo))
        .limit(20);
      const activities = await this.activitiesIn(tx, eq(salesActivities.partnerId, partnerId));
      return {
        partner,
        date,
        bucketLabels: aging.bucketLabels,
        receivable: r?.balance ?? 0,
        overdue: buckets.slice(1).reduce((s, v) => s + v, 0),
        buckets,
        ...stats,
        docs: docs.map((d) => ({ ...d, kindLabel: TRADE_DOC_KIND_LABELS[d.kind] })),
        activities,
      };
    });
  }

  /** 거래처별 올해 순매출·마지막 판매일·진행 중 견적/주문·마지막 활동·다음 할 일 */
  private async statsIn(tx: Transaction, partnerIds: string[], date: string) {
    const year = await this.fiscal.rangeFor(tx, date);
    const empty = () => ({
      yearSales: 0,
      lastSaleDate: null as string | null,
      openOrders: 0,
      lastActivityDate: null as string | null,
      nextAction: null as { date: string; text: string; activityId: string } | null,
    });
    const map = new Map(partnerIds.map((id) => [id, empty()]));
    if (partnerIds.length === 0) return map;
    const inYear = sql`${tradeDocs.status} = 'posted' and ${tradeDocs.docDate} between ${year.startDate} and ${date}`;
    const docStats = await tx
      .select({
        partnerId: tradeDocs.partnerId,
        // 판매 − 판매반품(취소 제외), 공급가액 기준
        yearSales: sql<string>`coalesce(sum(case when ${tradeDocs.kind} = 'sale' then ${tradeDocs.supplyTotal} when ${tradeDocs.kind} = 'sales_return' then -${tradeDocs.supplyTotal} else 0 end) filter (where ${inYear}), 0)`,
        lastSaleDate: sql<
          string | null
        >`max(${tradeDocs.docDate}) filter (where ${tradeDocs.kind} = 'sale' and ${tradeDocs.status} = 'posted')`,
        openOrders:
          sql<number>`count(*) filter (where ${tradeDocs.kind} in ('quote', 'sales_order') and ${tradeDocs.status} = 'open')`.mapWith(
            Number,
          ),
      })
      .from(tradeDocs)
      .where(inArray(tradeDocs.partnerId, partnerIds))
      .groupBy(tradeDocs.partnerId);
    for (const s of docStats) {
      const m = map.get(s.partnerId!);
      if (!m) continue;
      m.yearSales = Number(s.yearSales);
      m.lastSaleDate = s.lastSaleDate;
      m.openOrders = s.openOrders;
    }
    const last = await tx
      .select({
        partnerId: salesActivities.partnerId,
        date: sql<string>`max(${salesActivities.activityDate})`,
      })
      .from(salesActivities)
      .where(inArray(salesActivities.partnerId, partnerIds))
      .groupBy(salesActivities.partnerId);
    for (const l of last) map.get(l.partnerId)!.lastActivityDate = l.date;
    const next = await tx
      .select({
        id: salesActivities.id,
        partnerId: salesActivities.partnerId,
        date: salesActivities.nextActionDate,
        text: salesActivities.nextAction,
        subject: salesActivities.subject,
      })
      .from(salesActivities)
      .where(
        and(
          inArray(salesActivities.partnerId, partnerIds),
          eq(salesActivities.done, false),
          isNotNull(salesActivities.nextActionDate),
        ),
      )
      .orderBy(asc(salesActivities.nextActionDate), asc(salesActivities.createdAt));
    for (const n of next) {
      const m = map.get(n.partnerId)!;
      m.nextAction ??= { date: n.date!, text: n.text ?? n.subject, activityId: n.id };
    }
    return map;
  }

  private async activitiesIn(tx: Transaction, where: ReturnType<typeof eq>) {
    const rows = await tx
      .select({ activity: salesActivities, partnerName: partners.name, createdByName: users.name })
      .from(salesActivities)
      .innerJoin(partners, eq(partners.id, salesActivities.partnerId))
      .leftJoin(users, eq(users.id, salesActivities.createdBy))
      .where(where)
      .orderBy(desc(salesActivities.activityDate), desc(salesActivities.createdAt));
    return rows.map((r) => this.toDto(r.activity, r.partnerName, r.createdByName));
  }

  private toDto(a: ActivityRow, partnerName: string, createdByName: string | null) {
    return {
      id: a.id,
      partnerId: a.partnerId,
      partnerName,
      activityDate: a.activityDate,
      kind: a.kind,
      kindLabel: SALES_ACTIVITY_KIND_LABELS[a.kind],
      subject: a.subject,
      content: a.content,
      nextAction: a.nextAction,
      nextActionDate: a.nextActionDate,
      done: a.done,
      createdByName,
      createdAt: a.createdAt.toISOString(),
    };
  }

  private async one(tx: Transaction, id: string) {
    const [row] = await this.activitiesIn(tx, eq(salesActivities.id, id));
    if (!row) throw new NotFoundException();
    return row;
  }

  // ── 영업 활동 ──────────────────────────────────────

  async createActivity(partnerId: string, input: SalesActivityInput) {
    const { companyId, userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const [partner] = await tx
        .select({ id: partners.id })
        .from(partners)
        .where(eq(partners.id, partnerId));
      if (!partner) throw new NotFoundException();
      const [row] = await tx
        .insert(salesActivities)
        .values({
          companyId,
          partnerId,
          activityDate: input.activityDate,
          kind: input.kind,
          subject: input.subject,
          content: input.content ?? null,
          nextAction: input.nextAction ?? null,
          nextActionDate: input.nextActionDate ?? null,
          createdBy: userId,
        })
        .returning({ id: salesActivities.id });
      await this.audit.record(
        {
          action: 'sales_activity.create',
          entity: 'sales_activity',
          entityId: row!.id,
          after: { partnerId, kind: input.kind, subject: input.subject },
        },
        tx,
      );
      return this.one(tx, row!.id);
    });
  }

  async updateActivity(id: string, input: SalesActivityUpdateInput) {
    return this.db.tenant(async (tx) => {
      const [before] = await tx
        .select()
        .from(salesActivities)
        .where(eq(salesActivities.id, id))
        .for('update');
      if (!before) throw new NotFoundException();
      const patch = Object.fromEntries(
        Object.entries(input).filter(([, v]) => v !== undefined),
      ) as Partial<ActivityRow>;
      await tx
        .update(salesActivities)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(salesActivities.id, id));
      await this.audit.record(
        {
          action: 'sales_activity.update',
          entity: 'sales_activity',
          entityId: id,
          before: { done: before.done, subject: before.subject },
          after: patch,
        },
        tx,
      );
      return this.one(tx, id);
    });
  }

  async removeActivity(id: string) {
    await this.db.tenant(async (tx) => {
      const [row] = await tx
        .delete(salesActivities)
        .where(eq(salesActivities.id, id))
        .returning({ subject: salesActivities.subject, partnerId: salesActivities.partnerId });
      if (!row) throw new NotFoundException();
      await this.audit.record(
        { action: 'sales_activity.delete', entity: 'sales_activity', entityId: id, before: row },
        tx,
      );
    });
  }

  /** 기준일까지 해야 할(완료하지 않은) 다음 할 일: 대시보드 영업 일정 */
  async due(date = todayKst()) {
    return this.db
      .tenant((tx) =>
        this.activitiesIn(
          tx,
          and(
            eq(salesActivities.done, false),
            isNotNull(salesActivities.nextActionDate),
            lte(salesActivities.nextActionDate, date),
          )!,
        ),
      )
      .then((rows) =>
        rows.sort(
          (a, b) =>
            (a.nextActionDate ?? '').localeCompare(b.nextActionDate ?? '') ||
            a.partnerName.localeCompare(b.partnerName, 'ko'),
        ),
      );
  }
}
