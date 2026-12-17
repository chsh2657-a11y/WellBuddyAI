import type { NestExpressApplication } from '@nestjs/platform-express';
import { type Costing, costMoves, type StockGroup } from '@wellbuddy/accounting-core';
import { createDb } from '@wellbuddy/db';
import { TEST_DATABASE_URL_OWNER, truncateAll } from '@wellbuddy/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, ownerWithCompany } from './helpers.js';

interface WorkOrder {
  id: string;
  woNo: string;
  qty: number;
  status: string;
  receivedQty: number;
  wip: number;
  steps: { id: string; name: string; status: string; goodQty: number; defectQty: number }[];
}
interface DocResult {
  doc: { id: string; docNo: string };
  workOrder: WorkOrder;
}
interface Journal {
  status: string;
  lines: { accountCode: string; debit: number; credit: number }[];
}
interface MrpRow {
  item: { name: string };
  kind: 'make' | 'buy';
  level: number;
  gross: number;
  onHand: number;
  incoming: number;
  allocated: number;
  net: number;
}
interface Statement {
  material: { consumed: number; total: number };
  labor: { accounts: { code: string; amount: number }[]; total: number };
  overhead: { accounts: { code: string; amount: number }[]; outsourcing: number; total: number };
  totalManufacturing: number;
  openingWip: number;
  semiConsumed: number;
  subtotal: number;
  closingWip: number;
  otherTransfer: number;
  completed: number;
  unallocated: number;
}

/** 재현 가능한 의사 난수(mulberry32) */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

/**
 * P4-09 단계 완료 기준: BOM → MPS·MRP → 발주·입고 → 작업지시(자재출고·생산입고·외주·공정 실적) → 판매 →
 * 소급 매입 → 월말 원가계산까지 이어 가도, 어떤 순서·소급·취소를 섞어도 장부가 맞는지 확인한다.
 *  - 재고금액 = 재고자산 잔액(146·150·153), 재공품 169 잔액 = 열린 작업지시 재공품 합
 *  - 저장된 이동 금액 = 엔진으로 처음부터 다시 계산한 금액(작업지시 묶음·외주가공비·배부 가공비 포함)
 *  - 제조원가명세서 항등식(당기제품제조원가 = 생산입고 금액 합, 타계정 대체 0)
 *  (a) 3단계 BOM 의 정해진 시나리오  (b) 시드를 고정한 무작위 시나리오 3개
 */
describe('P4 단계 완료 기준(생산 → 재공품 → 제품 → 매출원가, 제조원가명세서)', () => {
  let app: NestExpressApplication;
  const ownerDb = createDb(TEST_DATABASE_URL_OWNER, { max: 1 });

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
  });

  afterAll(async () => {
    await ownerDb.$client.end();
    await app.close();
  });

  interface Ctx {
    agent: Agent;
    companyId: string;
    acc: Record<string, string>;
  }

  const setup = async (email: string, name: string): Promise<Ctx> => {
    const { agent, companyId } = await ownerWithCompany(app, email, name);
    const acc: Record<string, string> = {};
    for (const a of (await agent.get('/api/accounts').expect(200)).body as {
      id: string;
      code: string;
    }[]) {
      acc[a.code] = a.id;
    }
    return { agent, companyId, acc };
  };

  const expense = (ctx: Ctx, date: string, code: string, amount: number) =>
    ctx.agent
      .post('/api/journals')
      .send({
        entry: {
          entryDate: date,
          description: `${code} 제조경비`,
          lines: [
            { accountId: ctx.acc[code], debit: amount, credit: 0 },
            { accountId: ctx.acc['101'], debit: 0, credit: amount },
          ],
        },
        status: 'posted',
      })
      .expect(201);

  const statementOf = async (ctx: Ctx, from: string, to: string) =>
    (await ctx.agent.get('/api/production/cost-statement').query({ from, to }).expect(200))
      .body as Statement;

  /**
   * 불변식
   * 1. 재고 대사: 계정별 재고금액 = 장부 잔액(재공품 169 포함), 시산표 대차 일치
   * 2. 매출원가(451·455) = 판매 쪽 이동 금액 합(부호 반대)
   * 3. 생산 문서마다 전기된 원가 전표, 외주 가공품 입고는 외주가공비 전표
   * 4. 원가 계산한 달: 배부 가공비 합 = 원가 대체 전표 금액
   * 5. 제조원가명세서(첫 달부터 그 달까지, 달마다): 타계정 대체 0, 기말재공품 = 169, 당기제품제조원가 = 생산입고 합
   * 6. 저장된 이동 금액 = 엔진 재계산, 작업지시별 남은 재공품 = 엔진의 묶음 잔액(완료한 지시는 0), 합 = 169 잔액
   */
  const checkInvariants = async (ctx: Ctx, months: string[], label: string) => {
    const { agent, companyId } = ctx;
    const last = months[months.length - 1]!;
    const date = monthEnd(last);

    for (const m of months) {
      const d = monthEnd(m);
      const reconcile = (await agent.get('/api/inventory/reconcile').query({ date: d }).expect(200))
        .body as {
        balanced: boolean;
        rows: { code: string; stockValue: number; ledgerBalance: number; difference: number }[];
      };
      expect(
        reconcile.rows.filter((r) => r.difference !== 0),
        `${label}: ${d} 재고–장부 차이`,
      ).toEqual([]);
      expect(reconcile.balanced).toBe(true);
      const wip = reconcile.rows.find((r) => r.code === '169')?.ledgerBalance ?? 0;

      // 5. 명세서(그 달)
      const s = await statementOf(ctx, m, m);
      expect(s.otherTransfer, `${label}: ${m} 타계정 대체`).toBe(0);
      expect(s.closingWip, `${label}: ${m} 기말재공품`).toBe(wip);
      expect(s.subtotal).toBe(s.openingWip + s.totalManufacturing + s.semiConsumed);
      expect(s.totalManufacturing).toBe(s.material.total + s.labor.total + s.overhead.total);
    }

    const tb = (await agent.get('/api/reports/trial-balance').query({ date }).expect(200)).body as {
      balanced: boolean;
      rows: { code: string; debit: number; credit: number }[];
    };
    expect(tb.balanced, `${label}: 시산표`).toBe(true);
    const ledger = (code: string) =>
      tb.rows.filter((r) => r.code === code).reduce((s, r) => s + r.debit - r.credit, 0);

    // 2. 매출원가
    const [sold] = (
      await ownerDb.execute<{ amount: string }>(sql`
        select coalesce(sum(m.amount), 0) as amount
        from stock_moves m join trade_docs d on d.id = m.doc_id
        where m.company_id = ${companyId} and d.status = 'posted'
          and d.kind in ('shipment', 'sale', 'sales_return', 'adjustment')`)
    ).rows as [{ amount: string }];
    expect(ledger('451') + ledger('455') + Number(sold.amount), `${label}: 매출원가`).toBe(0);

    // 3. 생산 문서의 전표
    const docs = (
      await ownerDb.execute<{
        doc_no: string;
        supply_total: string;
        moved: string;
        cost_status: string | null;
        main_status: string | null;
      }>(sql`
        select d.doc_no, d.supply_total,
          coalesce((select sum(abs(m.amount)) from stock_moves m where m.doc_id = d.id), 0) as moved,
          c.status as cost_status, e.status as main_status
        from trade_docs d
        left join journal_entries c on c.id = d.cost_entry_id
        left join journal_entries e on e.id = d.entry_id
        where d.company_id = ${companyId} and d.status = 'posted'
          and d.kind in ('production_issue', 'production_receipt')`)
    ).rows;
    for (const d of docs) {
      if (Number(d.moved) !== 0) {
        expect(d.cost_status, `${label}: ${d.doc_no} 원가 전표`).toBe('posted');
      }
      if (Number(d.supply_total) !== 0) {
        expect(d.main_status, `${label}: ${d.doc_no} 외주가공비 전표`).toBe('posted');
      }
    }

    // 4. 원가 계산한 달
    const costings = (
      await ownerDb.execute<{
        month: string;
        processing_total: string;
        entry_status: string | null;
        allocated: string;
      }>(sql`
        select c.month, c.processing_total, e.status as entry_status,
          (select coalesce(sum(m.allocated_cost), 0) from stock_moves m
            where m.company_id = c.company_id and m.costing = 'derived'
              and to_char(m.move_date, 'YYYY-MM') = c.month) as allocated
        from production_costings c left join journal_entries e on e.id = c.entry_id
        where c.company_id = ${companyId}`)
    ).rows;
    for (const c of costings) {
      expect(Number(c.allocated), `${label}: ${c.month} 배부 합`).toBe(Number(c.processing_total));
      if (Number(c.processing_total) !== 0) expect(c.entry_status).toBe('posted');
    }
    // 원가 계산하지 않은 달에는 배부 가공비가 없다
    const [stray] = (
      await ownerDb.execute<{ n: string }>(sql`
        select count(*) as n from stock_moves m
        where m.company_id = ${companyId} and m.allocated_cost <> 0
          and not exists (select 1 from production_costings c
            where c.company_id = m.company_id and c.month = to_char(m.move_date, 'YYYY-MM'))`)
    ).rows as [{ n: string }];
    expect(Number(stray.n), `${label}: 계산 안 한 달의 배부`).toBe(0);

    // 5. 명세서(전체 기간)
    const all = await statementOf(ctx, months[0]!, last);
    const [made] = (
      await ownerDb.execute<{ amount: string }>(sql`
        select coalesce(sum(amount), 0) as amount from stock_moves
        where company_id = ${companyId} and costing = 'derived' and move_date <= ${date}`)
    ).rows as [{ amount: string }];
    expect(all).toMatchObject({
      openingWip: 0,
      otherTransfer: 0,
      closingWip: ledger('169'),
      completed: Number(made.amount),
    });

    // 6. 엔진 재계산
    const moves = (
      await ownerDb.execute<{
        id: string;
        item_id: string;
        warehouse_id: string;
        move_date: string;
        seq: string;
        qty: string;
        amount: string;
        costing: Costing;
        lot_no: string | null;
        doc_id: string | null;
        group_id: string | null;
        direct_cost: string;
        allocated_cost: string;
        wo_qty: string | null;
        wo_status: string | null;
      }>(sql`
        select m.id, m.item_id, m.warehouse_id, to_char(m.move_date, 'YYYY-MM-DD') as move_date,
          m.seq, m.qty, m.amount, m.costing, m.lot_no, m.doc_id, m.group_id, m.direct_cost,
          m.allocated_cost, w.qty as wo_qty, w.status as wo_status
        from stock_moves m left join work_orders w on w.id = m.group_id
        where m.company_id = ${companyId}`)
    ).rows;
    const materials = new Map<string, Map<string, number>>();
    for (const r of (
      await ownerDb.execute<{ work_order_id: string; item_id: string; required_qty: string }>(sql`
        select work_order_id, item_id, required_qty from work_order_materials
        where company_id = ${companyId}`)
    ).rows) {
      const map = materials.get(r.work_order_id) ?? new Map<string, number>();
      map.set(r.item_id, Number(r.required_qty));
      materials.set(r.work_order_id, map);
    }
    const groups = new Map<string, StockGroup>();
    const result = costMoves(
      moves.map((m) => {
        let group: StockGroup | null = null;
        if (m.group_id) {
          group = groups.get(m.group_id) ?? {
            id: m.group_id,
            qty: Number(m.wo_qty),
            closed: m.wo_status === 'completed',
            materials: materials.get(m.group_id),
          };
          groups.set(m.group_id, group);
        }
        return {
          id: m.id,
          itemId: m.item_id,
          warehouseId: m.warehouse_id,
          date: m.move_date,
          seq: Number(m.seq),
          qty: Number(m.qty),
          costing: m.costing,
          amount: Number(m.amount),
          lotNo: m.lot_no,
          docId: m.doc_id ?? undefined,
          group,
          addedCost: Number(m.direct_cost) + Number(m.allocated_cost),
        };
      }),
    );
    const drift = moves.filter((m) => result.amounts.get(m.id) !== Number(m.amount));
    expect(drift, `${label}: 재원가 차이`).toEqual([]);

    const workOrders = (await agent.get('/api/production/work-orders').expect(200)).body as {
      id: string;
      woNo: string;
      status: string;
      wip: number;
    }[];
    for (const w of workOrders) {
      const engine = result.groups.get(w.id) ?? 0;
      expect(w.wip, `${label}: ${w.woNo} 재공품`).toBe(engine);
      if (w.status !== 'open') expect(engine, `${label}: ${w.woNo} 완료·취소`).toBe(0);
    }
    expect(
      workOrders.reduce((s, w) => s + w.wip, 0),
      `${label}: 169 = 열린 지시 재공품`,
    ).toBe(ledger('169'));
    return { ledger, workOrders };
  };

  it('(a) 3단계 BOM: MPS → MRP → 발주·입고 → 반제품·외주·완제품 생산 → 판매 → 소급 매입 → 원가 계산', async () => {
    const ctx = await setup('fixed@p4.local', '바른가구');
    const { agent } = ctx;
    const item: Record<string, string> = {};
    for (const [key, body] of Object.entries({
      F: { name: '전동 책상', kind: 'product', salesPrice: 150_000 },
      S: { name: '책상 프레임', kind: 'product' },
      T: { name: '책상 상판', kind: 'product' },
      K: { name: '강관', kind: 'material', unit: 'M' },
      W: { name: '합판', kind: 'material' },
      B: { name: '볼트', kind: 'material' },
    })) {
      item[key] = (await agent.post('/api/items').send(body).expect(201)).body.id;
    }
    const partner = async (name: string, kind: string) =>
      (await agent.post('/api/partners').send({ name, kind }).expect(201)).body.id as string;
    const supplier = await partner('대한자재', 'supplier');
    const outsourcer = await partner('한빛가공', 'supplier');
    const customer = await partner('서울오피스', 'customer');
    const doc = async (id: string) =>
      (await agent.get(`/api/trade-docs/${id}`).expect(200)).body as {
        supplyTotal: number;
        vatTotal: number;
        costEntry: { id: string } | null;
      };
    const lines = async (docId: string) => {
      const j = (await agent.get(`/api/journals/${(await doc(docId)).costEntry!.id}`).expect(200))
        .body as Journal;
      return j.lines.map((l) => `${l.accountCode} ${l.debit}/${l.credit}`).sort();
    };

    // ── BOM 3단계: 전동 책상 ← 프레임·상판·볼트 12(로스 5%), 프레임 ← 강관 3.2m(로스 10%)·볼트 8, 상판 ← 합판 1.5
    const bom = (id: string | undefined, body: object[]) =>
      agent.put(`/api/production/boms/${id}`).send({ lines: body }).expect(200);
    await bom(item.F, [
      { componentItemId: item.S, qty: 1 },
      { componentItemId: item.T, qty: 1 },
      { componentItemId: item.B, qty: 12, lossRate: 5 },
    ]);
    await bom(item.S, [
      { componentItemId: item.K, qty: 3.2, lossRate: 10 },
      { componentItemId: item.B, qty: 8 },
    ]);
    await bom(item.T, [{ componentItemId: item.W, qty: 1.5 }]);
    const exploded = (
      await agent.get(`/api/production/boms/${item.F}/explode`).query({ qty: 10 }).expect(200)
    ).body as {
      rows: { level: number; item: { name: string }; qty: number }[];
      totals: { item: { name: string }; qty: number }[];
    };
    expect(exploded.rows.map((r) => `${r.level}:${r.item.name}=${r.qty}`)).toEqual([
      '1:책상 프레임=10',
      '2:강관=35.2',
      '2:볼트=80',
      '1:책상 상판=10',
      '2:합판=15',
      '1:볼트=126',
    ]);
    expect(Object.fromEntries(exploded.totals.map((t) => [t.item.name, t.qty]))).toEqual({
      '책상 프레임': 10,
      '책상 상판': 10,
      강관: 35.2,
      합판: 15,
      볼트: 206,
    });

    // ── MPS → MRP: 3단계 순소요, 볼트는 두 단계에서 모인다(낮은 단계 코드 2)
    const plan = (
      await agent
        .post('/api/production/plans')
        .send({ itemId: item.F, planDate: '2026-11-20', qty: 10 })
        .expect(201)
    ).body as { id: string };
    const mrp = async () =>
      Object.fromEntries(
        ((await agent.get('/api/production/mrp').expect(200)).body.rows as MrpRow[]).map((r) => [
          r.item.name,
          r,
        ]),
      );
    const brief = (r: MrpRow) => [r.kind, r.level, r.gross, r.onHand, r.incoming, r.net];
    let m = await mrp();
    expect(Object.fromEntries(Object.entries(m).map(([k, r]) => [k, brief(r)]))).toEqual({
      '전동 책상': ['make', 0, 10, 0, 0, 10],
      '책상 프레임': ['make', 1, 10, 0, 0, 10],
      '책상 상판': ['make', 1, 10, 0, 0, 10],
      강관: ['buy', 2, 35.2, 0, 0, 35.2],
      볼트: ['buy', 2, 206, 0, 0, 206],
      합판: ['buy', 2, 15, 0, 0, 15],
    });

    // 구매 제안 그대로 발주 → 입고 예정 → 입고
    const price: Record<string, number> = { 강관: 8000, 볼트: 100, 합판: 20_000 };
    const key: Record<string, string> = { 강관: 'K', 볼트: 'B', 합판: 'W' };
    const buy = Object.values(m).filter((r) => r.kind === 'buy');
    const po = (
      await agent
        .post('/api/trade-docs')
        .send({
          kind: 'purchase_order',
          docDate: '2026-11-01',
          partnerId: supplier,
          lines: buy.map((r) => ({
            itemId: item[key[r.item.name]!],
            qty: r.net,
            unitPrice: price[r.item.name],
          })),
        })
        .expect(201)
    ).body as { id: string; lines: { id: string; itemId: string; qty: number }[] };
    m = await mrp();
    for (const name of ['강관', '볼트', '합판']) {
      expect(m[name], name).toMatchObject({ incoming: m[name]!.gross, net: 0 });
    }
    await agent
      .post('/api/trade-docs')
      .send({
        kind: 'receipt',
        docDate: '2026-11-02',
        partnerId: supplier,
        sourceDocId: po.id,
        lines: po.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, sourceLineId: l.id })),
      })
      .expect(201);
    m = await mrp();
    for (const name of ['강관', '볼트', '합판']) {
      expect(m[name], name).toMatchObject({ onHand: m[name]!.gross, incoming: 0, net: 0 });
    }

    // ── 공정: 프레임은 재단 → 용접
    const proc = async (name: string) =>
      (await agent.post('/api/production/processes').send({ name }).expect(201)).body.id as string;
    const cut = await proc('재단');
    const weld = await proc('용접');
    await agent
      .put(`/api/production/routings/${item.S}`)
      .send({ steps: [{ processId: cut }, { processId: weld }] })
      .expect(200);

    // ── 작업지시: 프레임(사내)·상판(외주)·전동 책상(계획에서). 지시를 내면 MRP 순소요는 모두 0
    const createWo = async (body: object) =>
      (await agent.post('/api/production/work-orders').send(body).expect(201)).body as WorkOrder;
    const woS = await createWo({ itemId: item.S, qty: 10, startDate: '2026-11-03' });
    const woT = await createWo({
      itemId: item.T,
      qty: 10,
      startDate: '2026-11-03',
      partnerId: outsourcer,
    });
    const woF = await createWo({
      itemId: item.F,
      qty: 10,
      startDate: '2026-11-11',
      planId: plan.id,
    });
    // 완제품은 지시 수량이 입고 예정으로 잡혀 순소요 0, 하위 품목은 더 만들거나 살 것이 없다
    expect(Object.values(await mrp()).map((r) => [r.item.name, r.incoming, r.net])).toEqual([
      ['전동 책상', 10, 0],
    ]);
    const issue = async (w: WorkOrder, body: object) =>
      (await agent.post(`/api/production/work-orders/${w.id}/issues`).send(body).expect(201))
        .body as DocResult;
    const receipt = async (w: WorkOrder, body: object) =>
      (await agent.post(`/api/production/work-orders/${w.id}/receipts`).send(body).expect(201))
        .body as DocResult;
    const log = (w: WorkOrder, stepId: string, body: object) =>
      agent.post(`/api/production/work-orders/${w.id}/steps/${stepId}/logs`).send(body).expect(201);

    // 프레임: 자재 전량 출고 → 공정 실적 → 부분 입고 6 → 입고 4 로 완료
    const sIssue = await issue(woS, { docDate: '2026-11-03' });
    // 강관 35.2 × 8,000 + 볼트 80 × 100
    expect(sIssue.workOrder.wip).toBe(289_600);
    const [cutStep, weldStep] = woS.steps.map((s) => s.id) as [string, string];
    await log(woS, cutStep, { logDate: '2026-11-04', goodQty: 10 });
    await log(woS, weldStep, { logDate: '2026-11-04', goodQty: 6 });
    const sR1 = await receipt(woS, { docDate: '2026-11-04', qty: 6 });
    expect(sR1.workOrder).toMatchObject({ receivedQty: 6, wip: 115_840 });
    await log(woS, weldStep, { logDate: '2026-11-05', goodQty: 4 });
    const sR2 = await receipt(woS, { docDate: '2026-11-05', qty: 4, complete: true });
    expect(sR2.workOrder).toMatchObject({ status: 'completed', receivedQty: 10, wip: 0 });
    expect(
      sR2.workOrder.steps.map((s) => `${s.name}:${s.status}:${s.goodQty}/${s.defectQty}`),
    ).toEqual(['재단:done:10/0', '용접:done:10/0']);

    // 상판(외주): 합판 사급 → 가공품 입고(가공비 5,000 × 10, 부가세 별도)
    await issue(woT, { docDate: '2026-11-03' });
    const tR = await receipt(woT, {
      docDate: '2026-11-10',
      qty: 10,
      unitPrice: 5000,
      complete: true,
    });
    expect(await doc(tR.doc.id)).toMatchObject({ supplyTotal: 50_000, vatTotal: 5000 });
    expect(await lines(tR.doc.id)).toEqual([
      '150 350000/0',
      '169 0/350000',
      '169 50000/0',
      '533 0/50000',
    ]);

    // 전동 책상: 출고 없이 생산입고만(자재 자동 소모) 4 → 6 으로 완료
    const fR1 = await receipt(woF, { docDate: '2026-11-12', qty: 4 });
    // 프레임 4 × 28,960 + 상판 4 × 35,000 + 볼트 50.4 × 100
    expect(await lines(fR1.doc.id)).toContain('150 260880/0');
    expect(fR1.workOrder).toMatchObject({ receivedQty: 4, wip: 0 });
    const fR2 = await receipt(woF, { docDate: '2026-11-14', qty: 6, complete: true });
    expect(await lines(fR2.doc.id)).toContain('150 391320/0');
    await agent.patch(`/api/production/plans/${plan.id}`).send({ status: 'closed' }).expect(200);

    // ── 판매 3대: 매출원가 = 3 × 65,220
    const sale = (
      await agent
        .post('/api/trade-docs')
        .send({
          kind: 'sale',
          docDate: '2026-11-20',
          partnerId: customer,
          lines: [{ itemId: item.F, qty: 3 }],
        })
        .expect(201)
    ).body as { id: string };
    expect(await lines(sale.id)).toEqual(['150 0/195660', '455 195660/0']);

    // ── 소급 매입: 11/1 강관 4.8m @13,000 → 평균 8,600 → 프레임 → 전동 책상 → 매출원가까지 다시 계산
    await agent
      .post('/api/trade-docs')
      .send({
        kind: 'receipt',
        docDate: '2026-11-01',
        partnerId: supplier,
        lines: [{ itemId: item.K, qty: 4.8, unitPrice: 13_000 }],
      })
      .expect(201);
    // 강관 35.2 × 8,600 + 볼트 8,000 = 310,720 → 프레임 31,072
    expect(await lines(sIssue.doc.id)).toEqual(['153 0/310720', '169 310720/0']);
    expect(await lines(sR1.doc.id)).toContain('150 186432/0');
    // 프레임 6 × 31,072 + 상판 210,000 + 볼트 7,560
    expect(await lines(fR2.doc.id)).toContain('150 403992/0');
    expect(await lines(sale.id)).toEqual(['150 0/201996', '455 201996/0']);
    await checkInvariants(ctx, ['2026-11'], '(a) 소급 매입 뒤');

    // ── 월말 원가 계산(생산 수량 기준): 임금 300,000 + 전력비 60,000 → 30개에 12,000씩
    await expense(ctx, '2026-11-25', '504', 300_000);
    await expense(ctx, '2026-11-30', '516', 60_000);
    const costed = (
      await agent
        .post('/api/production/costings')
        .send({ month: '2026-11', basis: 'qty' })
        .expect(201)
    ).body as {
      receipts: { docId: string; allocated: number; total: number }[];
      costing: { processingTotal: number; entry: { id: string } };
    };
    const allocated = Object.fromEntries(costed.receipts.map((r) => [r.docId, r.allocated]));
    expect([sR1, sR2, tR, fR1, fR2].map((r) => allocated[r.doc.id])).toEqual([
      72_000, 48_000, 120_000, 48_000, 72_000,
    ]);
    const entry = (await agent.get(`/api/journals/${costed.costing.entry.id}`).expect(200))
      .body as Journal;
    expect(entry.lines.map((l) => `${l.accountCode} ${l.debit}/${l.credit}`).sort()).toEqual([
      '169 360000/0',
      '504 0/300000',
      '516 0/60000',
    ]);
    // 프레임 43,072 · 상판 47,000 → 전동 책상 1,033,320 ÷ 10 = 103,332
    expect(await lines(fR1.doc.id)).toContain('150 413328/0');
    expect(await lines(fR2.doc.id)).toContain('150 619992/0');
    expect(await lines(sale.id)).toEqual(['150 0/309996', '455 309996/0']);
    const products = (await agent.get('/api/production/costings/2026-11/products').expect(200))
      .body as {
      item: { name: string };
      qty: number;
      outsourcing: number;
      allocated: number;
      total: number;
      unitCost: number;
    }[];
    expect(
      Object.fromEntries(
        products.map((p) => [
          p.item.name,
          [p.qty, p.outsourcing, p.allocated, p.total, p.unitCost],
        ]),
      ),
    ).toEqual({
      '전동 책상': [10, 0, 120_000, 1_033_320, 103_332],
      '책상 프레임': [10, 0, 120_000, 430_720, 43_072],
      '책상 상판': [10, 50_000, 120_000, 470_000, 47_000],
    });

    // 제조원가명세서: 당기총제조비용 = 완제품 원가, 반제품 투입은 프레임·상판
    expect(await statementOf(ctx, '2026-11', '2026-11')).toMatchObject({
      // 강관 302,720 + 볼트 8,000 + 합판 300,000 + 볼트 12,600
      material: { consumed: 623_320, total: 623_320 },
      labor: { accounts: [{ code: '504', amount: 300_000 }], total: 300_000 },
      overhead: {
        accounts: [{ code: '516', amount: 60_000 }],
        outsourcing: 50_000,
        total: 110_000,
      },
      totalManufacturing: 1_033_320,
      openingWip: 0,
      semiConsumed: 900_720,
      closingWip: 0,
      otherTransfer: 0,
      completed: 1_934_040,
      unallocated: 0,
    });
    await checkInvariants(ctx, ['2026-11'], '(a) 원가 계산 뒤');

    // 원가 계산한 달의 생산입고는 원가 계산을 취소해야 지울 수 있다
    await agent.post(`/api/production/work-orders/${woF.id}/reopen`).expect(200);
    const blocked = await agent
      .post(`/api/trade-docs/${fR2.doc.id}/cancel`)
      .send({ reason: '수량 정정' })
      .expect(409);
    expect(blocked.body.code).toBe('MONTH_COSTED');
    expect(blocked.body.message).toBe(
      '2026-11 원가 계산에 들어간 생산입고입니다. 원가 계산을 먼저 취소해 주세요.',
    );
    await agent.post(`/api/production/work-orders/${woF.id}/complete`).expect(200);
    expect(await lines(fR2.doc.id)).toContain('150 619992/0');

    // ── 12월: 프레임 지시 5개에 강관 남은 4.8m 만 출고(재공품), 노무비는 아직 배부 전
    const woS2 = await createWo({ itemId: item.S, qty: 5, startDate: '2026-12-01' });
    const partial = await issue(woS2, {
      docDate: '2026-12-01',
      lines: [{ itemId: item.K, qty: 4.8 }],
    });
    expect(partial.workOrder.wip).toBe(41_280);
    await expense(ctx, '2026-12-10', '503', 50_000);
    expect(
      (await agent.post('/api/production/costings').send({ month: '2026-12' }).expect(400)).body
        .code,
    ).toBe('COSTING_NO_RECEIPTS');
    expect(await statementOf(ctx, '2026-12', '2026-12')).toMatchObject({
      material: { consumed: 41_280 },
      totalManufacturing: 41_280,
      openingWip: 0,
      closingWip: 41_280,
      completed: 0,
      otherTransfer: 0,
      unallocated: 50_000,
    });
    const { ledger, workOrders } = await checkInvariants(ctx, ['2026-11', '2026-12'], '(a) 12월');
    expect(ledger('169')).toBe(41_280);
    expect(workOrders.filter((w) => w.status === 'open').map((w) => w.wip)).toEqual([41_280]);
  });

  describe('(b) 무작위 시나리오(시드 고정): 어떤 순서·소급·취소에도 불변식이 유지된다', () => {
    /** 재고 부족처럼 정상적으로 거절되는 경우 */
    const EXPECTED_REJECTIONS = new Set([
      'INSUFFICIENT_STOCK',
      'HAS_CHILDREN',
      'ALREADY_CANCELLED',
      'WORK_ORDER_CLOSED',
      'WORK_ORDER_COMPLETED',
      'WORK_ORDER_HAS_DOCS',
      'NO_RECEIPT',
      'NOT_COMPLETED',
      'NOTHING_TO_ISSUE',
      'ISSUE_AFTER_LAST_RECEIPT',
      'PROCESS_QTY_EXCEEDED',
      'MONTH_COSTED',
      'COSTING_NO_RECEIPTS',
    ]);
    const MONTHS = ['2026-10', '2026-11'];

    for (const seed of [17, 2026, 31337]) {
      it(`시드 ${seed}`, async () => {
        const ctx = await setup(`seed${seed}@p4.local`, `무작위${seed}`);
        const { agent } = ctx;
        const rand = mulberry32(seed);
        const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
        const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
        const day = () => `${pick(MONTHS)}-${String(int(1, 28)).padStart(2, '0')}`;

        const partner = async (name: string, kind: string) =>
          (await agent.post('/api/partners').send({ name, kind }).expect(201)).body.id as string;
        const supplier = await partner('매입처', 'supplier');
        const outsourcer = await partner('외주처', 'supplier');
        const customer = await partner('매출처', 'customer');
        const item: Record<string, string> = {};
        for (const [key, body] of Object.entries({
          F: { name: '완제품', kind: 'product', salesPrice: 90_000 },
          S: { name: '반제품', kind: 'product', salesPrice: 30_000 },
          R1: { name: '원재료1', kind: 'material' },
          R2: { name: '원재료2', kind: 'material' },
        })) {
          item[key] = (await agent.post('/api/items').send(body).expect(201)).body.id;
        }
        // 완제품 ← 반제품 2·원재료2 1.5, 반제품 ← 원재료1 3(로스 10%)·원재료2 1
        await agent
          .put(`/api/production/boms/${item.F}`)
          .send({
            lines: [
              { componentItemId: item.S, qty: 2 },
              { componentItemId: item.R2, qty: 1.5 },
            ],
          })
          .expect(200);
        await agent
          .put(`/api/production/boms/${item.S}`)
          .send({
            lines: [
              { componentItemId: item.R1, qty: 3, lossRate: 10 },
              { componentItemId: item.R2, qty: 1 },
            ],
          })
          .expect(200);
        const processId = (
          await agent.post('/api/production/processes').send({ name: '가공' }).expect(201)
        ).body.id;
        await agent
          .put(`/api/production/routings/${item.S}`)
          .send({ steps: [{ processId }] })
          .expect(200);
        // 첫날 기본 재고(그래야 출고·생산이 대부분 받아들여진다)
        await agent
          .post('/api/trade-docs')
          .send({
            kind: 'receipt',
            docDate: '2026-10-01',
            partnerId: supplier,
            lines: [
              { itemId: item.R1, qty: 200, unitPrice: int(10, 90) * 100 },
              { itemId: item.R2, qty: 200, unitPrice: int(10, 90) * 100 },
              { itemId: item.S, qty: 20, unitPrice: int(100, 300) * 100 },
            ],
          })
          .expect(201);

        interface Wo {
          id: string;
          woNo: string;
          itemId: string;
          qty: number;
          outsourced: boolean;
          status: string;
          stepId: string | null;
        }
        const wos: Wo[] = [];
        const docs: {
          id: string;
          docNo: string;
          kind: string;
          status: string;
          workOrderId?: string;
        }[] = [];
        const costed = new Set<string>();
        const log: string[] = [];
        let accepted = 0;
        let rejected = 0;
        const handle = async (op: string, res: { status: number; body?: { code?: string } }) => {
          log.push(`${op} → ${res.status} ${res.body?.code ?? ''}`);
          if (res.status >= 200 && res.status < 300) {
            accepted++;
            return true;
          }
          if (
            (res.status === 400 || res.status === 409) &&
            EXPECTED_REJECTIONS.has(res.body?.code ?? '')
          ) {
            rejected++;
            return false;
          }
          throw new Error(
            `시드 ${seed} 예상 못한 응답: ${JSON.stringify(res.body)}\n${log.join('\n')}`,
          );
        };
        const refresh = (w: Wo, body: { status: string }) => {
          w.status = body.status;
        };

        let made = 0;
        for (let i = 0; i < 70; i++) {
          if (i === 40) {
            // 중간에 두 달 모두 원가 계산 → 그 뒤의 정정·소급 입력이 계산 결과와 어긋나지 않아야 한다
            for (const month of MONTHS) {
              const res = await agent.post('/api/production/costings').send({ month });
              if (await handle(`month-end costing ${month}`, res)) costed.add(month);
            }
          }
          const op = pick([
            'wo',
            'wo',
            'issue',
            'issue',
            'receipt',
            'receipt',
            'receipt',
            'receipt',
            'complete',
            'reopen',
            'cancelWo',
            'log',
            'purchase',
            'purchase',
            'sale',
            'sale',
            'cancelDoc',
            'cancelDoc',
            'expense',
            'costing',
            'uncost',
          ]);
          const date = day();
          const open = wos.filter((w) => w.status === 'open');
          switch (op) {
            case 'wo': {
              const isSemi = rand() < 0.6;
              const outsourced = isSemi && rand() < 0.4;
              const qty = int(1, 6);
              const res = await agent.post('/api/production/work-orders').send({
                itemId: isSemi ? item.S : item.F,
                qty,
                startDate: date,
                partnerId: outsourced ? outsourcer : undefined,
              });
              if (
                await handle(`wo ${isSemi ? 'S' : 'F'}×${qty}${outsourced ? '(외주)' : ''}`, res)
              ) {
                const body = res.body as WorkOrder;
                wos.push({
                  id: body.id,
                  woNo: body.woNo,
                  itemId: isSemi ? item.S! : item.F!,
                  qty,
                  outsourced,
                  status: body.status,
                  stepId: body.steps[0]?.id ?? null,
                });
              }
              break;
            }
            case 'issue': {
              if (!open.length) break;
              const w = pick(open);
              const partial = rand() < 0.5;
              const res = await agent.post(`/api/production/work-orders/${w.id}/issues`).send({
                docDate: date,
                lines: partial
                  ? [{ itemId: w.itemId === item.S ? item.R1 : item.S, qty: int(1, 4) }]
                  : undefined,
              });
              if (await handle(`issue ${w.woNo} ${date}${partial ? ' 일부' : ''}`, res)) {
                docs.push({
                  ...res.body.doc,
                  kind: 'production_issue',
                  status: 'posted',
                  workOrderId: w.id,
                });
                refresh(w, res.body.workOrder);
              }
              break;
            }
            case 'receipt': {
              if (!open.length) break;
              const w = pick(open);
              const complete = rand() < 0.35;
              const res = await agent.post(`/api/production/work-orders/${w.id}/receipts`).send({
                docDate: date,
                qty: int(1, w.qty),
                complete,
                unitPrice: w.outsourced ? int(10, 50) * 100 : undefined,
              });
              if (await handle(`receipt ${w.woNo} ${date}${complete ? ' 완료' : ''}`, res)) {
                made++;
                docs.push({
                  ...res.body.doc,
                  kind: 'production_receipt',
                  status: 'posted',
                  workOrderId: w.id,
                });
                refresh(w, res.body.workOrder);
              }
              break;
            }
            case 'complete':
            case 'reopen':
            case 'cancelWo': {
              // 완료는 진행 중인 지시, 재개는 완료한 지시에서 고른다(아니면 거절만 쌓인다)
              const pool =
                op === 'complete'
                  ? open
                  : op === 'reopen'
                    ? wos.filter((w) => w.status === 'completed')
                    : wos;
              if (!pool.length) break;
              const w = pick(pool);
              const path = op === 'cancelWo' ? 'cancel' : op;
              const res = await agent.post(`/api/production/work-orders/${w.id}/${path}`).send({});
              if (await handle(`${op} ${w.woNo}`, res)) refresh(w, res.body);
              break;
            }
            case 'log': {
              const withStep = open.filter((w) => w.stepId);
              if (!withStep.length) break;
              const w = pick(withStep);
              const res = await agent
                .post(`/api/production/work-orders/${w.id}/steps/${w.stepId}/logs`)
                .send({ logDate: date, goodQty: int(1, w.qty), defectQty: int(0, 1) });
              await handle(`log ${w.woNo}`, res);
              break;
            }
            case 'purchase': {
              // 소급 매입(원재료 단가가 바뀌면 반제품 → 완제품 → 매출원가까지 다시 계산)
              const res = await agent.post('/api/trade-docs').send({
                kind: pick(['receipt', 'purchase']),
                docDate: date,
                partnerId: supplier,
                lines: [
                  {
                    itemId: pick([item.R1, item.R2]),
                    qty: int(5, 30),
                    unitPrice: int(10, 90) * 100,
                  },
                ],
              });
              if (await handle(`purchase ${date}`, res)) {
                docs.push({ ...res.body, status: 'posted' });
              }
              break;
            }
            case 'sale': {
              const res = await agent.post('/api/trade-docs').send({
                kind: 'sale',
                docDate: date,
                partnerId: customer,
                lines: [{ itemId: pick([item.F, item.F, item.S]), qty: int(1, 3) }],
              });
              if (await handle(`sale ${date}`, res)) docs.push({ ...res.body, status: 'posted' });
              break;
            }
            case 'cancelDoc': {
              // 절반은 진행 중인 지시의 생산 문서(완료한 지시의 문서는 거절만 쌓인다)
              const openIds = new Set(open.map((w) => w.id));
              const production = docs.filter(
                (d) => d.status === 'posted' && d.workOrderId && openIds.has(d.workOrderId),
              );
              const live =
                production.length && rand() < 0.5
                  ? production
                  : docs.filter((d) => d.status === 'posted');
              if (!live.length) break;
              const target = pick(live);
              const res = await agent
                .post(`/api/trade-docs/${target.id}/cancel`)
                .send({ reason: '무작위 취소' });
              if (await handle(`cancel ${target.docNo}`, res)) {
                target.status = 'cancelled';
                // 취소는 원가가 거꾸로 흐르는 지점이라 바로 확인한다(뒤의 재계산이 어긋남을 덮지 않게)
                await checkInvariants(ctx, MONTHS, `시드 ${seed}\n${log.join('\n')}`);
              }
              break;
            }
            case 'expense': {
              const code = pick(['503', '504', '516', '521']);
              const amount = int(1, 50) * 1000;
              const res = await agent.post('/api/journals').send({
                entry: {
                  entryDate: date,
                  description: `${code} 제조경비`,
                  lines: [
                    { accountId: ctx.acc[code], debit: amount, credit: 0 },
                    { accountId: ctx.acc['101'], debit: 0, credit: amount },
                  ],
                },
                status: 'posted',
              });
              await handle(`expense ${code} ${date}`, res);
              break;
            }
            case 'costing': {
              const month = pick(MONTHS);
              const res = await agent
                .post('/api/production/costings')
                .send({ month, basis: pick(['material', 'qty']) });
              if (await handle(`costing ${month}`, res)) costed.add(month);
              break;
            }
            case 'uncost': {
              if (!costed.size) break;
              const month = pick([...costed]);
              const res = await agent.delete(`/api/production/costings/${month}`);
              if (await handle(`uncost ${month}`, res)) costed.delete(month);
              break;
            }
          }
        }
        expect(accepted, log.join('\n')).toBeGreaterThan(25);
        expect(made, log.join('\n')).toBeGreaterThanOrEqual(5);
        expect(rejected, log.join('\n')).toBeGreaterThan(0);
        await checkInvariants(ctx, MONTHS, `시드 ${seed}\n${log.join('\n')}`);
      });
    }
  });
});
