import { Injectable } from '@nestjs/common';
import { BomError, type MrpSupply, planRequirements } from '@wellbuddy/accounting-core';
import {
  items,
  partners,
  productionPlans,
  stockMoves,
  tradeDocLines,
  tradeDocs,
  type Transaction,
} from '@wellbuddy/db';
import { and, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { todayKst } from '../common/dates.js';
import { AppException } from '../common/errors.js';
import { DbService } from '../db/db.service.js';
import { itemBrief, loadBomsIn } from './boms.service.js';
import { processedQtyIn } from './plans.service.js';
import { openWorkOrderSupplyIn } from './work-orders.service.js';

export interface MrpQuery {
  /** 생산계획 납기 범위(비우면 진행 중인 계획 전부) */
  from?: string;
  to?: string;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * 자재소요계획(MRP, P4-03): 진행 중인 생산계획을 BOM 으로 전개해 순소요를 구하고
 * BOM 이 있는 품목은 생산 제안, 없는 품목은 구매 제안(최근 매입처와 함께)으로 낸다.
 * - 현재고: 오늘까지의 모든 창고 재고
 * - 입고 예정: 진행 중인 발주서의 남은 수량, 진행 중인 작업지시의 남은 생산
 * - 할당: 진행 중인 작업지시가 아직 쓰지 않은 자재
 * - 적정재고: 품목의 적정재고만큼 더 남긴다
 */
@Injectable()
export class MrpService {
  constructor(private readonly db: DbService) {}

  async run(query: MrpQuery = {}) {
    return this.db.tenant(async (tx) => {
      const plans = await tx
        .select({
          itemId: productionPlans.itemId,
          qty: productionPlans.qty,
          date: productionPlans.planDate,
        })
        .from(productionPlans)
        .where(
          and(
            eq(productionPlans.status, 'open'),
            query.from ? gte(productionPlans.planDate, query.from) : undefined,
            query.to ? lte(productionPlans.planDate, query.to) : undefined,
          ),
        )
        .orderBy(productionPlans.planDate, productionPlans.createdAt);
      const boms = await loadBomsIn(tx);
      const supply = await this.supplyIn(tx);
      let planned: ReturnType<typeof planRequirements>;
      try {
        planned = planRequirements(boms, plans, supply);
      } catch (e) {
        if (e instanceof BomError) throw new AppException('BOM_INVALID', e.message);
        throw e;
      }
      const ids = planned.map((r) => r.itemId);
      const itemRows = ids.length
        ? await tx.select().from(items).where(inArray(items.id, ids))
        : [];
      const brief = new Map(itemRows.map((i) => [i.id, itemBrief(i)]));
      const suppliers = await this.suppliersIn(
        tx,
        planned.filter((r) => r.kind === 'buy' && r.net > 0).map((r) => r.itemId),
      );
      return {
        from: query.from ?? null,
        to: query.to ?? null,
        plans: plans.length,
        rows: planned.map((r) => ({
          item: brief.get(r.itemId)!,
          kind: r.kind,
          level: r.level,
          gross: r.gross,
          onHand: r.onHand,
          incoming: r.incoming,
          allocated: r.allocated,
          safety: r.safety,
          net: r.net,
          needBy: r.needBy,
          supplier: suppliers.get(r.itemId) ?? null,
        })),
      };
    });
  }

  /** 품목별 현재고·입고 예정·적정재고 */
  private async supplyIn(tx: Transaction): Promise<Map<string, MrpSupply>> {
    const supply = new Map<string, MrpSupply>();
    const get = (id: string) => {
      let s = supply.get(id);
      if (!s) {
        s = { onHand: 0, incoming: 0, allocated: 0, safety: 0 };
        supply.set(id, s);
      }
      return s;
    };
    const stock = await tx
      .select({ itemId: stockMoves.itemId, qty: sql<string>`sum(${stockMoves.qty})` })
      .from(stockMoves)
      .where(lte(stockMoves.moveDate, todayKst()))
      .groupBy(stockMoves.itemId);
    for (const r of stock) get(r.itemId).onHand = round3(Number(r.qty));

    // 진행 중인 발주서의 남은 수량
    const poLines = await tx
      .select({ id: tradeDocLines.id, itemId: tradeDocLines.itemId, qty: tradeDocLines.qty })
      .from(tradeDocLines)
      .innerJoin(tradeDocs, eq(tradeDocs.id, tradeDocLines.docId))
      .where(and(eq(tradeDocs.kind, 'purchase_order'), eq(tradeDocs.status, 'open')));
    const processed = await processedQtyIn(
      tx,
      poLines.map((l) => l.id),
    );
    for (const l of poLines) {
      const remaining = round3(l.qty - (processed.get(l.id) ?? 0));
      if (remaining > 0) get(l.itemId).incoming = round3(get(l.itemId).incoming + remaining);
    }

    // 진행 중인 작업지시: 남은 생산은 입고 예정, 아직 쓰지 않은 자재는 할당
    const wo = await openWorkOrderSupplyIn(tx);
    for (const [id, qty] of wo.incoming) get(id).incoming = round3(get(id).incoming + qty);
    for (const [id, qty] of wo.allocated) get(id).allocated = round3(get(id).allocated + qty);

    const safety = await tx
      .select({ id: items.id, safetyStock: items.safetyStock })
      .from(items)
      .where(isNotNull(items.safetyStock));
    for (const i of safety) get(i.id).safety = i.safetyStock ?? 0;
    return supply;
  }

  /** 구매 제안 품목의 최근 매입처(발주·입고·구매, 취소 제외) */
  private async suppliersIn(tx: Transaction, itemIds: string[]) {
    const result = new Map<string, { id: string; name: string }>();
    if (itemIds.length === 0) return result;
    const rows = await tx
      .select({ itemId: tradeDocLines.itemId, id: partners.id, name: partners.name })
      .from(tradeDocLines)
      .innerJoin(tradeDocs, eq(tradeDocs.id, tradeDocLines.docId))
      .innerJoin(partners, eq(partners.id, tradeDocs.partnerId))
      .where(
        and(
          inArray(tradeDocLines.itemId, itemIds),
          inArray(tradeDocs.kind, ['purchase_order', 'receipt', 'purchase']),
          ne(tradeDocs.status, 'cancelled'),
        ),
      )
      .orderBy(desc(tradeDocs.docDate), desc(tradeDocs.createdAt));
    for (const r of rows)
      if (!result.has(r.itemId)) result.set(r.itemId, { id: r.id, name: r.name });
    return result;
  }
}
