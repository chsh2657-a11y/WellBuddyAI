import { createHash } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  allocateProcessing,
  buildCostStatement,
  classifyManufacturingAccount,
  fromMilli,
  MANUFACTURING_CLASS_LABELS,
  MoneyError,
  toMilli,
} from '@wellbuddy/accounting-core';
import {
  accounts,
  ensureStandardAccounts,
  items,
  journalEntries,
  journalLines,
  productionCostings,
  stockMoves,
  tradeDocs,
  type Transaction,
  users,
} from '@wellbuddy/db';
import {
  COSTING_BASIS_LABELS,
  type CostingBasis,
  formatJournalNo,
  LEDGER_STATUSES,
} from '@wellbuddy/shared';
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { JournalsService } from '../accounting/journals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { InventoryService } from '../sales/inventory.service.js';
import { TradeDocsService } from '../sales/trade-docs.service.js';
import { itemBrief } from './boms.service.js';

/** 원가 대체 전표의 출처 */
const SOURCE = 'production_costing';
/** 재공품 */
const WIP_CODE = '169';

/** YYYY-MM → 첫날·마지막 날 */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, '0')}` };
}

const dayBefore = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** 원가 대체 전표와 그 역분개(가공비 집계에서 뺀다) */
const fromCosting = sql`(${journalEntries.source} = ${SOURCE} or (${journalEntries.source} = 'reversal' and exists (
  select 1 from journal_entries o where o.id = ${journalEntries.reversalOfId} and o.source = ${SOURCE})))`;

interface PoolLine {
  accountId: string;
  code: string;
  name: string;
  amount: number;
}

/**
 * 제조원가 계산(P4-08): 월말에 500번대 가공비를 그달 생산입고에 배부하고 원가 대체 전표를 만든다.
 * - 배부액은 생산입고 원가(allocated_cost)가 되어 재원가로 제품 → 매출원가까지 반영된다.
 * - 다시 계산하면 이전 전표를 역분개하고 바꿔 쓴다. 취소하면 원래대로 돌린다.
 * - 제조원가명세서는 재고 이동과 원가 대체액으로 만든다(항등식이 맞는다).
 */
@Injectable()
export class CostingService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly journals: JournalsService,
    private readonly tradeDocs: TradeDocsService,
    private readonly inventory: InventoryService,
  ) {}

  // ── 집계 ─────────────────────────────────────────────

  /** 그달 500번대 계정별 순발생액(원가 대체 전표 제외) */
  private async poolIn(tx: Transaction, start: string, end: string): Promise<PoolLine[]> {
    const rows = await tx
      .select({
        accountId: accounts.id,
        code: accounts.code,
        name: accounts.name,
        amount: sql<string>`coalesce(sum(${journalLines.debit} - ${journalLines.credit}), 0)`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(
        and(
          eq(accounts.group, 'manufacturing_cost'),
          inArray(journalEntries.status, [...LEDGER_STATUSES]),
          gte(journalEntries.entryDate, start),
          lte(journalEntries.entryDate, end),
          sql`not ${fromCosting}`,
        ),
      )
      .groupBy(accounts.id, accounts.code, accounts.name);
    return rows
      .map((r) => ({ ...r, amount: Number(r.amount) }))
      .filter((r) => r.amount !== 0)
      .sort((a, b) => a.code.localeCompare(b.code));
  }

  /** 그달 생산입고(완성품 이동) */
  private async targetsIn(tx: Transaction, start: string, end: string) {
    const rows = await tx
      .select({
        id: stockMoves.id,
        docId: stockMoves.docId,
        docNo: tradeDocs.docNo,
        date: stockMoves.moveDate,
        item: items,
        qty: stockMoves.qty,
        amount: stockMoves.amount,
        direct: stockMoves.directCost,
        allocated: stockMoves.allocatedCost,
      })
      .from(stockMoves)
      .innerJoin(tradeDocs, eq(tradeDocs.id, stockMoves.docId))
      .innerJoin(items, eq(items.id, stockMoves.itemId))
      .where(
        and(
          eq(stockMoves.costing, 'derived'),
          gte(stockMoves.moveDate, start),
          lte(stockMoves.moveDate, end),
        ),
      )
      .orderBy(asc(stockMoves.moveDate), asc(stockMoves.seq));
    return rows.map((r) => ({
      ...r,
      /** 재공품에서 가져온 재료비 */
      material: r.amount - r.direct - r.allocated,
    }));
  }

  private signature(pool: PoolLine[], targets: Awaited<ReturnType<CostingService['targetsIn']>>) {
    const text = [
      ...pool.map((p) => `${p.code}:${p.amount}`),
      '|',
      // 재료비는 위 단계 배부에 따라 달라지므로 넣지 않는다(가공비·생산입고 구성만 본다)
      ...targets.map((t) => `${t.id}:${t.qty}:${t.direct}`),
    ].join(',');
    return createHash('sha256').update(text).digest('hex');
  }

  private async rowIn(tx: Transaction, month: string) {
    const [row] = await tx
      .select()
      .from(productionCostings)
      .where(eq(productionCostings.month, month))
      .for('update');
    return row ?? null;
  }

  /** 이전 계산 지우기: 배부를 0 으로, 전표는 역분개(전기 전이면 삭제), 행 삭제. 재원가 대상 품목·문서 */
  private async undoIn(tx: Transaction, month: string) {
    const { start, end } = monthRange(month);
    const row = await this.rowIn(tx, month);
    const reset = await tx
      .update(stockMoves)
      .set({ allocatedCost: 0 })
      .where(
        and(
          eq(stockMoves.costing, 'derived'),
          gte(stockMoves.moveDate, start),
          lte(stockMoves.moveDate, end),
          ne(stockMoves.allocatedCost, 0),
        ),
      )
      .returning({ itemId: stockMoves.itemId, docId: stockMoves.docId });
    if (row) {
      await tx.delete(productionCostings).where(eq(productionCostings.id, row.id));
      if (row.entryId) await this.retireIn(tx, row.entryId, month);
    }
    return { row, reset };
  }

  private async retireIn(tx: Transaction, entryId: string, month: string) {
    const [entry] = await tx
      .select({ status: journalEntries.status, entryDate: journalEntries.entryDate })
      .from(journalEntries)
      .where(eq(journalEntries.id, entryId));
    if (!entry || entry.status === 'reversed') return;
    if (entry.status === 'posted') {
      await this.journals.reverseIn(
        tx,
        entryId,
        { entryDate: entry.entryDate, description: `[제조원가 정정] ${month} 가공비 대체` },
        { system: true },
      );
    } else {
      await this.journals.discardIn(tx, entryId);
    }
  }

  // ── 실행·취소 ─────────────────────────────────────────

  async run(month: string, basis: CostingBasis) {
    const { companyId, userId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`costing:${companyId}`}))`);
      await ensureStandardAccounts(tx, companyId);
      const { start, end } = monthRange(month);
      const { row: before, reset } = await this.undoIn(tx, month);
      // 배부 전 상태로 먼저 재원가: 재료비 비율이 이 달 배부에 영향받지 않게(다시 계산해도 같은 결과)
      if (reset.length > 0) {
        await this.tradeDocs.settleIn(
          tx,
          [...new Set(reset.map((r) => r.itemId))],
          [...new Set(reset.map((r) => r.docId))],
        );
      }

      const pool = await this.poolIn(tx, start, end);
      const total = pool.reduce((s, p) => s + p.amount, 0);
      if (total < 0) {
        throw new AppException(
          'COSTING_NEGATIVE',
          `${month} 제조원가 계정의 순발생액이 음수(${total.toLocaleString('ko-KR')}원)입니다. 전표를 확인해 주세요.`,
        );
      }
      const targets = await this.targetsIn(tx, start, end);
      if (total > 0 && targets.length === 0) {
        throw new AppException(
          'COSTING_NO_RECEIPTS',
          `${month}에 생산입고가 없어 가공비 ${total.toLocaleString('ko-KR')}원을 배부할 곳이 없습니다.`,
        );
      }
      let allocation: Map<string, number>;
      try {
        allocation = allocateProcessing(total, targets, basis);
      } catch (e) {
        if (e instanceof MoneyError) throw new AppException('COSTING_INVALID', e.message);
        throw e;
      }
      for (const t of targets) {
        const amount = allocation.get(t.id) ?? 0;
        if (amount !== 0) {
          await tx.update(stockMoves).set({ allocatedCost: amount }).where(eq(stockMoves.id, t.id));
        }
      }
      // 재원가: 생산입고 원가 전표와 그 제품의 매출원가까지 맞춘다
      await this.tradeDocs.settleIn(
        tx,
        [...new Set(targets.map((t) => t.item.id))],
        [...new Set(targets.map((t) => t.docId))],
      );

      let entryId: string | null = null;
      if (total > 0) {
        const [wip] = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.code, WIP_CODE));
        const memo = `[제조원가] ${month} 가공비 대체`;
        entryId = await this.journals.createIn(
          tx,
          {
            entry: {
              entryDate: end,
              type: 'general',
              description: memo,
              lines: [
                { accountId: wip!.id, debit: total, credit: 0, memo },
                ...pool.map((p) => ({
                  accountId: p.accountId,
                  debit: p.amount < 0 ? -p.amount : 0,
                  credit: p.amount > 0 ? p.amount : 0,
                  memo,
                })),
              ],
            },
            status: 'posted',
          },
          { source: SOURCE, sourceRef: month },
        );
      }
      await tx.insert(productionCostings).values({
        companyId,
        month,
        basis,
        processingTotal: total,
        receiptCount: targets.length,
        entryId,
        signature: this.signature(pool, targets),
        calculatedBy: userId,
      });
      await this.audit.record(
        {
          action: before ? 'production_costing.rerun' : 'production_costing.run',
          entity: 'production_costing',
          entityId: null,
          before: before && { processingTotal: before.processingTotal, basis: before.basis },
          after: { month, basis, processingTotal: total, receipts: targets.length },
        },
        tx,
      );
    });
    return this.preview(month);
  }

  async cancel(month: string) {
    const { companyId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`costing:${companyId}`}))`);
      const { row, reset } = await this.undoIn(tx, month);
      if (!row) throw new NotFoundException();
      await this.tradeDocs.settleIn(
        tx,
        [...new Set(reset.map((r) => r.itemId))],
        [...new Set(reset.map((r) => r.docId))],
      );
      await this.audit.record(
        {
          action: 'production_costing.cancel',
          entity: 'production_costing',
          entityId: null,
          before: { month, processingTotal: row.processingTotal },
        },
        tx,
      );
    });
    return this.preview(month);
  }

  // ── 조회 ─────────────────────────────────────────────

  private async costingDtoIn(
    tx: Transaction,
    row: typeof productionCostings.$inferSelect | null,
    current: string,
  ) {
    if (!row) return null;
    const [entry] = row.entryId
      ? await tx
          .select({
            id: journalEntries.id,
            entryDate: journalEntries.entryDate,
            entryNo: journalEntries.entryNo,
            status: journalEntries.status,
          })
          .from(journalEntries)
          .where(eq(journalEntries.id, row.entryId))
      : [];
    const [by] = row.calculatedBy
      ? await tx.select({ name: users.name }).from(users).where(eq(users.id, row.calculatedBy))
      : [];
    return {
      month: row.month,
      basis: row.basis,
      basisLabel: COSTING_BASIS_LABELS[row.basis],
      processingTotal: row.processingTotal,
      receiptCount: row.receiptCount,
      entry: entry
        ? {
            id: entry.id,
            number: formatJournalNo(entry.entryDate, entry.entryNo),
            status: entry.status,
          }
        : null,
      calculatedAt: row.calculatedAt.toISOString(),
      calculatedByName: by?.name ?? null,
      /** 계산한 뒤 가공비나 생산입고가 바뀌었다 */
      stale: row.signature !== current,
    };
  }

  /** 계산 전후 화면: 계정별 가공비, 대상 생산입고와 배부액, 계산 상태 */
  async preview(month: string) {
    return this.db.tenant(async (tx) => {
      const { start, end } = monthRange(month);
      const pool = await this.poolIn(tx, start, end);
      const targets = await this.targetsIn(tx, start, end);
      const row = await this.rowIn(tx, month);
      return {
        month,
        pool: pool.map((p) => {
          const cls = classifyManufacturingAccount(p.code);
          return { ...p, class: cls, classLabel: MANUFACTURING_CLASS_LABELS[cls] };
        }),
        poolTotal: pool.reduce((s, p) => s + p.amount, 0),
        receipts: targets.map((t) => ({
          moveId: t.id,
          docId: t.docId,
          docNo: t.docNo,
          date: t.date,
          item: itemBrief(t.item),
          qty: t.qty,
          material: t.material,
          outsourcing: t.direct,
          allocated: t.allocated,
          total: t.amount,
        })),
        costing: await this.costingDtoIn(tx, row, this.signature(pool, targets)),
      };
    });
  }

  /** 월별 계산 이력(최근 순) */
  async list() {
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select()
        .from(productionCostings)
        .orderBy(desc(productionCostings.month));
      const result = [];
      for (const row of rows) {
        const { start, end } = monthRange(row.month);
        const current = this.signature(
          await this.poolIn(tx, start, end),
          await this.targetsIn(tx, start, end),
        );
        result.push((await this.costingDtoIn(tx, row, current))!);
      }
      return result;
    });
  }

  /** 제품별 원가: 생산량·재료비·외주가공비·배부 가공비·합계·단위원가 */
  async productCosts(month: string) {
    return this.db.tenant(async (tx) => {
      const { start, end } = monthRange(month);
      const targets = await this.targetsIn(tx, start, end);
      const byItem = new Map<
        string,
        {
          item: ReturnType<typeof itemBrief>;
          qty: number;
          material: number;
          outsourcing: number;
          allocated: number;
          total: number;
        }
      >();
      for (const t of targets) {
        const r = byItem.get(t.item.id) ?? {
          item: itemBrief(t.item),
          qty: 0,
          material: 0,
          outsourcing: 0,
          allocated: 0,
          total: 0,
        };
        r.qty = fromMilli(toMilli(r.qty) + toMilli(t.qty));
        r.material += t.material;
        r.outsourcing += t.direct;
        r.allocated += t.allocated;
        r.total += t.amount;
        byItem.set(t.item.id, r);
      }
      return [...byItem.values()]
        .map((r) => ({ ...r, unitCost: r.qty > 0 ? Math.round(r.total / r.qty) : 0 }))
        .sort((a, b) => a.item.code.localeCompare(b.item.code));
    });
  }

  /** 제조원가명세서(월 단위 기간) */
  async statement(fromMonth: string, toMonth: string) {
    if (fromMonth > toMonth) {
      throw new AppException('RANGE_INVALID', '시작 월이 끝 월보다 늦습니다.');
    }
    const { companyId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      await ensureStandardAccounts(tx, companyId);
      const start = monthRange(fromMonth).start;
      const end = monthRange(toMonth).end;
      // 묶음 안 소모: 제품(반제품) 투입과 원재료 소모
      const consumed = await tx
        .select({
          kind: items.kind,
          amount: sql<string>`coalesce(sum(-${stockMoves.amount}), 0)`,
        })
        .from(stockMoves)
        .innerJoin(items, eq(items.id, stockMoves.itemId))
        .where(
          and(
            isNotNull(stockMoves.groupId),
            ne(stockMoves.costing, 'derived'),
            gte(stockMoves.moveDate, start),
            lte(stockMoves.moveDate, end),
          ),
        )
        .groupBy(items.kind);
      const semiConsumed = consumed
        .filter((c) => c.kind === 'product')
        .reduce((s, c) => s + Number(c.amount), 0);
      const materialConsumed = consumed
        .filter((c) => c.kind !== 'product')
        .reduce((s, c) => s + Number(c.amount), 0);
      const [made] = await tx
        .select({
          amount: sql<string>`coalesce(sum(${stockMoves.amount}), 0)`,
          direct: sql<string>`coalesce(sum(${stockMoves.directCost}), 0)`,
          allocated: sql<string>`coalesce(sum(${stockMoves.allocatedCost}), 0)`,
        })
        .from(stockMoves)
        .where(
          and(
            eq(stockMoves.costing, 'derived'),
            gte(stockMoves.moveDate, start),
            lte(stockMoves.moveDate, end),
          ),
        );
      // 원가 대체 전표(역분개 차감)로 재공품에 넣은 계정별 금액
      const transferred = await tx
        .select({
          code: accounts.code,
          name: accounts.name,
          amount: sql<string>`coalesce(sum(${journalLines.credit} - ${journalLines.debit}), 0)`,
        })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
        .where(
          and(
            eq(accounts.group, 'manufacturing_cost'),
            inArray(journalEntries.status, [...LEDGER_STATUSES]),
            gte(journalEntries.entryDate, start),
            lte(journalEntries.entryDate, end),
            fromCosting,
          ),
        )
        .groupBy(accounts.code, accounts.name);
      const pool = await this.poolIn(tx, start, end);
      const transferredLines = transferred.map((t) => ({
        code: t.code,
        name: t.name,
        amount: Number(t.amount),
      }));
      const statement = buildCostStatement({
        materialConsumed,
        transferred: transferredLines,
        outsourcing: Number(made!.direct),
        semiConsumed,
        openingWip: await this.inventory.wipValueIn(tx, dayBefore(start)),
        closingWip: await this.inventory.wipValueIn(tx, end),
        completed: Number(made!.amount),
      });
      const poolTotal = pool.reduce((s, p) => s + p.amount, 0);
      const transferredTotal = transferredLines.reduce((s, t) => s + t.amount, 0);
      return {
        from: fromMonth,
        to: toMonth,
        ...statement,
        /** 아직 재공품으로 대체하지 않은 가공비(원가 계산을 하지 않은 달) */
        unallocated: poolTotal - transferredTotal,
      };
    });
  }
}
