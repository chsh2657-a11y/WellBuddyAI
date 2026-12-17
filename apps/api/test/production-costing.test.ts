import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

interface Preview {
  pool: { code: string; amount: number; class: string }[];
  poolTotal: number;
  receipts: {
    docId: string;
    item: { name: string };
    material: number;
    allocated: number;
    total: number;
  }[];
  costing: {
    processingTotal: number;
    receiptCount: number;
    stale: boolean;
    entry: { id: string; status: string } | null;
  } | null;
}
interface Journal {
  status: string;
  lines: { accountCode: string; debit: number; credit: number }[];
}

/**
 * P4-08 제조원가 계산: 그달 500번대 가공비를 생산입고에 배부(재료비 비율, 큰 나머지 순 끝전)하고
 * 원가 대체 전표를 만든다. 배부액은 반제품 → 완제품 → 매출원가까지 재원가로 반영된다.
 * 상판(T) ← 합판 1.5·볼트 4, 책상(D) ← 상판 1·볼트 8. 11월: 상판 10, 책상 4 생산, 책상 2 판매.
 */
describe('제조원가 계산·명세서(P4-08)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let accountant: Agent;
  const acc: Record<string, string> = {};
  const item: Record<string, string> = {};
  let saleId: string;
  let tReceipt: string;
  let dReceipt: string;

  const preview = async (month = '2026-11') =>
    (await owner.get(`/api/production/costings/${month}/preview`).expect(200)).body as Preview;
  const run = (body: object) => owner.post('/api/production/costings').send(body);
  const journal = async (id: string) =>
    (await owner.get(`/api/journals/${id}`).expect(200)).body as Journal;
  const lines = (j: Journal) =>
    j.lines.map((l) => `${l.accountCode} ${l.debit}/${l.credit}`).sort();
  const costEntry = async (docId: string) => {
    const d = (await owner.get(`/api/trade-docs/${docId}`).expect(200)).body as {
      costEntry: { id: string } | null;
    };
    return journal(d.costEntry!.id);
  };
  const expense = (date: string, code: string, amount: number) =>
    owner
      .post('/api/journals')
      .send({
        entry: {
          entryDate: date,
          description: `${code} 경비`,
          lines: [
            { accountId: acc[code], debit: amount, credit: 0 },
            { accountId: acc['101'], debit: 0, credit: amount },
          ],
        },
        status: 'posted',
      })
      .expect(201);
  const reconcile = async (date: string) =>
    (await owner.get('/api/inventory/reconcile').query({ date }).expect(200)).body as {
      balanced: boolean;
    };

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@cost.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@cost.local', '다른회사'));
    accountant = await inviteAndJoin(app, owner, 'acc@cost.local', 'accountant');
    for (const a of (await owner.get('/api/accounts').expect(200)).body as {
      id: string;
      code: string;
    }[]) {
      acc[a.code] = a.id;
    }
    const add = async (key: string, body: object) => {
      item[key] = (await owner.post('/api/items').send(body).expect(201)).body.id;
    };
    await add('T', { name: '책상 상판', kind: 'product' });
    await add('D', { name: '사무용 책상', kind: 'product', salesPrice: 300_000 });
    await add('P', { name: '합판', kind: 'material' });
    await add('B', { name: '볼트', kind: 'material' });
    const supplier = (
      await owner.post('/api/partners').send({ name: '대한목재', kind: 'supplier' }).expect(201)
    ).body.id;
    const customer = (
      await owner.post('/api/partners').send({ name: '서울가구', kind: 'customer' }).expect(201)
    ).body.id;
    const bom = (itemId: string | undefined, lines: object[]) =>
      owner.put(`/api/production/boms/${itemId}`).send({ lines }).expect(200);
    await bom(item.T, [
      { componentItemId: item.P, qty: 1.5 },
      { componentItemId: item.B, qty: 4 },
    ]);
    await bom(item.D, [
      { componentItemId: item.T, qty: 1 },
      { componentItemId: item.B, qty: 8 },
    ]);
    await owner
      .post('/api/trade-docs')
      .send({
        kind: 'receipt',
        docDate: '2026-11-02',
        partnerId: supplier,
        lines: [
          { itemId: item.P, qty: 30, unitPrice: 20_000 },
          { itemId: item.B, qty: 200, unitPrice: 100 },
        ],
      })
      .expect(201);
    const make = async (itemId: string | undefined, qty: number, date: string) => {
      const wo = (
        await owner
          .post('/api/production/work-orders')
          .send({ itemId, qty, startDate: date })
          .expect(201)
      ).body as { id: string };
      return (
        (
          await owner
            .post(`/api/production/work-orders/${wo.id}/receipts`)
            .send({ docDate: date, qty, complete: true })
            .expect(201)
        ).body as { doc: { id: string } }
      ).doc.id;
    };
    tReceipt = await make(item.T, 10, '2026-11-05');
    dReceipt = await make(item.D, 4, '2026-11-12');
    saleId = (
      (
        await owner
          .post('/api/trade-docs')
          .send({
            kind: 'sale',
            docDate: '2026-11-20',
            partnerId: customer,
            lines: [{ itemId: item.D, qty: 2 }],
          })
          .expect(201)
      ).body as { id: string }
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('계산 전: 계정별 가공비와 생산입고 원가 구성', async () => {
    await expense('2026-11-25', '503', 100_000);
    await expense('2026-11-30', '516', 20_000);
    const p = await preview();
    expect(p.pool.map((x) => [x.code, x.amount, x.class])).toEqual([
      ['503', 100_000, 'labor'],
      ['516', 20_000, 'overhead'],
    ]);
    expect(p.poolTotal).toBe(120_000);
    expect(p.receipts.map((r) => [r.item.name, r.material, r.allocated, r.total])).toEqual([
      ['책상 상판', 304_000, 0, 304_000],
      // 상판 4 × 30,400 + 볼트 32 × 100
      ['사무용 책상', 124_800, 0, 124_800],
    ]);
    expect(p.costing).toBeNull();
    expect(lines(await costEntry(saleId))).toEqual(['150 0/62400', '455 62400/0']);
  });

  it('원가 계산: 재료비 비율 배부(끝전), 반제품 → 완제품 → 매출원가 재원가, 원가 대체 전표', async () => {
    const p = (await run({ month: '2026-11' }).expect(201)).body as Preview;
    // 120,000 × 304,000 ÷ 428,800 = 85,074.6 → 85,075, 나머지 34,925
    expect(p.receipts.map((r) => r.allocated)).toEqual([85_075, 34_925]);
    expect(p.receipts.map((r) => r.total)).toEqual([389_075, 193_755]);
    expect(p.costing).toMatchObject({ processingTotal: 120_000, receiptCount: 2, stale: false });
    expect(lines(await journal(p.costing!.entry!.id))).toEqual([
      '169 120000/0',
      '503 0/100000',
      '516 0/20000',
    ]);
    // 상판 생산입고: 완성 금액에 배부 가공비가 들어간다
    expect(lines(await costEntry(tReceipt))).toEqual([
      '150 389075/0',
      '153 0/304000',
      '169 0/389075',
      '169 304000/0',
    ]);
    // 책상: 상판 4 × 38,907.5 = 155,630 + 볼트 3,200 + 배부 34,925
    expect(lines(await costEntry(dReceipt))).toContain('150 193755/0');
    // 판매한 책상 2대 매출원가도 소급 반영
    expect(lines(await costEntry(saleId))).toEqual(['150 0/96878', '455 96878/0']);

    const products = (await owner.get('/api/production/costings/2026-11/products').expect(200))
      .body as { item: { name: string }; qty: number; allocated: number; unitCost: number }[];
    expect(products.map((x) => [x.item.name, x.qty, x.allocated, x.unitCost])).toEqual([
      ['책상 상판', 10, 85_075, 38_908],
      ['사무용 책상', 4, 34_925, 48_439],
    ]);
  });

  it('월중·월말 재고 대사와 시산표가 장부와 맞는다(재공품 169)', async () => {
    expect((await reconcile('2026-11-15')).balanced).toBe(true);
    expect((await reconcile('2026-11-30')).balanced).toBe(true);
    const tb = (await owner.get('/api/reports/trial-balance').query({ date: '2026-11-30' }))
      .body as { balanced: boolean };
    expect(tb.balanced).toBe(true);
  });

  it('다시 계산하면 같은 결과(이전 전표 역분개), 경비가 바뀌면 "다시 계산 필요"', async () => {
    const first = await preview();
    const again = (await run({ month: '2026-11' }).expect(201)).body as Preview;
    expect(again.receipts.map((r) => r.allocated)).toEqual([85_075, 34_925]);
    expect((await journal(first.costing!.entry!.id)).status).toBe('reversed');
    expect(again.costing!.entry!.id).not.toBe(first.costing!.entry!.id);

    await expense('2026-11-28', '516', 5000);
    const list = (await owner.get('/api/production/costings').expect(200)).body as {
      month: string;
      stale: boolean;
    }[];
    expect(list).toMatchObject([{ month: '2026-11', stale: true }]);
    const rerun = (await run({ month: '2026-11', basis: 'material' }).expect(201)).body as Preview;
    // 배부 전 상태의 재료비 비율로 125,000 을 나눈다
    expect(rerun.receipts.map((r) => r.allocated)).toEqual([88_619, 36_381]);
    expect(rerun.costing!.stale).toBe(false);
    expect(lines(await costEntry(saleId))).toEqual(['150 0/98315', '455 98315/0']);
  });

  it('제조원가명세서: Ⅳ = 재료비 + 노무비 + 경비, Ⅸ = Ⅴ + Ⅳ + Ⅵ − Ⅷ = 생산입고 합', async () => {
    const s = (
      await owner
        .get('/api/production/cost-statement')
        .query({ from: '2026-11', to: '2026-11' })
        .expect(200)
    ).body as {
      material: { consumed: number; total: number };
      labor: { accounts: { code: string; amount: number }[]; total: number };
      overhead: { accounts: { code: string; amount: number }[]; total: number };
      totalManufacturing: number;
      openingWip: number;
      semiConsumed: number;
      closingWip: number;
      otherTransfer: number;
      completed: number;
      unallocated: number;
    };
    expect(s).toMatchObject({
      // 합판 300,000 + 볼트 4,000 + 볼트 3,200
      material: { consumed: 307_200, total: 307_200 },
      labor: { accounts: [{ code: '503', amount: 100_000 }], total: 100_000 },
      overhead: { accounts: [{ code: '516', amount: 25_000 }], total: 25_000 },
      totalManufacturing: 432_200,
      openingWip: 0,
      // 책상에 들어간 상판 4개
      semiConsumed: 157_048,
      closingWip: 0,
      otherTransfer: 0,
      // 상판 392,619 + 책상 196,629
      completed: 589_248,
      unallocated: 0,
    });
  });

  it('취소하면 배부·전표·매출원가가 원래대로, 생산이 없는 달의 가공비는 거부', async () => {
    const before = await preview();
    const cancelled = (await owner.delete('/api/production/costings/2026-11').expect(200))
      .body as Preview;
    expect(cancelled.costing).toBeNull();
    expect(cancelled.receipts.map((r) => r.allocated)).toEqual([0, 0]);
    expect((await journal(before.costing!.entry!.id)).status).toBe('reversed');
    expect(lines(await costEntry(saleId))).toEqual(['150 0/62400', '455 62400/0']);
    expect((await reconcile('2026-11-30')).balanced).toBe(true);
    await owner.delete('/api/production/costings/2026-11').expect(404);

    await expense('2026-12-05', '516', 1000);
    expect((await run({ month: '2026-12' }).expect(400)).body.code).toBe('COSTING_NO_RECEIPTS');
    await run({ month: '2026-13' }).expect(400);
  });

  it('권한과 회사 격리', async () => {
    await accountant.get('/api/production/costings/2026-11/preview').expect(200);
    await accountant.post('/api/production/costings').send({ month: '2026-11' }).expect(403);
    const theirs = (await other.get('/api/production/costings/2026-11/preview').expect(200))
      .body as Preview;
    expect(theirs).toMatchObject({ pool: [], poolTotal: 0, receipts: [], costing: null });
  });
});
