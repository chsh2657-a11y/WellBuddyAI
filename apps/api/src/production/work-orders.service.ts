import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { bomRequirements, fromMilli, toMilli } from '@wellbuddy/accounting-core';
import {
  itemRoutings,
  items,
  journalEntries,
  partners,
  processes,
  productionPlans,
  stockMoves,
  tradeDocs,
  type Transaction,
  warehouses,
  workOrderMaterials,
  workOrderStepLogs,
  workOrderSteps,
  workOrders,
} from '@wellbuddy/db';
import {
  formatJournalNo,
  STEP_STATUS_LABELS,
  type StepLogInput,
  type StepUpdateInput,
  TRADE_DOC_KIND_LABELS,
  WORK_ORDER_STATUS_LABELS,
  type WorkOrderInput,
  type WorkOrderIssueInput,
  type WorkOrderReceiptInput,
  type WorkOrderStatus,
  type WorkOrderUpdateInput,
} from '@wellbuddy/shared';
import { and, asc, desc, eq, gte, inArray, isNotNull, like, lte, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { TradeDocsService } from '../sales/trade-docs.service.js';
import { WarehousesService } from '../sales/warehouses.service.js';
import { itemBrief, loadBomsIn } from './boms.service.js';

type WorkOrderRow = typeof workOrders.$inferSelect;
type StepRow = typeof workOrderSteps.$inferSelect;

const stepDto = (st: StepRow, partnerName: string | null) => ({
  id: st.id,
  seq: st.seq,
  processId: st.processId,
  name: st.name,
  partnerName,
  status: st.status,
  statusLabel: STEP_STATUS_LABELS[st.status],
  goodQty: st.goodQty,
  defectQty: st.defectQty,
  /** 불량률(%) 소수 첫째 자리 */
  defectRate:
    st.goodQty + st.defectQty > 0
      ? Math.round((st.defectQty / (st.goodQty + st.defectQty)) * 1000) / 10
      : 0,
  startedOn: st.startedOn,
  finishedOn: st.finishedOn,
});

export interface WorkOrderListQuery {
  status?: WorkOrderStatus;
  from?: string;
  to?: string;
}

const round3 = (v: number) => fromMilli(toMilli(v));

/**
 * 작업지시별 생산 현황(취소 문서의 이동은 이미 지워져 있다)
 * - received: 생산입고 누계, consumed: 자재별 출고·소모 누계, wip: 남은 재공품
 */
async function progressIn(tx: Transaction, ids: string[]) {
  const result = new Map<
    string,
    { received: number; wip: number; consumed: Map<string, number>; lastReceipt: string | null }
  >();
  for (const id of ids) {
    result.set(id, { received: 0, wip: 0, consumed: new Map(), lastReceipt: null });
  }
  if (ids.length === 0) return result;
  const rows = await tx
    .select({
      groupId: stockMoves.groupId,
      itemId: stockMoves.itemId,
      costing: stockMoves.costing,
      qty: sql<string>`sum(${stockMoves.qty})`,
      wip: sql<string>`sum(-${stockMoves.amount} + case when ${stockMoves.costing} = 'derived' then ${stockMoves.directCost} + ${stockMoves.allocatedCost} else 0 end)`,
      lastDate: sql<string>`max(${stockMoves.moveDate})`,
    })
    .from(stockMoves)
    .where(inArray(stockMoves.groupId, ids))
    .groupBy(stockMoves.groupId, stockMoves.itemId, stockMoves.costing);
  for (const r of rows) {
    const p = result.get(r.groupId!)!;
    p.wip += Number(r.wip);
    if (r.costing === 'derived') {
      p.received = round3(p.received + Number(r.qty));
      if (!p.lastReceipt || r.lastDate > p.lastReceipt) p.lastReceipt = r.lastDate;
    } else {
      p.consumed.set(r.itemId, round3((p.consumed.get(r.itemId) ?? 0) - Number(r.qty)));
    }
  }
  return result;
}

/**
 * 진행 중인 작업지시의 남은 생산(입고 예정)과 아직 쓰지 않은 자재(할당): MRP 가 쓴다
 */
export async function openWorkOrderSupplyIn(tx: Transaction) {
  const open = await tx
    .select({ id: workOrders.id, itemId: workOrders.itemId, qty: workOrders.qty })
    .from(workOrders)
    .where(eq(workOrders.status, 'open'));
  const incoming = new Map<string, number>();
  const allocated = new Map<string, number>();
  if (open.length === 0) return { incoming, allocated };
  const progress = await progressIn(
    tx,
    open.map((w) => w.id),
  );
  const materials = await tx
    .select()
    .from(workOrderMaterials)
    .where(
      inArray(
        workOrderMaterials.workOrderId,
        open.map((w) => w.id),
      ),
    );
  for (const w of open) {
    const p = progress.get(w.id)!;
    const left = round3(w.qty - p.received);
    if (left > 0) incoming.set(w.itemId, round3((incoming.get(w.itemId) ?? 0) + left));
  }
  for (const m of materials) {
    const used = progress.get(m.workOrderId)!.consumed.get(m.itemId) ?? 0;
    const left = round3(m.requiredQty - used);
    if (left > 0) allocated.set(m.itemId, round3((allocated.get(m.itemId) ?? 0) + left));
  }
  return { incoming, allocated };
}

/**
 * 작업지시(P4-04)와 자재출고·생산입고(P4-05).
 * - 만들 때 BOM 1단계를 자재 목록(소요량)으로 남긴다.
 * - 자재출고·생산입고는 작업지시에 묶인 거래 문서로 만들고, 재고 이동은 작업지시 묶음(재공품)으로 원가를 잰다.
 * - 생산입고는 BOM 기준으로 자재를 자동 소모한다(누계 입고만큼 필요한 양 − 이미 출고·소모한 양).
 */
@Injectable()
export class WorkOrdersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly tradeDocs: TradeDocsService,
    private readonly warehousesService: WarehousesService,
  ) {}

  async list(query: WorkOrderListQuery = {}) {
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select({ wo: workOrders, item: items, partnerName: partners.name })
        .from(workOrders)
        .innerJoin(items, eq(items.id, workOrders.itemId))
        .leftJoin(partners, eq(partners.id, workOrders.partnerId))
        .where(
          and(
            query.status ? eq(workOrders.status, query.status) : undefined,
            query.from ? gte(workOrders.startDate, query.from) : undefined,
            query.to ? lte(workOrders.startDate, query.to) : undefined,
          ),
        )
        .orderBy(desc(workOrders.startDate), desc(workOrders.woNo));
      const progress = await progressIn(
        tx,
        rows.map((r) => r.wo.id),
      );
      return rows.map((r) => {
        const p = progress.get(r.wo.id)!;
        return {
          ...this.header(r.wo),
          item: itemBrief(r.item),
          partnerName: r.partnerName,
          receivedQty: p.received,
          wip: p.wip,
        };
      });
    });
  }

  private header(wo: WorkOrderRow) {
    return {
      id: wo.id,
      woNo: wo.woNo,
      qty: wo.qty,
      startDate: wo.startDate,
      dueDate: wo.dueDate,
      status: wo.status,
      statusLabel: WORK_ORDER_STATUS_LABELS[wo.status],
      memo: wo.memo,
    };
  }

  async get(id: string) {
    return this.db.tenant((tx) => this.getIn(tx, id));
  }

  private async getIn(tx: Transaction, id: string) {
    const materialWarehouse = alias(warehouses, 'material_warehouse');
    const [row] = await tx
      .select({
        wo: workOrders,
        item: items,
        warehouseName: warehouses.name,
        materialWarehouseName: materialWarehouse.name,
        partnerName: partners.name,
        planDate: productionPlans.planDate,
      })
      .from(workOrders)
      .innerJoin(items, eq(items.id, workOrders.itemId))
      .innerJoin(warehouses, eq(warehouses.id, workOrders.warehouseId))
      .innerJoin(materialWarehouse, eq(materialWarehouse.id, workOrders.materialWarehouseId))
      .leftJoin(partners, eq(partners.id, workOrders.partnerId))
      .leftJoin(productionPlans, eq(productionPlans.id, workOrders.planId))
      .where(eq(workOrders.id, id));
    if (!row) throw new NotFoundException();
    const wo = row.wo;
    const progress = (await progressIn(tx, [id])).get(id)!;
    const materials = await tx
      .select({ m: workOrderMaterials, item: items })
      .from(workOrderMaterials)
      .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
      .where(eq(workOrderMaterials.workOrderId, id))
      .orderBy(asc(workOrderMaterials.lineNo));
    const costEntry = alias(journalEntries, 'cost_entry');
    const docs = await tx
      .select({
        id: tradeDocs.id,
        kind: tradeDocs.kind,
        docNo: tradeDocs.docNo,
        docDate: tradeDocs.docDate,
        status: tradeDocs.status,
        costEntryId: costEntry.id,
        costEntryDate: costEntry.entryDate,
        costEntryNo: costEntry.entryNo,
        costEntryStatus: costEntry.status,
      })
      .from(tradeDocs)
      .leftJoin(costEntry, eq(costEntry.id, tradeDocs.costEntryId))
      .where(eq(tradeDocs.workOrderId, id))
      .orderBy(asc(tradeDocs.docDate), asc(tradeDocs.createdAt));
    // 문서별 생산입고 수량
    const receiptQty = new Map<string, number>();
    const receiptRows = await tx
      .select({ docId: stockMoves.docId, qty: sql<string>`sum(${stockMoves.qty})` })
      .from(stockMoves)
      .where(and(eq(stockMoves.groupId, id), eq(stockMoves.costing, 'derived')))
      .groupBy(stockMoves.docId);
    for (const r of receiptRows) receiptQty.set(r.docId, round3(Number(r.qty)));

    const stepRows = await tx
      .select({ st: workOrderSteps, partnerName: partners.name })
      .from(workOrderSteps)
      .leftJoin(partners, eq(partners.id, workOrderSteps.partnerId))
      .where(eq(workOrderSteps.workOrderId, id))
      .orderBy(asc(workOrderSteps.seq));
    const logs = await tx
      .select()
      .from(workOrderStepLogs)
      .where(eq(workOrderStepLogs.workOrderId, id))
      .orderBy(asc(workOrderStepLogs.logDate), asc(workOrderStepLogs.createdAt));

    return {
      ...this.header(wo),
      item: itemBrief(row.item),
      steps: stepRows.map(({ st, partnerName }) => ({
        ...stepDto(st, partnerName),
        logs: logs
          .filter((l) => l.stepId === st.id)
          .map((l) => ({
            id: l.id,
            logDate: l.logDate,
            goodQty: l.goodQty,
            defectQty: l.defectQty,
            worker: l.worker,
            memo: l.memo,
          })),
      })),
      warehouse: { id: wo.warehouseId, name: row.warehouseName },
      materialWarehouse: { id: wo.materialWarehouseId, name: row.materialWarehouseName },
      plan: wo.planId ? { id: wo.planId, planDate: row.planDate! } : null,
      partner: wo.partnerId ? { id: wo.partnerId, name: row.partnerName! } : null,
      receivedQty: progress.received,
      wip: progress.wip,
      completedAt: wo.completedAt?.toISOString() ?? null,
      materials: materials.map(({ m, item }) => {
        const issued = progress.consumed.get(m.itemId) ?? 0;
        return {
          item: itemBrief(item),
          trackLot: item.trackLot || item.trackSerial,
          requiredQty: m.requiredQty,
          issuedQty: issued,
          remainingQty: Math.max(0, round3(m.requiredQty - issued)),
          bomQty: m.bomQty,
          bomBaseQty: m.bomBaseQty,
          lossRate: m.lossRate,
        };
      }),
      docs: docs.map((d) => ({
        id: d.id,
        kind: d.kind,
        kindLabel: TRADE_DOC_KIND_LABELS[d.kind],
        docNo: d.docNo,
        docDate: d.docDate,
        status: d.status,
        receiptQty: receiptQty.get(d.id) ?? null,
        costEntry: d.costEntryId
          ? {
              id: d.costEntryId,
              number: formatJournalNo(d.costEntryDate!, d.costEntryNo!),
              status: d.costEntryStatus!,
            }
          : null,
      })),
    };
  }

  /**
   * 외주 현황(P4-06): 외주처별 외주 지시, 생산입고 누계, 외주가공비 누계,
   * 외주처에 남은 사급 자재(출고 − 입고분 소요량)와 그 금액(재공품)
   */
  async outsourcing(query: { status?: WorkOrderStatus } = {}) {
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select({ wo: workOrders, item: items, partnerName: partners.name })
        .from(workOrders)
        .innerJoin(items, eq(items.id, workOrders.itemId))
        .innerJoin(partners, eq(partners.id, workOrders.partnerId))
        .where(
          and(
            isNotNull(workOrders.partnerId),
            query.status ? eq(workOrders.status, query.status) : ne(workOrders.status, 'cancelled'),
          ),
        );
      const ids = rows.map((r) => r.wo.id);
      const progress = await progressIn(tx, ids);
      const fees = new Map<string, number>();
      if (ids.length > 0) {
        const feeRows = await tx
          .select({
            id: tradeDocs.workOrderId,
            supply: sql<string>`coalesce(sum(${tradeDocs.supplyTotal}), 0)`,
          })
          .from(tradeDocs)
          .where(
            and(
              inArray(tradeDocs.workOrderId, ids),
              eq(tradeDocs.kind, 'production_receipt'),
              ne(tradeDocs.status, 'cancelled'),
            ),
          )
          .groupBy(tradeDocs.workOrderId);
        for (const f of feeRows) fees.set(f.id!, Number(f.supply));
      }
      const materials = ids.length
        ? await tx
            .select({ m: workOrderMaterials, item: items })
            .from(workOrderMaterials)
            .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
            .where(inArray(workOrderMaterials.workOrderId, ids))
            .orderBy(asc(workOrderMaterials.lineNo))
        : [];
      return rows
        .map((r) => {
          const p = progress.get(r.wo.id)!;
          return {
            partner: { id: r.wo.partnerId!, name: r.partnerName },
            workOrder: {
              ...this.header(r.wo),
              item: itemBrief(r.item),
              receivedQty: p.received,
              wip: p.wip,
            },
            fees: fees.get(r.wo.id) ?? 0,
            materials: materials
              .filter((x) => x.m.workOrderId === r.wo.id)
              .map(({ m, item }) => {
                const issued = p.consumed.get(m.itemId) ?? 0;
                // 입고한 만큼 쓴 것으로 보고 남은 양이 외주처에 있다
                const used = round3((m.requiredQty * p.received) / r.wo.qty);
                return {
                  item: itemBrief(item),
                  issuedQty: issued,
                  atPartnerQty: Math.max(0, round3(issued - used)),
                };
              }),
          };
        })
        .sort(
          (a, b) =>
            a.partner.name.localeCompare(b.partner.name, 'ko') ||
            a.workOrder.woNo.localeCompare(b.workOrder.woNo),
        );
    });
  }

  // ── 작성·수정 ─────────────────────────────────────────

  private async nextNoIn(tx: Transaction, date: string) {
    const prefix = `WO-${date.replaceAll('-', '')}-`;
    const [last] = await tx
      .select({ woNo: workOrders.woNo })
      .from(workOrders)
      .where(like(workOrders.woNo, `${prefix}%`))
      .orderBy(desc(workOrders.woNo))
      .limit(1);
    const next = last ? Number(last.woNo.slice(prefix.length)) + 1 : 1;
    return `${prefix}${String(next).padStart(3, '0')}`;
  }

  private async checkWarehouseIn(tx: Transaction, id: string | null | undefined) {
    if (!id) return (await this.warehousesService.ensureDefaultIn(tx)).id;
    const [w] = await tx
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(eq(warehouses.id, id));
    if (!w) {
      throw new AppException(
        'WAREHOUSE_NOT_FOUND',
        '창고를 찾을 수 없습니다.',
        HttpStatus.NOT_FOUND,
      );
    }
    return w.id;
  }

  /** BOM 1단계로 자재 소요량을 정한다 */
  private async materialsIn(tx: Transaction, itemId: string, qty: number) {
    const bom = (await loadBomsIn(tx)).get(itemId);
    if (!bom) {
      throw new AppException(
        'NO_BOM',
        'BOM 이 없는 품목은 작업지시를 낼 수 없습니다. 먼저 BOM 을 만들어 주세요.',
      );
    }
    const required = bomRequirements(bom, qty);
    return bom.lines.map((l, i) => ({
      lineNo: i + 1,
      itemId: l.componentId,
      requiredQty: required[i]!.qty,
      bomQty: l.qty,
      bomBaseQty: bom.baseQty,
      lossRate: l.lossRate ?? 0,
    }));
  }

  async create(input: WorkOrderInput) {
    const { companyId, userId } = requireCompanyContext();
    const id = await this.db.tenant(async (tx) => {
      const [item] = await tx.select().from(items).where(eq(items.id, input.itemId));
      if (!item) throw new NotFoundException();
      if (input.planId) {
        const [plan] = await tx
          .select({ itemId: productionPlans.itemId })
          .from(productionPlans)
          .where(eq(productionPlans.id, input.planId));
        if (!plan) {
          throw new AppException(
            'PLAN_NOT_FOUND',
            '생산계획을 찾을 수 없습니다.',
            HttpStatus.NOT_FOUND,
          );
        }
        if (plan.itemId !== input.itemId) {
          throw new AppException('PLAN_ITEM_MISMATCH', '생산계획의 품목과 다릅니다.');
        }
      }
      if (input.partnerId) {
        const [p] = await tx
          .select({ id: partners.id })
          .from(partners)
          .where(eq(partners.id, input.partnerId));
        if (!p) {
          throw new AppException(
            'PARTNER_NOT_FOUND',
            '외주처를 찾을 수 없습니다.',
            HttpStatus.NOT_FOUND,
          );
        }
      }
      const materials = await this.materialsIn(tx, input.itemId, input.qty);
      const warehouseId = await this.checkWarehouseIn(tx, input.warehouseId);
      const materialWarehouseId = await this.checkWarehouseIn(tx, input.materialWarehouseId);
      const [wo] = await tx
        .insert(workOrders)
        .values({
          companyId,
          woNo: await this.nextNoIn(tx, input.startDate),
          itemId: input.itemId,
          qty: input.qty,
          startDate: input.startDate,
          dueDate: input.dueDate ?? null,
          warehouseId,
          materialWarehouseId,
          planId: input.planId ?? null,
          partnerId: input.partnerId ?? null,
          memo: input.memo ?? null,
          createdBy: userId,
        })
        .returning();
      await tx
        .insert(workOrderMaterials)
        .values(materials.map((m) => ({ ...m, companyId, workOrderId: wo!.id })));
      // 품목 라우팅(공정 순서)을 작업지시 공정으로
      const routing = await tx
        .select({ processId: processes.id, name: processes.name, partnerId: processes.partnerId })
        .from(itemRoutings)
        .innerJoin(processes, eq(processes.id, itemRoutings.processId))
        .where(eq(itemRoutings.itemId, input.itemId))
        .orderBy(asc(itemRoutings.seq));
      if (routing.length > 0) {
        await tx.insert(workOrderSteps).values(
          routing.map((r, i) => ({
            companyId,
            workOrderId: wo!.id,
            seq: i + 1,
            processId: r.processId,
            name: r.name,
            partnerId: r.partnerId,
          })),
        );
      }
      await this.audit.record(
        {
          action: 'work_order.create',
          entity: 'work_order',
          entityId: wo!.id,
          after: {
            woNo: wo!.woNo,
            itemId: input.itemId,
            qty: input.qty,
            planId: wo!.planId,
            partnerId: wo!.partnerId,
          },
        },
        tx,
      );
      return wo!.id;
    });
    return this.get(id);
  }

  private async lockIn(tx: Transaction, id: string) {
    const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, id)).for('update');
    if (!wo) throw new NotFoundException();
    return wo;
  }

  private assertOpen(wo: WorkOrderRow) {
    if (wo.status !== 'open') {
      throw new AppException(
        'WORK_ORDER_CLOSED',
        `${WORK_ORDER_STATUS_LABELS[wo.status]}된 작업지시(${wo.woNo})입니다.`,
        HttpStatus.CONFLICT,
      );
    }
  }

  private async activeDocsIn(tx: Transaction, id: string) {
    return tx
      .select({ id: tradeDocs.id, docNo: tradeDocs.docNo })
      .from(tradeDocs)
      .where(and(eq(tradeDocs.workOrderId, id), ne(tradeDocs.status, 'cancelled')));
  }

  async update(id: string, input: WorkOrderUpdateInput) {
    const { companyId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      const wo = await this.lockIn(tx, id);
      this.assertOpen(wo);
      const patch: Partial<WorkOrderRow> = {};
      if (input.startDate !== undefined) patch.startDate = input.startDate;
      if (input.dueDate !== undefined) patch.dueDate = input.dueDate ?? null;
      if (input.memo !== undefined) patch.memo = input.memo ?? null;
      if (input.warehouseId !== undefined) {
        patch.warehouseId = await this.checkWarehouseIn(tx, input.warehouseId);
      }
      if (input.materialWarehouseId !== undefined) {
        patch.materialWarehouseId = await this.checkWarehouseIn(tx, input.materialWarehouseId);
      }
      if (input.qty !== undefined && input.qty !== wo.qty) {
        if ((await this.activeDocsIn(tx, id)).length > 0) {
          throw new AppException(
            'WORK_ORDER_HAS_DOCS',
            '자재출고·생산입고가 있는 작업지시는 수량을 바꿀 수 없습니다.',
            HttpStatus.CONFLICT,
          );
        }
        patch.qty = input.qty;
        const materials = await this.materialsIn(tx, wo.itemId, input.qty);
        await tx.delete(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, id));
        await tx
          .insert(workOrderMaterials)
          .values(materials.map((m) => ({ ...m, companyId, workOrderId: id })));
      }
      await tx
        .update(workOrders)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(workOrders.id, id));
      await this.audit.record(
        {
          action: 'work_order.update',
          entity: 'work_order',
          entityId: id,
          before: this.header(wo),
          after: patch,
        },
        tx,
      );
    });
    return this.get(id);
  }

  /** 작업지시 묶음이 바뀌었을 때(완료·재개) 원가를 다시 계산하고 전표를 맞춘다 */
  private async resettleIn(tx: Transaction, wo: WorkOrderRow) {
    const docs = await this.activeDocsIn(tx, wo.id);
    await this.tradeDocs.settleIn(
      tx,
      [wo.itemId],
      docs.map((d) => d.id),
    );
  }

  private async completeIn(tx: Transaction, wo: WorkOrderRow) {
    this.assertOpen(wo);
    const p = (await progressIn(tx, [wo.id])).get(wo.id)!;
    if (!p.lastReceipt) {
      throw new AppException(
        'NO_RECEIPT',
        '생산입고가 없는 작업지시는 완료할 수 없습니다. 만들지 않을 거면 취소해 주세요.',
        HttpStatus.CONFLICT,
      );
    }
    const [late] = await tx
      .select({ date: stockMoves.moveDate })
      .from(stockMoves)
      .where(
        and(
          eq(stockMoves.groupId, wo.id),
          ne(stockMoves.costing, 'derived'),
          sql`${stockMoves.moveDate} > ${p.lastReceipt}`,
        ),
      )
      .limit(1);
    if (late) {
      throw new AppException(
        'ISSUE_AFTER_LAST_RECEIPT',
        `마지막 생산입고(${p.lastReceipt}) 뒤에 자재출고(${late.date})가 있습니다. 생산입고를 더 하거나 그 자재출고를 취소해 주세요.`,
        HttpStatus.CONFLICT,
      );
    }
    await tx
      .update(workOrders)
      .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
      .where(eq(workOrders.id, wo.id));
    // 완료하면 마지막 생산입고가 남은 재공품을 모두 가져간다
    await this.resettleIn(tx, { ...wo, status: 'completed' });
    await this.audit.record(
      {
        action: 'work_order.complete',
        entity: 'work_order',
        entityId: wo.id,
        after: { woNo: wo.woNo, receivedQty: p.received },
      },
      tx,
    );
  }

  async complete(id: string) {
    await this.db.tenant(async (tx) => this.completeIn(tx, await this.lockIn(tx, id)));
    return this.get(id);
  }

  async reopen(id: string) {
    await this.db.tenant(async (tx) => {
      const wo = await this.lockIn(tx, id);
      if (wo.status !== 'completed') {
        throw new AppException(
          'NOT_COMPLETED',
          '완료한 작업지시만 다시 열 수 있습니다.',
          HttpStatus.CONFLICT,
        );
      }
      await tx
        .update(workOrders)
        .set({ status: 'open', completedAt: null, updatedAt: new Date() })
        .where(eq(workOrders.id, id));
      await this.resettleIn(tx, { ...wo, status: 'open' });
      await this.audit.record(
        {
          action: 'work_order.reopen',
          entity: 'work_order',
          entityId: id,
          after: { woNo: wo.woNo },
        },
        tx,
      );
    });
    return this.get(id);
  }

  async cancel(id: string) {
    await this.db.tenant(async (tx) => {
      const wo = await this.lockIn(tx, id);
      this.assertOpen(wo);
      const docs = await this.activeDocsIn(tx, id);
      if (docs.length > 0) {
        throw new AppException(
          'WORK_ORDER_HAS_DOCS',
          `자재출고·생산입고를 먼저 취소해 주세요: ${docs.map((d) => d.docNo).join(', ')}`,
          HttpStatus.CONFLICT,
        );
      }
      await tx
        .update(workOrders)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(workOrders.id, id));
      await this.audit.record(
        {
          action: 'work_order.cancel',
          entity: 'work_order',
          entityId: id,
          after: { woNo: wo.woNo },
        },
        tx,
      );
    });
    return this.get(id);
  }

  // ── 공정 진행(P4-07) ─────────────────────────────────────

  /** 공정 진행 보드: 진행 중인 작업지시와 공정별 양품·불량·상태 */
  async board() {
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select({ wo: workOrders, item: items })
        .from(workOrders)
        .innerJoin(items, eq(items.id, workOrders.itemId))
        .where(eq(workOrders.status, 'open'))
        .orderBy(asc(workOrders.dueDate), asc(workOrders.woNo));
      const ids = rows.map((r) => r.wo.id);
      const progress = await progressIn(tx, ids);
      const steps = ids.length
        ? await tx
            .select({ st: workOrderSteps, partnerName: partners.name })
            .from(workOrderSteps)
            .leftJoin(partners, eq(partners.id, workOrderSteps.partnerId))
            .where(inArray(workOrderSteps.workOrderId, ids))
            .orderBy(asc(workOrderSteps.seq))
        : [];
      return rows.map((r) => ({
        ...this.header(r.wo),
        item: itemBrief(r.item),
        receivedQty: progress.get(r.wo.id)!.received,
        steps: steps
          .filter((x) => x.st.workOrderId === r.wo.id)
          .map(({ st, partnerName }) => stepDto(st, partnerName)),
      }));
    });
  }

  /** 공정 누계를 실적으로 다시 맞춘다 */
  private async refreshStepIn(tx: Transaction, step: StepRow, woQty: number) {
    const [sum] = await tx
      .select({
        good: sql<string>`coalesce(sum(${workOrderStepLogs.goodQty}), 0)`,
        defect: sql<string>`coalesce(sum(${workOrderStepLogs.defectQty}), 0)`,
        first: sql<string | null>`min(${workOrderStepLogs.logDate})`,
        last: sql<string | null>`max(${workOrderStepLogs.logDate})`,
      })
      .from(workOrderStepLogs)
      .where(eq(workOrderStepLogs.stepId, step.id));
    const good = round3(Number(sum!.good));
    const defect = round3(Number(sum!.defect));
    const done = good >= woQty;
    await tx
      .update(workOrderSteps)
      .set({
        goodQty: good,
        defectQty: defect,
        status: done ? 'done' : good + defect > 0 ? 'in_progress' : 'pending',
        startedOn: sum!.first,
        finishedOn: done ? sum!.last : null,
      })
      .where(eq(workOrderSteps.id, step.id));
  }

  private async stepsIn(tx: Transaction, woId: string) {
    return tx
      .select()
      .from(workOrderSteps)
      .where(eq(workOrderSteps.workOrderId, woId))
      .orderBy(asc(workOrderSteps.seq))
      .for('update');
  }

  /** 공정 실적 등록: 양품 누계는 앞 공정 양품 누계를 넘을 수 없다 */
  async addLog(id: string, stepId: string, input: StepLogInput) {
    const { companyId, userId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      const wo = await this.lockIn(tx, id);
      this.assertOpen(wo);
      const steps = await this.stepsIn(tx, id);
      const at = steps.findIndex((st) => st.id === stepId);
      if (at < 0) throw new NotFoundException();
      const step = steps[at]!;
      const prev = steps[at - 1];
      if (prev && round3(step.goodQty + input.goodQty) > prev.goodQty) {
        throw new AppException(
          'PROCESS_QTY_EXCEEDED',
          `앞 공정(${prev.name}) 양품 ${round3(prev.goodQty)}개보다 많이 진행할 수 없습니다.`,
          HttpStatus.CONFLICT,
        );
      }
      const [log] = await tx
        .insert(workOrderStepLogs)
        .values({
          companyId,
          stepId,
          workOrderId: id,
          logDate: input.logDate,
          goodQty: input.goodQty,
          defectQty: input.defectQty,
          worker: input.worker ?? null,
          memo: input.memo ?? null,
          createdBy: userId,
        })
        .returning({ id: workOrderStepLogs.id });
      await this.refreshStepIn(tx, step, wo.qty);
      await this.audit.record(
        {
          action: 'work_order.step_log',
          entity: 'work_order',
          entityId: id,
          after: { logId: log!.id, step: step.name, ...input },
        },
        tx,
      );
    });
    return this.get(id);
  }

  /** 공정 실적 지우기: 다음 공정이 이미 더 진행했으면 거부 */
  async removeLog(id: string, logId: string) {
    await this.db.tenant(async (tx) => {
      const wo = await this.lockIn(tx, id);
      this.assertOpen(wo);
      const [log] = await tx
        .select()
        .from(workOrderStepLogs)
        .where(and(eq(workOrderStepLogs.id, logId), eq(workOrderStepLogs.workOrderId, id)));
      if (!log) throw new NotFoundException();
      const steps = await this.stepsIn(tx, id);
      const at = steps.findIndex((st) => st.id === log.stepId);
      const step = steps[at]!;
      const next = steps[at + 1];
      if (next && next.goodQty > round3(step.goodQty - log.goodQty)) {
        throw new AppException(
          'PROCESS_QTY_EXCEEDED',
          `다음 공정(${next.name})이 이미 ${round3(next.goodQty)}개를 진행했습니다. 그 실적부터 지워 주세요.`,
          HttpStatus.CONFLICT,
        );
      }
      await tx.delete(workOrderStepLogs).where(eq(workOrderStepLogs.id, logId));
      await this.refreshStepIn(tx, step, wo.qty);
      await this.audit.record(
        {
          action: 'work_order.step_log_delete',
          entity: 'work_order',
          entityId: id,
          before: { logId, step: step.name, goodQty: log.goodQty, defectQty: log.defectQty },
        },
        tx,
      );
    });
    return this.get(id);
  }

  /** 공정 상태를 직접 바꾼다(덜 만들고 끝낸 공정을 완료로 등) */
  async updateStep(id: string, stepId: string, input: StepUpdateInput) {
    await this.db.tenant(async (tx) => {
      const wo = await this.lockIn(tx, id);
      this.assertOpen(wo);
      const [step] = await tx
        .select()
        .from(workOrderSteps)
        .where(and(eq(workOrderSteps.id, stepId), eq(workOrderSteps.workOrderId, id)));
      if (!step) throw new NotFoundException();
      await tx
        .update(workOrderSteps)
        .set({
          status: input.status,
          finishedOn: input.status === 'done' ? (step.finishedOn ?? step.startedOn) : null,
        })
        .where(eq(workOrderSteps.id, stepId));
      await this.audit.record(
        {
          action: 'work_order.step_update',
          entity: 'work_order',
          entityId: id,
          before: { step: step.name, status: step.status },
          after: input,
        },
        tx,
      );
    });
    return this.get(id);
  }

  // ── 자재출고·생산입고 ───────────────────────────────────

  /** 자재출고: 줄을 비우면 남은 소요량을 모두 꺼낸다 */
  async issue(id: string, input: WorkOrderIssueInput) {
    const docId = await this.run(async (tx) => {
      const wo = await this.lockIn(tx, id);
      this.assertOpen(wo);
      const warehouseId = await this.checkWarehouseIn(
        tx,
        input.warehouseId ?? wo.materialWarehouseId,
      );
      let lines = input.lines?.map((l) => ({ itemId: l.itemId, qty: l.qty, lotNo: l.lotNo }));
      if (!lines || lines.length === 0) {
        const p = (await progressIn(tx, [id])).get(id)!;
        const materials = await tx
          .select()
          .from(workOrderMaterials)
          .where(eq(workOrderMaterials.workOrderId, id))
          .orderBy(asc(workOrderMaterials.lineNo));
        lines = materials.flatMap((m) => {
          const left = round3(m.requiredQty - (p.consumed.get(m.itemId) ?? 0));
          return left > 0 ? [{ itemId: m.itemId, qty: left, lotNo: null }] : [];
        });
      }
      if (lines.length === 0) {
        throw new AppException(
          'NOTHING_TO_ISSUE',
          '더 꺼낼 자재가 없습니다(소요량을 모두 출고했습니다).',
        );
      }
      return this.tradeDocs.createIn(
        tx,
        {
          kind: 'production_issue',
          docDate: input.docDate,
          warehouseId,
          partnerId: wo.partnerId,
          memo: input.memo ?? `${wo.woNo} 자재출고`,
          lines: lines.map((l) => ({ ...l, warehouseId })),
        },
        { internal: true, workOrderId: id },
      );
    });
    return this.result(id, docId);
  }

  /**
   * 생산입고: 완성 수량을 넣고 자재를 자동 소모한다.
   * 자재별 소모량 = ⌈소요량 × 누계 입고 ÷ 지시 수량⌉ − 이미 출고·소모한 양(0 보다 클 때만).
   */
  async receipt(id: string, input: WorkOrderReceiptInput) {
    const docId = await this.run(async (tx) => {
      const wo = await this.lockIn(tx, id);
      this.assertOpen(wo);
      const p = (await progressIn(tx, [id])).get(id)!;
      const consumption: { itemId: string; qty: number; warehouseId: string }[] = [];
      if (input.backflush) {
        const cumulative = BigInt(toMilli(p.received) + toMilli(input.qty));
        const planned = BigInt(toMilli(wo.qty));
        const materials = await tx
          .select({ m: workOrderMaterials, item: items })
          .from(workOrderMaterials)
          .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
          .where(eq(workOrderMaterials.workOrderId, id))
          .orderBy(asc(workOrderMaterials.lineNo));
        for (const { m, item } of materials) {
          const required = BigInt(toMilli(m.requiredQty));
          const target = Number((required * cumulative + planned - 1n) / planned);
          const need = target - toMilli(p.consumed.get(m.itemId) ?? 0);
          if (need <= 0) continue;
          if (item.trackLot || item.trackSerial) {
            throw new AppException(
              'LOT_REQUIRED',
              `'${item.name}'은(는) LOT·시리얼 관리 자재라 자동 소모할 수 없습니다. 자재출고에서 LOT 을 지정해 먼저 출고해 주세요.`,
            );
          }
          consumption.push({
            itemId: m.itemId,
            qty: -fromMilli(need),
            warehouseId: wo.materialWarehouseId,
          });
        }
      }
      const warehouseId = await this.checkWarehouseIn(tx, input.warehouseId ?? wo.warehouseId);
      const docId = await this.tradeDocs.createIn(
        tx,
        {
          kind: 'production_receipt',
          docDate: input.docDate,
          warehouseId,
          partnerId: wo.partnerId,
          // 외주 가공: 가공단가 × 수량이 외주가공비(세금계산서)
          evidenceType: wo.partnerId ? (input.evidenceType ?? null) : null,
          memo: input.memo ?? `${wo.woNo} 생산입고`,
          lines: [
            ...consumption,
            {
              itemId: wo.itemId,
              qty: input.qty,
              warehouseId,
              lotNo: input.lotNo ?? null,
              unitPrice: wo.partnerId ? (input.unitPrice ?? null) : null,
            },
          ],
        },
        { internal: true, workOrderId: id },
      );
      if (input.complete) await this.completeIn(tx, wo);
      return docId;
    });
    return this.result(id, docId);
  }

  private async run(fn: (tx: Transaction) => Promise<string>) {
    try {
      return await this.db.tenant(fn);
    } catch (e) {
      throw this.tradeDocs.mapCreateError(e);
    }
  }

  private async result(id: string, docId: string) {
    const workOrder = await this.get(id);
    const doc = workOrder.docs.find((d) => d.id === docId)!;
    return { doc: { id: doc.id, kind: doc.kind, docNo: doc.docNo }, workOrder };
  }
}
