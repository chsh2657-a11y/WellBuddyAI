import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

interface Plan {
  id: string;
  item: { name: string };
  planDate: string;
  qty: number;
  status: string;
  memo: string | null;
  source: { docNo: string; partnerName: string | null } | null;
}
interface MrpRow {
  item: { name: string };
  kind: 'make' | 'buy';
  level: number;
  gross: number;
  onHand: number;
  incoming: number;
  allocated: number;
  safety: number;
  net: number;
  needBy: string;
  supplier: { name: string } | null;
}

/**
 * P4-02 생산계획(MPS)·P4-03 자재소요계획(MRP)
 * 책상(D) ← 상판(T) 1·볼트(B) 8(로스 5%), 상판(T) ← 합판(P) 1.2㎡(로스 10%)·볼트 4
 */
describe('생산계획·MRP(P4-02·03)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let accountant: Agent;
  const item: Record<string, string> = {};
  const partner: Record<string, string> = {};
  let warehouse: string;
  let po: { id: string; lines: { id: string }[] };

  const create = (body: object) => owner.post('/api/trade-docs').send(body).expect(201);
  const plans = async (query: object = {}) =>
    (await owner.get('/api/production/plans').query(query).expect(200)).body as Plan[];
  const mrp = async (query: object = {}) =>
    (await owner.get('/api/production/mrp').query(query).expect(200)).body as {
      plans: number;
      rows: MrpRow[];
    };
  const brief = (r: MrpRow) => [r.item.name, r.kind, r.level, r.gross, r.net, r.needBy];

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@mrp.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@mrp.local', '다른회사'));
    accountant = await inviteAndJoin(app, owner, 'acc@mrp.local', 'accountant');
    const addItem = async (key: string, body: object) => {
      item[key] = (await owner.post('/api/items').send(body).expect(201)).body.id;
    };
    await addItem('D', { name: '사무용 책상', kind: 'product', salesPrice: 300_000 });
    await addItem('T', { name: '책상 상판', kind: 'product' });
    await addItem('P', { name: '합판', kind: 'material', unit: '㎡', safetyStock: 2 });
    await addItem('B', { name: '볼트', kind: 'material' });
    const addPartner = async (key: string, name: string, kind: string) => {
      partner[key] = (await owner.post('/api/partners').send({ name, kind }).expect(201)).body.id;
    };
    await addPartner('wood', '대한목재', 'supplier');
    await addPartner('bolt', '한빛볼트', 'supplier');
    await addPartner('customer', '서울가구', 'customer');
    warehouse = ((await owner.get('/api/warehouses').expect(200)).body as { id: string }[])[0]!.id;

    const put = (itemId: string | undefined, body: object) =>
      owner.put(`/api/production/boms/${itemId}`).send(body).expect(200);
    await put(item.T, {
      lines: [
        { componentItemId: item.P, qty: 1.2, lossRate: 10 },
        { componentItemId: item.B, qty: 4 },
      ],
    });
    await put(item.D, {
      lines: [
        { componentItemId: item.T, qty: 1 },
        { componentItemId: item.B, qty: 8, lossRate: 5 },
      ],
    });

    // 기초재고: 책상 2, 상판 5
    await create({
      kind: 'opening',
      docDate: '2026-11-01',
      warehouseId: warehouse,
      lines: [
        { itemId: item.D, qty: 2, unitPrice: 200_000 },
        { itemId: item.T, qty: 5, unitPrice: 50_000 },
      ],
    });
    // 입고: 합판 4, 볼트 50
    await create({
      kind: 'receipt',
      docDate: '2026-11-02',
      partnerId: partner.wood,
      lines: [{ itemId: item.P, qty: 4, unitPrice: 20_000 }],
    });
    await create({
      kind: 'receipt',
      docDate: '2026-11-02',
      partnerId: partner.bolt,
      lines: [{ itemId: item.B, qty: 50, unitPrice: 100 }],
    });
    // 발주 합판 10 중 3 입고 → 입고 예정 7
    po = (
      await create({
        kind: 'purchase_order',
        docDate: '2026-11-03',
        partnerId: partner.wood,
        lines: [{ itemId: item.P, qty: 10, unitPrice: 20_000 }],
      })
    ).body;
    await create({
      kind: 'receipt',
      docDate: '2026-11-04',
      partnerId: partner.wood,
      sourceDocId: po.id,
      lines: [{ itemId: item.P, qty: 3, sourceLineId: po.lines[0]!.id }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('주문서에서 가져오기: 남은 수량, 납기(없으면 주문일), BOM 없는 품목·이미 가져온 줄은 빼고', async () => {
    await create({
      kind: 'sales_order',
      docDate: '2026-11-05',
      partnerId: partner.customer,
      dueDate: '2027-01-20',
      lines: [
        { itemId: item.D, qty: 10 },
        // BOM 없는 품목은 계획으로 가져오지 않는다
        { itemId: item.B, qty: 100 },
      ],
    });
    const so2 = (
      await create({
        kind: 'sales_order',
        docDate: '2026-11-06',
        partnerId: partner.customer,
        lines: [{ itemId: item.D, qty: 5 }],
      })
    ).body as { id: string; lines: { id: string }[] };
    // 1대는 재고에서 바로 출고 → 남은 4대
    await create({
      kind: 'shipment',
      docDate: '2026-11-07',
      partnerId: partner.customer,
      sourceDocId: so2.id,
      lines: [{ itemId: item.D, qty: 1, sourceLineId: so2.lines[0]!.id }],
    });

    const imported = await owner.post('/api/production/plans/from-orders').expect(201);
    expect(imported.body).toEqual({ created: 2 });
    expect((await owner.post('/api/production/plans/from-orders').expect(201)).body).toEqual({
      created: 0,
    });
    const list = await plans();
    expect(list.map((p) => [p.planDate, p.item.name, p.qty, p.status])).toEqual([
      ['2026-11-06', '사무용 책상', 4, 'open'],
      ['2027-01-20', '사무용 책상', 10, 'open'],
    ]);
    expect(list[0]!.source).toMatchObject({ partnerName: '서울가구' });
    expect(list[0]!.memo).toMatch(/^SO-20261106-001 서울가구$/);
  });

  it('직접 입력: BOM 있는 품목만, 수량·날짜 검증', async () => {
    expect(
      (
        await owner
          .post('/api/production/plans')
          .send({ itemId: item.P, planDate: '2027-01-15', qty: 3 })
          .expect(400)
      ).body.code,
    ).toBe('PLAN_NO_BOM');
    await owner
      .post('/api/production/plans')
      .send({ itemId: item.T, planDate: '2027-01-15', qty: 0 })
      .expect(400);
    await owner
      .post('/api/production/plans')
      .send({ itemId: item.T, planDate: '2027-13-01', qty: 1 })
      .expect(400);
    const plan = (
      await owner
        .post('/api/production/plans')
        .send({ itemId: item.T, planDate: '2027-01-15', qty: 3, memo: 'A/S 부품' })
        .expect(201)
    ).body as Plan;
    expect(plan).toMatchObject({ item: { name: '책상 상판' }, qty: 3, source: null });
  });

  it('MRP: 3단계 순소요(현재고·발주 미입고·적정재고), 생산 제안·구매 제안과 최근 매입처', async () => {
    const r = await mrp();
    expect(r.plans).toBe(3);
    expect(r.rows.map(brief)).toEqual([
      // 책상: 4 + 10 = 14 − 현재고 1(기초 2 − 출고 1) = 13
      ['사무용 책상', 'make', 0, 14, 13, '2026-11-06'],
      // 상판: A/S 3 + 책상 13 = 16 − 5 = 11
      ['책상 상판', 'make', 1, 16, 11, '2026-11-06'],
      // 볼트: 책상 13 × 8 × 1.05 = 109.2 + 상판 11 × 4 = 44 → 153.2 − 50
      ['볼트', 'buy', 2, 153.2, 103.2, '2026-11-06'],
      // 합판: 11 × 1.2 × 1.1 = 14.52 + 적정 2 − (현재고 7 + 입고 예정 7)
      ['합판', 'buy', 2, 14.52, 2.52, '2026-11-06'],
    ]);
    expect(r.rows[3]).toMatchObject({
      onHand: 7,
      incoming: 7,
      allocated: 0,
      safety: 2,
      supplier: { name: '대한목재' },
    });
    expect(r.rows[2]!.supplier).toMatchObject({ name: '한빛볼트' });
    expect(r.rows[0]!.supplier).toBeNull();
  });

  it('납기 범위·완료한 계획은 빼고 다시 계산한다', async () => {
    const r = await mrp({ from: '2027-01-01', to: '2027-01-31' });
    expect(r.rows.map(brief)).toEqual([
      ['사무용 책상', 'make', 0, 10, 9, '2027-01-20'],
      ['책상 상판', 'make', 1, 12, 7, '2027-01-15'],
      // 볼트: 9 × 8 × 1.05 = 75.6 + 7 × 4 = 28 → 103.6 − 50
      ['볼트', 'buy', 2, 103.6, 53.6, '2027-01-15'],
      // 합판: 7 × 1.2 × 1.1 = 9.24 + 2 − 14 → 0
      ['합판', 'buy', 2, 9.24, 0, '2027-01-15'],
    ]);
    expect(r.rows[3]!.supplier).toBeNull();

    // 11월 계획을 완료하면 MRP 에서 빠진다
    const [nov] = await plans({ to: '2026-11-30' });
    const closed = (
      await owner.patch(`/api/production/plans/${nov!.id}`).send({ status: 'closed' }).expect(200)
    ).body as Plan;
    expect(closed).toMatchObject({ status: 'closed', qty: 4 });
    expect((await mrp()).rows[0]).toMatchObject({ gross: 10, net: 9 });
    // 수량을 고치고 지우기
    const [jan] = await plans({ from: '2027-01-20', status: 'open' });
    await owner.patch(`/api/production/plans/${jan!.id}`).send({ qty: 20 }).expect(200);
    expect((await mrp()).rows[0]).toMatchObject({ gross: 20, net: 19 });
    await owner.delete(`/api/production/plans/${jan!.id}`).expect(204);
    await owner.delete(`/api/production/plans/${jan!.id}`).expect(404);
    // 상판 A/S 3 은 재고 5 로 충분해 아래로 전개하지 않는다
    expect((await mrp()).rows.map(brief)).toEqual([['책상 상판', 'make', 1, 3, 0, '2027-01-15']]);
  });

  it('권한과 회사 격리', async () => {
    await accountant.get('/api/production/mrp').expect(200);
    await accountant.get('/api/production/plans').expect(200);
    await accountant
      .post('/api/production/plans')
      .send({ itemId: item.T, planDate: '2027-01-15', qty: 1 })
      .expect(403);
    await accountant.post('/api/production/plans/from-orders').expect(403);
    expect((await other.get('/api/production/plans').expect(200)).body).toEqual([]);
    expect((await other.get('/api/production/mrp').expect(200)).body).toMatchObject({
      plans: 0,
      rows: [],
    });
    const [plan] = await plans();
    await other.patch(`/api/production/plans/${plan!.id}`).send({ qty: 1 }).expect(404);
    await other
      .post('/api/production/plans')
      .send({ itemId: item.T, planDate: '2027-01-15', qty: 1 })
      .expect(404);
  });
});
