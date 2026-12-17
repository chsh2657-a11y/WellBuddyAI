import { Injectable, NotFoundException } from '@nestjs/common';
import {
  boms,
  items,
  partners,
  productionPlans,
  tradeDocLines,
  tradeDocs,
  type Transaction,
} from '@wellbuddy/db';
import {
  PRODUCTION_PLAN_STATUS_LABELS,
  type ProductionPlanInput,
  type ProductionPlanStatus,
  type ProductionPlanUpdateInput,
} from '@wellbuddy/shared';
import { and, asc, eq, gte, inArray, isNotNull, lte, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { itemBrief } from './boms.service.js';

export interface PlanListQuery {
  from?: string;
  to?: string;
  status?: ProductionPlanStatus;
}

type PlanRow = typeof productionPlans.$inferSelect;

/** 줄마다 다음 단계 문서(취소 제외)로 넘어간 수량 */
export async function processedQtyIn(tx: Transaction, lineIds: string[]) {
  const map = new Map<string, number>();
  if (lineIds.length === 0) return map;
  const rows = await tx
    .select({ sourceLineId: tradeDocLines.sourceLineId, qty: tradeDocLines.qty })
    .from(tradeDocLines)
    .innerJoin(tradeDocs, eq(tradeDocs.id, tradeDocLines.docId))
    .where(and(inArray(tradeDocLines.sourceLineId, lineIds), ne(tradeDocs.status, 'cancelled')));
  for (const r of rows) {
    const key = r.sourceLineId!;
    map.set(key, Math.round(((map.get(key) ?? 0) + r.qty) * 1000) / 1000);
  }
  return map;
}

/**
 * 생산계획(MPS, P4-02): 무엇을 언제까지 몇 개 만들지. 진행 중인 계획이 MRP(자재소요계획)의 수요가 된다.
 * 주문서의 남은 수량을 계획으로 가져올 수 있다(BOM 이 있는 품목만).
 */
@Injectable()
export class PlansService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  async list(query: PlanListQuery = {}) {
    return this.db.tenant((tx) =>
      this.listIn(
        tx,
        and(
          query.from ? gte(productionPlans.planDate, query.from) : undefined,
          query.to ? lte(productionPlans.planDate, query.to) : undefined,
          query.status ? eq(productionPlans.status, query.status) : undefined,
        ),
      ),
    );
  }

  private async listIn(tx: Transaction, where: ReturnType<typeof and>) {
    const sourceDoc = alias(tradeDocs, 'source_doc');
    const rows = await tx
      .select({
        plan: productionPlans,
        item: items,
        sourceDocId: sourceDoc.id,
        sourceDocNo: sourceDoc.docNo,
        partnerName: partners.name,
      })
      .from(productionPlans)
      .innerJoin(items, eq(items.id, productionPlans.itemId))
      .leftJoin(tradeDocLines, eq(tradeDocLines.id, productionPlans.sourceLineId))
      .leftJoin(sourceDoc, eq(sourceDoc.id, tradeDocLines.docId))
      .leftJoin(partners, eq(partners.id, sourceDoc.partnerId))
      .where(where)
      .orderBy(asc(productionPlans.planDate), asc(items.code), asc(productionPlans.createdAt));
    return rows.map((r) => ({
      ...this.toDto(r.plan),
      item: itemBrief(r.item),
      source: r.sourceDocId
        ? { docId: r.sourceDocId, docNo: r.sourceDocNo!, partnerName: r.partnerName }
        : null,
    }));
  }

  private toDto(p: PlanRow) {
    return {
      id: p.id,
      planDate: p.planDate,
      qty: p.qty,
      status: p.status,
      statusLabel: PRODUCTION_PLAN_STATUS_LABELS[p.status],
      memo: p.memo,
    };
  }

  private async oneIn(tx: Transaction, id: string) {
    const [row] = await this.listIn(tx, eq(productionPlans.id, id));
    if (!row) throw new NotFoundException();
    return row;
  }

  /** BOM 이 있는 품목만 계획을 세울 수 있다 */
  private async checkItemIn(tx: Transaction, itemId: string) {
    const [item] = await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId));
    if (!item) throw new NotFoundException();
    const [bom] = await tx.select({ id: boms.id }).from(boms).where(eq(boms.itemId, itemId));
    if (!bom) {
      throw new AppException(
        'PLAN_NO_BOM',
        'BOM 이 있는 품목만 생산계획을 세울 수 있습니다. 먼저 BOM 을 만들어 주세요.',
      );
    }
  }

  async create(input: ProductionPlanInput) {
    const { companyId, userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      await this.checkItemIn(tx, input.itemId);
      const [row] = await tx
        .insert(productionPlans)
        .values({
          companyId,
          itemId: input.itemId,
          planDate: input.planDate,
          qty: input.qty,
          memo: input.memo ?? null,
          createdBy: userId,
        })
        .returning();
      await this.audit.record(
        {
          action: 'production_plan.create',
          entity: 'production_plan',
          entityId: row!.id,
          after: { itemId: input.itemId, ...this.toDto(row!) },
        },
        tx,
      );
      return this.oneIn(tx, row!.id);
    });
  }

  async update(id: string, input: ProductionPlanUpdateInput) {
    return this.db.tenant(async (tx) => {
      const [before] = await tx
        .select()
        .from(productionPlans)
        .where(eq(productionPlans.id, id))
        .for('update');
      if (!before) throw new NotFoundException();
      const patch = Object.fromEntries(
        Object.entries(input).filter(([, v]) => v !== undefined),
      ) as Partial<PlanRow>;
      const [after] = await tx
        .update(productionPlans)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(productionPlans.id, id))
        .returning();
      await this.audit.record(
        {
          action: 'production_plan.update',
          entity: 'production_plan',
          entityId: id,
          before: this.toDto(before),
          after: this.toDto(after!),
        },
        tx,
      );
      return this.oneIn(tx, id);
    });
  }

  async remove(id: string) {
    await this.db.tenant(async (tx) => {
      const [row] = await tx.delete(productionPlans).where(eq(productionPlans.id, id)).returning();
      if (!row) throw new NotFoundException();
      await this.audit.record(
        {
          action: 'production_plan.delete',
          entity: 'production_plan',
          entityId: id,
          before: { itemId: row.itemId, ...this.toDto(row) },
        },
        tx,
      );
    });
  }

  /**
   * 진행 중인 주문서의 남은 수량을 생산계획으로 가져온다.
   * BOM 이 있는 품목만, 이미 계획으로 가져온 줄은 빼고, 납기는 주문서 납기(없으면 주문일).
   */
  async fromOrders() {
    const { companyId, userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const lines = await tx
        .select({
          lineId: tradeDocLines.id,
          itemId: tradeDocLines.itemId,
          qty: tradeDocLines.qty,
          docNo: tradeDocs.docNo,
          docDate: tradeDocs.docDate,
          dueDate: tradeDocs.dueDate,
          partnerName: partners.name,
        })
        .from(tradeDocLines)
        .innerJoin(tradeDocs, eq(tradeDocs.id, tradeDocLines.docId))
        .innerJoin(boms, eq(boms.itemId, tradeDocLines.itemId))
        .leftJoin(partners, eq(partners.id, tradeDocs.partnerId))
        .where(and(eq(tradeDocs.kind, 'sales_order'), eq(tradeDocs.status, 'open')))
        .orderBy(asc(tradeDocs.docDate), asc(tradeDocs.docNo), asc(tradeDocLines.lineNo));
      if (lines.length === 0) return { created: 0 };
      const planned = new Set(
        (
          await tx
            .select({ id: productionPlans.sourceLineId })
            .from(productionPlans)
            .where(
              and(
                isNotNull(productionPlans.sourceLineId),
                inArray(
                  productionPlans.sourceLineId,
                  lines.map((l) => l.lineId),
                ),
              ),
            )
        ).map((p) => p.id),
      );
      const processed = await processedQtyIn(
        tx,
        lines.map((l) => l.lineId),
      );
      const values = lines.flatMap((l) => {
        if (planned.has(l.lineId)) return [];
        const remaining = Math.round((l.qty - (processed.get(l.lineId) ?? 0)) * 1000) / 1000;
        if (remaining <= 0) return [];
        return [
          {
            companyId,
            itemId: l.itemId,
            planDate: l.dueDate ?? l.docDate,
            qty: remaining,
            sourceLineId: l.lineId,
            memo: `${l.docNo}${l.partnerName ? ` ${l.partnerName}` : ''}`,
            createdBy: userId,
          },
        ];
      });
      if (values.length === 0) return { created: 0 };
      await tx.insert(productionPlans).values(values);
      await this.audit.record(
        {
          action: 'production_plan.import',
          entity: 'production_plan',
          entityId: null,
          after: { count: values.length, lines: values.map((v) => v.sourceLineId) },
        },
        tx,
      );
      return { created: values.length };
    });
  }
}
