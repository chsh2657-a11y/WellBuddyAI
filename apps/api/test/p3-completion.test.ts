import type { NestExpressApplication } from '@nestjs/platform-express';
import { type Costing, costMoves } from '@wellbuddy/accounting-core';
import { createDb } from '@wellbuddy/db';
import { TEST_DATABASE_URL_OWNER, truncateAll } from '@wellbuddy/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, ownerWithCompany } from './helpers.js';

interface Doc {
  id: string;
  kind: string;
  docNo: string;
  status: string;
  supplyTotal: number;
  vatTotal: number;
  total: number;
  entry: { id: string; status: string } | null;
  costEntry: { id: string; status: string } | null;
  lines: { id: string; itemId: string; qty: number; remainingQty: number; lotNo: string | null }[];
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

/**
 * P3-17 단계 완료 기준: 입고 → 출고 → 판매 → 매출원가 전표가 자동으로 생기고, 어떤 순서·소급 입력·취소를
 * 섞어도 재고금액 = 재고자산(146·150·153) 계정 잔액이 유지되는지 확인한다.
 *  (a) P3 문서를 모두 섞은 정해진 시나리오  (b) 시드를 고정한 무작위 시나리오 3개
 */
describe('P3 단계 완료 기준(재고금액 = 재고자산 잔액, 매출원가 자동전표)', () => {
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

  /** 불변식 1·2·4·5 */
  const checkInvariants = async (ctx: Ctx, date: string, label: string) => {
    const { agent, companyId } = ctx;
    // 1. 재고금액 = 재고자산 계정 잔액(계정별), = 현재고 합계, = 수불현황 기말
    const reconcile = (await agent.get('/api/inventory/reconcile').query({ date }).expect(200))
      .body as {
      balanced: boolean;
      rows: { code: string; stockValue: number; ledgerBalance: number; difference: number }[];
    };
    expect(
      reconcile.rows.filter((r) => r.difference !== 0),
      `${label}: 재고–장부 차이`,
    ).toEqual([]);
    expect(reconcile.balanced).toBe(true);
    const stock = (await agent.get('/api/inventory/stock').query({ date }).expect(200)).body as {
      value: number;
    }[];
    const stockValue = stock.reduce((s, r) => s + r.value, 0);
    expect(reconcile.rows.reduce((s, r) => s + r.stockValue, 0)).toBe(stockValue);
    const summary = (
      await agent
        .get('/api/inventory/summary')
        .query({ from: `${date.slice(0, 4)}-01-01`, to: date })
        .expect(200)
    ).body as { totals: { closing: number } };
    expect(summary.totals.closing).toBe(stockValue);

    // 4. 합계잔액시산표 대차 일치
    const tb = (await agent.get('/api/reports/trial-balance').query({ date }).expect(200)).body as {
      balanced: boolean;
      rows: { code: string; debit: number; credit: number }[];
    };
    expect(tb.balanced, `${label}: 시산표`).toBe(true);

    // 2. 매출원가 계정(451·455) 잔액 = 출고·직접 판매·판매반품·재고조정 이동 금액 합(부호 반대)
    const [moved] = (
      await ownerDb.execute<{ amount: string }>(sql`
        select coalesce(sum(m.amount), 0) as amount
        from stock_moves m join trade_docs d on d.id = m.doc_id
        where m.company_id = ${companyId} and d.status = 'posted'
          and d.kind in ('shipment', 'sale', 'sales_return', 'adjustment')`)
    ).rows as [{ amount: string }];
    const cogs = tb.rows
      .filter((r) => r.code === '451' || r.code === '455')
      .reduce((s, r) => s + r.debit - r.credit, 0);
    expect(cogs, `${label}: 매출원가`).toBe(-Number(moved.amount));

    // 2. 원가가 움직인 문서마다 전기된 원가 전표, 출고에서 넘어온 판매는 원가 전표 없음
    const docs = (
      await ownerDb.execute<{
        doc_no: string;
        kind: string;
        source_kind: string | null;
        moved: string;
        cost_status: string | null;
      }>(sql`
        select d.doc_no, d.kind, s.kind as source_kind,
          coalesce((select sum(m.amount) from stock_moves m where m.doc_id = d.id), 0) as moved,
          e.status as cost_status
        from trade_docs d
        left join trade_docs s on s.id = d.source_doc_id
        left join journal_entries e on e.id = d.cost_entry_id
        where d.company_id = ${companyId} and d.status = 'posted'
          and d.kind in ('shipment', 'sale', 'sales_return', 'adjustment')`)
    ).rows;
    for (const d of docs) {
      if (d.kind === 'sale' && d.source_kind === 'shipment') {
        expect(d.cost_status, `${label}: ${d.doc_no}`).toBeNull();
      } else if (Number(d.moved) !== 0) {
        expect(d.cost_status, `${label}: ${d.doc_no} 원가 전표`).toBe('posted');
      }
    }

    // 5. 저장된 이동 금액 = 엔진으로 처음부터 다시 계산한 금액(재원가가 멱등)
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
      }>(sql`
        select id, item_id, warehouse_id, to_char(move_date, 'YYYY-MM-DD') as move_date, seq,
          qty, amount, costing, lot_no
        from stock_moves where company_id = ${companyId}`)
    ).rows;
    const recomputed = costMoves(
      moves.map((m) => ({
        id: m.id,
        itemId: m.item_id,
        warehouseId: m.warehouse_id,
        date: m.move_date,
        seq: Number(m.seq),
        qty: Number(m.qty),
        costing: m.costing,
        amount: Number(m.amount),
        lotNo: m.lot_no,
      })),
    ).amounts;
    const drift = moves.filter((m) => recomputed.get(m.id) !== Number(m.amount));
    expect(drift, `${label}: 재원가 차이`).toEqual([]);
    return { stockValue, cogs };
  };

  it('(a) P3 문서를 모두 섞은 석 달: 재고금액 = 재고자산 잔액, 매출원가·매출·매입 전표가 문서와 맞는다', async () => {
    const ctx = await setup('fixed@p3.local', '완료상사');
    const { agent, acc } = ctx;
    const create = async (body: object) => {
      const res = await agent.post('/api/trade-docs').send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body as Doc;
    };
    const main = (await agent.get('/api/warehouses').expect(200)).body[0].id as string;
    const center = (await agent.post('/api/warehouses').send({ name: '물류센터' }).expect(201)).body
      .id as string;
    const customer = (
      await agent.post('/api/partners').send({ name: '한빛상사', kind: 'customer' }).expect(201)
    ).body.id as string;
    const supplier = (
      await agent.post('/api/partners').send({ name: '대한물산', kind: 'supplier' }).expect(201)
    ).body.id as string;
    const item: Record<string, string> = {};
    for (const [key, body] of Object.entries({
      G: { name: '토너', purchasePrice: 40_000, salesPrice: 55_000 },
      P: { name: '제품A', kind: 'product', purchasePrice: 60_000, salesPrice: 100_000 },
      M: { name: '원재료', kind: 'material', unit: 'KG', purchasePrice: 5_000 },
      L: { name: '백신', trackLot: true, purchasePrice: 10_000, salesPrice: 15_000 },
      S: { name: '설치비', kind: 'service', salesPrice: 50_000 },
      Z: { name: '소모품', purchasePrice: 1_000, salesPrice: 3_000 },
    })) {
      item[key] = (await agent.post('/api/items').send(body).expect(201)).body.id;
    }

    // 기초재고와 장부 기초 재고자산
    await create({
      kind: 'opening',
      docDate: '2026-07-01',
      warehouseId: main,
      lines: [
        { itemId: item.G, qty: 10 },
        { itemId: item.P, qty: 5 },
        { itemId: item.M, qty: 100 },
        { itemId: item.Z, qty: 10 },
      ],
    });
    await agent
      .post('/api/journals')
      .send({
        entry: {
          entryDate: '2026-07-01',
          description: '기초 재고자산',
          lines: [
            { accountId: acc['146'], debit: 410_000, credit: 0 },
            { accountId: acc['150'], debit: 300_000, credit: 0 },
            { accountId: acc['153'], debit: 500_000, credit: 0 },
            { accountId: acc['331'], debit: 0, credit: 1_210_000 },
          ],
        },
        status: 'posted',
      })
      .expect(201);

    // 구매: 발주 → 일부 입고 → 단가를 고친 구매, 직접 구매, 구매반품
    const po = await create({
      kind: 'purchase_order',
      docDate: '2026-07-02',
      partnerId: supplier,
      lines: [{ itemId: item.G, qty: 20, unitPrice: 41_000 }],
    });
    const receipt = await create({
      kind: 'receipt',
      docDate: '2026-07-03',
      partnerId: supplier,
      sourceDocId: po.id,
      lines: [{ itemId: item.G, qty: 12, sourceLineId: po.lines[0]!.id }],
    });
    await create({
      kind: 'purchase',
      docDate: '2026-07-05',
      partnerId: supplier,
      sourceDocId: receipt.id,
      lines: [{ itemId: item.G, qty: 12, unitPrice: 42_000, sourceLineId: receipt.lines[0]!.id }],
    });
    const purchase = await create({
      kind: 'purchase',
      docDate: '2026-07-06',
      partnerId: supplier,
      lines: [
        { itemId: item.M, qty: 50, unitPrice: 5_200 },
        { itemId: item.P, qty: 3, unitPrice: 61_000 },
      ],
    });
    await create({
      kind: 'purchase_return',
      docDate: '2026-07-07',
      partnerId: supplier,
      sourceDocId: purchase.id,
      lines: [{ itemId: item.M, qty: 10, sourceLineId: purchase.lines[0]!.id }],
    });

    // 판매: 견적 → 주문 → 출고 → 판매(전환), 직접 판매(서비스 포함), 판매반품
    const quote = await create({
      kind: 'quote',
      docDate: '2026-07-08',
      partnerId: customer,
      lines: [{ itemId: item.G, qty: 8 }],
    });
    const order = await create({
      kind: 'sales_order',
      docDate: '2026-07-09',
      partnerId: customer,
      sourceDocId: quote.id,
      lines: [{ itemId: item.G, qty: 8, sourceLineId: quote.lines[0]!.id }],
    });
    const shipment = await create({
      kind: 'shipment',
      docDate: '2026-07-10',
      partnerId: customer,
      sourceDocId: order.id,
      lines: [{ itemId: item.G, qty: 6, sourceLineId: order.lines[0]!.id }],
    });
    expect(shipment.costEntry?.status).toBe('posted');
    const converted = await create({
      kind: 'sale',
      docDate: '2026-07-11',
      partnerId: customer,
      sourceDocId: shipment.id,
      lines: [{ itemId: item.G, qty: 6, unitPrice: 56_000, sourceLineId: shipment.lines[0]!.id }],
    });
    expect(converted.costEntry).toBeNull();
    expect(converted.entry?.status).toBe('posted');
    const direct = await create({
      kind: 'sale',
      docDate: '2026-07-12',
      partnerId: customer,
      lines: [
        { itemId: item.P, qty: 2 },
        { itemId: item.S, qty: 1 },
      ],
    });
    expect(direct.costEntry?.status).toBe('posted');
    const returned = await create({
      kind: 'sales_return',
      docDate: '2026-07-13',
      partnerId: customer,
      sourceDocId: direct.id,
      lines: [{ itemId: item.P, qty: 1, sourceLineId: direct.lines[0]!.id }],
    });
    expect(returned.costEntry?.status).toBe('posted');

    // 창고 이동, LOT 품목, 재고 실사(감모·과잉)
    await create({
      kind: 'transfer',
      docDate: '2026-07-14',
      warehouseId: main,
      toWarehouseId: center,
      lines: [
        { itemId: item.G, qty: 5 },
        { itemId: item.M, qty: 20 },
      ],
    });
    await create({
      kind: 'receipt',
      docDate: '2026-07-15',
      partnerId: supplier,
      lines: [
        { itemId: item.L, qty: 10, unitPrice: 10_000, lotNo: 'A' },
        { itemId: item.L, qty: 5, unitPrice: 11_000, lotNo: 'B' },
      ],
    });
    await create({
      kind: 'sale',
      docDate: '2026-07-16',
      partnerId: customer,
      lines: [{ itemId: item.L, qty: 8, lotNo: 'A' }],
    });
    const count = await agent
      .post('/api/inventory/counts')
      .send({
        docDate: '2026-07-20',
        warehouseId: center,
        counts: [
          { itemId: item.G, countedQty: 4 },
          { itemId: item.M, countedQty: 22 },
        ],
      })
      .expect(201);
    expect((count.body as Doc).costEntry?.status).toBe('posted');

    // 지난 날짜로 싼 입고(소급): 이후 출고·판매·실사의 원가가 다시 계산된다
    const before = (await agent.get(`/api/journals/${shipment.costEntry!.id}`).expect(200)).body;
    await create({
      kind: 'receipt',
      docDate: '2026-07-04',
      partnerId: supplier,
      lines: [{ itemId: item.G, qty: 10, unitPrice: 30_000 }],
    });
    const after = (await agent.get(`/api/trade-docs/${shipment.id}`).expect(200)).body as Doc;
    expect(after.costEntry!.id).not.toBe(before.id);

    // 취소(재고가 허락하는 것)
    const extraSale = await create({
      kind: 'sale',
      docDate: '2026-07-21',
      partnerId: customer,
      lines: [{ itemId: item.G, qty: 1 }],
    });
    await agent.post(`/api/trade-docs/${extraSale.id}/cancel`).send({ reason: '중복' }).expect(200);
    const extraReceipt = await create({
      kind: 'receipt',
      docDate: '2026-07-22',
      partnerId: supplier,
      lines: [{ itemId: item.M, qty: 5, unitPrice: 5_000 }],
    });
    await agent
      .post(`/api/trade-docs/${extraReceipt.id}/cancel`)
      .send({ reason: '오입력' })
      .expect(200);

    // 같은 날 입고는 먼저 넣은 판매보다 먼저 원가에 반영된다(그날 평균 단가로 매출원가)
    const zSale = await create({
      kind: 'sale',
      docDate: '2026-07-25',
      partnerId: customer,
      lines: [{ itemId: item.Z, qty: 5 }],
    });
    const zCost = async () =>
      (
        (
          await agent
            .get(
              `/api/journals/${((await agent.get(`/api/trade-docs/${zSale.id}`).expect(200)).body as Doc).costEntry!.id}`,
            )
            .expect(200)
        ).body as { lines: { accountCode: string; debit: number }[] }
      ).lines.find((l) => l.accountCode === '451')!.debit;
    expect(await zCost()).toBe(5_000); // 10개 @1,000
    await create({
      kind: 'receipt',
      docDate: '2026-07-25',
      partnerId: supplier,
      lines: [{ itemId: item.Z, qty: 10, unitPrice: 4_000 }],
    });
    expect(await zCost()).toBe(12_500); // (10,000 + 40,000) ÷ 20 × 5

    const { stockValue } = await checkInvariants(ctx, '2026-09-30', '정해진 시나리오');
    expect(stockValue).toBeGreaterThan(0);

    // 3. 외상매출금(거래처) = 판매 − 판매반품 합계, 외상매입금 = 구매 − 구매반품 + 구매로 안 넘어간 입고
    const balance = async (code: string, partnerId: string) =>
      (
        (
          await agent
            .get('/api/reports/account-ledger')
            .query({ accountId: acc[code], partnerId, from: '2026-01-01', to: '2026-09-30' })
            .expect(200)
        ).body as { closing: number }
      ).closing;
    const [docTotals] = (
      await ownerDb.execute<{ ar: string; ap: string }>(sql`
        select
          coalesce(sum(case when kind = 'sale' then total when kind = 'sales_return' then -total end), 0) as ar,
          coalesce(sum(case when kind = 'purchase' then total when kind = 'purchase_return' then -total
            when kind = 'receipt' and not exists (select 1 from trade_docs c where c.source_doc_id = trade_docs.id
              and c.kind = 'purchase' and c.status <> 'cancelled') then supply_total end), 0) as ap
        from trade_docs where company_id = ${ctx.companyId} and status = 'posted'`)
    ).rows as [{ ar: string; ap: string }];
    expect(await balance('108', customer)).toBe(Number(docTotals.ar));
    // 계정별원장 잔액은 계정의 정상 잔액 방향(부채는 대변)으로 나온다
    expect(await balance('251', supplier)).toBe(Number(docTotals.ap));
  });

  describe('(b) 무작위 시나리오(시드 고정): 어떤 순서·소급·취소에도 불변식이 유지된다', () => {
    /** 재고 부족처럼 정상적으로 거절되는 경우 */
    const EXPECTED_REJECTIONS = new Set([
      'INSUFFICIENT_STOCK',
      'NO_DIFFERENCE',
      'HAS_CHILDREN',
      'QTY_EXCEEDS_REMAINING',
      'SOURCE_DATE_INVALID',
      'ALREADY_CONVERTED',
      'ALREADY_CANCELLED',
      'SOURCE_CANCELLED',
    ]);

    for (const seed of [17, 2026, 31337]) {
      it(`시드 ${seed}`, async () => {
        const ctx = await setup(`seed${seed}@p3.local`, `무작위${seed}`);
        const { agent } = ctx;
        const rand = mulberry32(seed);
        const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
        const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
        const day = () => `2026-08-${String(int(1, 28)).padStart(2, '0')}`;

        const wh = [
          (await agent.get('/api/warehouses').expect(200)).body[0].id as string,
          (await agent.post('/api/warehouses').send({ name: '2창고' }).expect(201)).body
            .id as string,
        ];
        const customer = (
          await agent.post('/api/partners').send({ name: '매출처', kind: 'customer' }).expect(201)
        ).body.id as string;
        const supplier = (
          await agent.post('/api/partners').send({ name: '매입처', kind: 'supplier' }).expect(201)
        ).body.id as string;
        const items = [
          { id: '', lot: false, body: { name: '상품1', salesPrice: 9_000 } },
          { id: '', lot: false, body: { name: '제품1', kind: 'product', salesPrice: 20_000 } },
          { id: '', lot: true, body: { name: 'LOT품', trackLot: true, salesPrice: 5_000 } },
        ];
        for (const it of items) {
          it.id = (await agent.post('/api/items').send(it.body).expect(201)).body.id;
        }
        const lotOf = (it: (typeof items)[number]) => (it.lot ? pick(['X', 'Y']) : undefined);
        // 첫날 창고마다 기본 재고(그래야 출고·판매가 대부분 받아들여진다)
        for (const w of wh) {
          await agent
            .post('/api/trade-docs')
            .send({
              kind: 'receipt',
              docDate: '2026-08-01',
              partnerId: supplier,
              warehouseId: w,
              lines: items.flatMap((x) =>
                (x.lot ? ['X', 'Y'] : [undefined]).map((lotNo) => ({
                  itemId: x.id,
                  qty: 20,
                  unitPrice: int(10, 500) * 100,
                  lotNo,
                })),
              ),
            })
            .expect(201);
        }

        const log: string[] = [];
        const docs: { doc: Doc; date: string }[] = [];
        let accepted = 0;
        let rejected = 0;
        const send = async (op: string, path: string, body: object, date: string) => {
          const res = await agent.post(path).send(body);
          log.push(`${op} ${date} → ${res.status} ${res.body?.code ?? ''}`);
          if (res.status === 201 || res.status === 200) {
            accepted++;
            if (res.body?.id && res.body.status === 'posted') docs.push({ doc: res.body, date });
            return;
          }
          if (
            (res.status === 400 || res.status === 409) &&
            EXPECTED_REJECTIONS.has(res.body?.code)
          ) {
            rejected++;
            return;
          }
          throw new Error(
            `시드 ${seed} 예상 못한 응답: ${JSON.stringify(res.body)}\n${log.join('\n')}`,
          );
        };

        for (let i = 0; i < 40; i++) {
          const op = pick([
            'receipt',
            'receipt',
            'purchase',
            'shipment',
            'sale',
            'sale',
            'return',
            'convert',
            'transfer',
            'count',
            'cancel',
          ]);
          const date = day();
          const it = pick(items);
          const lotNo = lotOf(it);
          switch (op) {
            case 'receipt':
            case 'purchase':
              await send(
                op,
                '/api/trade-docs',
                {
                  kind: op,
                  docDate: date,
                  partnerId: supplier,
                  warehouseId: pick(wh),
                  lines: [{ itemId: it.id, qty: int(1, 10), unitPrice: int(10, 500) * 100, lotNo }],
                },
                date,
              );
              break;
            case 'shipment':
            case 'sale':
              await send(
                op,
                '/api/trade-docs',
                {
                  kind: op,
                  docDate: date,
                  partnerId: customer,
                  warehouseId: pick(wh),
                  lines: [{ itemId: it.id, qty: int(1, 6), lotNo }],
                },
                date,
              );
              break;
            case 'return': {
              const sales = docs.filter((d) => d.doc.kind === 'sale' && d.doc.status === 'posted');
              if (!sales.length) break;
              const src = pick(sales);
              const line = src.doc.lines[0]!;
              await send(
                op,
                '/api/trade-docs',
                {
                  kind: 'sales_return',
                  docDate: src.date,
                  partnerId: customer,
                  sourceDocId: src.doc.id,
                  lines: [{ itemId: line.itemId, qty: 1, sourceLineId: line.id }],
                },
                src.date,
              );
              break;
            }
            case 'convert': {
              const shipments = docs.filter((d) => d.doc.kind === 'shipment');
              if (!shipments.length) break;
              const src = pick(shipments);
              await send(
                op,
                '/api/trade-docs',
                {
                  kind: 'sale',
                  docDate: src.date,
                  partnerId: customer,
                  sourceDocId: src.doc.id,
                  lines: src.doc.lines.map((l) => ({
                    itemId: l.itemId,
                    qty: l.qty,
                    sourceLineId: l.id,
                  })),
                },
                src.date,
              );
              break;
            }
            case 'transfer': {
              const from = pick(wh);
              await send(
                op,
                '/api/trade-docs',
                {
                  kind: 'transfer',
                  docDate: date,
                  warehouseId: from,
                  toWarehouseId: wh.find((w) => w !== from),
                  lines: [{ itemId: it.id, qty: int(1, 4), lotNo }],
                },
                date,
              );
              break;
            }
            case 'count':
              await send(
                op,
                '/api/inventory/counts',
                {
                  docDate: date,
                  warehouseId: pick(wh),
                  counts: [{ itemId: it.id, lotNo, countedQty: int(0, 15) }],
                },
                date,
              );
              break;
            case 'cancel': {
              const live = docs.filter((d) => d.doc.status === 'posted');
              if (!live.length) break;
              const target = pick(live);
              const res = await agent
                .post(`/api/trade-docs/${target.doc.id}/cancel`)
                .send({ reason: '무작위 취소' });
              log.push(`cancel ${target.doc.docNo} → ${res.status} ${res.body?.code ?? ''}`);
              if (res.status === 200) {
                accepted++;
                target.doc = { ...target.doc, status: 'cancelled' };
              } else if (
                (res.status === 400 || res.status === 409) &&
                EXPECTED_REJECTIONS.has(res.body?.code)
              ) {
                rejected++;
              } else {
                throw new Error(
                  `시드 ${seed} 취소 응답: ${JSON.stringify(res.body)}\n${log.join('\n')}`,
                );
              }
              break;
            }
          }
        }
        // 의미 있는 시나리오였는지(대부분 받아들여지고, 거절도 섞였는지)
        expect(accepted, log.join('\n')).toBeGreaterThan(15);
        await checkInvariants(ctx, '2026-08-31', `시드 ${seed}\n${log.join('\n')}`);
        expect(rejected + accepted).toBeGreaterThan(30);
      });
    }
  });
});
