import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, ownerWithCompany } from './helpers.js';

interface WorkOrder {
  id: string;
  woNo: string;
  qty: number;
  status: string;
  receivedQty: number;
  wip: number;
  materials: {
    item: { name: string };
    requiredQty: number;
    issuedQty: number;
    remainingQty: number;
  }[];
  docs: {
    id: string;
    kind: string;
    docNo: string;
    status: string;
    receiptQty: number | null;
    costEntry: { id: string; status: string } | null;
  }[];
}
interface DocResult {
  doc: { id: string; kind: string; docNo: string };
  workOrder: WorkOrder;
}
interface Journal {
  status: string;
  description: string;
  lines: { accountCode: string; debit: number; credit: number }[];
}

/**
 * P4-04 작업지시 · P4-05 생산입고(BOM 기준 자재 자동 소모)
 * 책상 상판(T) ← 합판(P) 1.5㎡·볼트(B) 4, 사무용 책상(D) ← 상판 1·볼트 8(로스 5%)
 * 합판 30㎡ @20,000, 볼트 200 @100 을 사 둔다.
 */
describe('작업지시·자재출고·생산입고(P4-04·05)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  const item: Record<string, string> = {};
  let supplier: string;
  let wo1: WorkOrder;
  let wo3: WorkOrder;

  const wo = async (id: string) =>
    (await owner.get(`/api/production/work-orders/${id}`).expect(200)).body as WorkOrder;
  const createWo = async (body: object) =>
    (await owner.post('/api/production/work-orders').send(body).expect(201)).body as WorkOrder;
  const issue = (id: string, body: object) =>
    owner.post(`/api/production/work-orders/${id}/issues`).send(body);
  const receipt = (id: string, body: object) =>
    owner.post(`/api/production/work-orders/${id}/receipts`).send(body);
  const journal = async (id: string) =>
    (await owner.get(`/api/journals/${id}`).expect(200)).body as Journal;
  const entryOf = async (docId: string) => {
    const doc = (await owner.get(`/api/trade-docs/${docId}`).expect(200)).body as {
      costEntry: { id: string } | null;
    };
    return journal(doc.costEntry!.id);
  };
  const lines = (j: Journal) =>
    j.lines.map((l) => `${l.accountCode} ${l.debit}/${l.credit}`).sort();
  const reconcile = async (date = '2026-12-31') =>
    (await owner.get('/api/inventory/reconcile').query({ date }).expect(200)).body as {
      balanced: boolean;
      rows: { code: string; stockValue: number; ledgerBalance: number }[];
    };

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@wo.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@wo.local', '다른회사'));
    const add = async (key: string, body: object) => {
      item[key] = (await owner.post('/api/items').send(body).expect(201)).body.id;
    };
    await add('D', { name: '사무용 책상', kind: 'product' });
    await add('T', { name: '책상 상판', kind: 'product' });
    await add('P', { name: '합판', kind: 'material', unit: '㎡' });
    await add('B', { name: '볼트', kind: 'material' });
    await add('L', { name: '도료', kind: 'material', trackLot: true });
    await add('X', { name: 'BOM 없는 제품', kind: 'product' });
    supplier = (
      await owner.post('/api/partners').send({ name: '대한목재', kind: 'supplier' }).expect(201)
    ).body.id;
    const put = (itemId: string | undefined, lines: object[]) =>
      owner.put(`/api/production/boms/${itemId}`).send({ lines }).expect(200);
    await put(item.T, [
      { componentItemId: item.P, qty: 1.5 },
      { componentItemId: item.B, qty: 4 },
    ]);
    await put(item.D, [
      { componentItemId: item.T, qty: 1 },
      { componentItemId: item.B, qty: 8, lossRate: 5 },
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
  });

  afterAll(async () => {
    await app.close();
  });

  it('작업지시: BOM 1단계 소요량(로스율), BOM 없는 품목·직접 입력한 생산 문서는 거부', async () => {
    wo1 = await createWo({
      itemId: item.T,
      qty: 10,
      startDate: '2026-11-03',
      dueDate: '2026-11-10',
    });
    expect(wo1).toMatchObject({ woNo: 'WO-20261103-001', status: 'open', receivedQty: 0, wip: 0 });
    expect(wo1.materials.map((m) => [m.item.name, m.requiredQty, m.remainingQty])).toEqual([
      ['합판', 15, 15],
      ['볼트', 40, 40],
    ]);
    const desk = await createWo({ itemId: item.D, qty: 5, startDate: '2026-11-06' });
    expect(desk.materials.map((m) => [m.item.name, m.requiredQty])).toEqual([
      ['책상 상판', 5],
      // 5 × 8 × 1.05
      ['볼트', 42],
    ]);
    expect(
      (
        await owner
          .post('/api/production/work-orders')
          .send({ itemId: item.X, qty: 1, startDate: '2026-11-03' })
          .expect(400)
      ).body.code,
    ).toBe('NO_BOM');
    expect(
      (
        await owner
          .post('/api/trade-docs')
          .send({
            kind: 'production_issue',
            docDate: '2026-11-03',
            lines: [{ itemId: item.P, qty: 1 }],
          })
          .expect(400)
      ).body.code,
    ).toBe('USE_WORK_ORDER');
    // 수량을 바꾸면 소요량을 다시 정한다(문서가 없을 때)
    const changed = (
      await owner.patch(`/api/production/work-orders/${desk.id}`).send({ qty: 4 }).expect(200)
    ).body as WorkOrder;
    expect(changed.materials.map((m) => m.requiredQty)).toEqual([4, 33.6]);
  });

  it('자재출고(남은 소요량 전부) → 재공품, 생산입고는 지시 수량에 비례해 재공품을 가져간다', async () => {
    const issued = (await issue(wo1.id, { docDate: '2026-11-03' }).expect(201)).body as DocResult;
    expect(issued.doc.docNo).toBe('MI-20261103-001');
    expect(issued.workOrder.wip).toBe(304_000);
    expect(issued.workOrder.materials.map((m) => [m.issuedQty, m.remainingQty])).toEqual([
      [15, 0],
      [40, 0],
    ]);
    const issueEntry = await entryOf(issued.doc.id);
    expect(issueEntry.status).toBe('posted');
    expect(lines(issueEntry)).toEqual(['153 0/304000', '169 304000/0']);
    // 다 꺼냈으면 더 꺼낼 것이 없다
    expect((await issue(wo1.id, { docDate: '2026-11-03' }).expect(400)).body.code).toBe(
      'NOTHING_TO_ISSUE',
    );

    // 4개 입고: 이미 출고했으니 자동 소모 없음, 304,000 × 4 ÷ 10
    const r1 = (await receipt(wo1.id, { docDate: '2026-11-04', qty: 4 }).expect(201))
      .body as DocResult;
    expect(r1.doc.docNo).toBe('MR-20261104-001');
    expect(r1.workOrder).toMatchObject({ receivedQty: 4, wip: 182_400 });
    expect(lines(await entryOf(r1.doc.id))).toEqual(['150 121600/0', '169 0/121600']);
    // 나머지 6개: 지시 수량을 다 채우면 남은 재공품 전부
    const r2 = (await receipt(wo1.id, { docDate: '2026-11-05', qty: 6 }).expect(201))
      .body as DocResult;
    expect(r2.workOrder).toMatchObject({ receivedQty: 10, wip: 0 });
    expect(lines(await entryOf(r2.doc.id))).toEqual(['150 182400/0', '169 0/182400']);
    expect((await reconcile()).balanced).toBe(true);
  });

  it('생산입고의 자동 소모: 누계 입고만큼 BOM 소요량(로스율)을 반제품·자재에서 꺼낸다', async () => {
    const [desk] = (
      (await owner.get('/api/production/work-orders').query({ status: 'open' }).expect(200))
        .body as WorkOrder[]
    ).filter((w) => w.woNo.startsWith('WO-20261106'));
    // 4대 중 2대: 상판 ⌈4 × 2 ÷ 4⌉ = 2개(30,400 × 2), 볼트 ⌈33.6 × 2 ÷ 4⌉ = 16.8개(100원)
    const r = (await receipt(desk!.id, { docDate: '2026-11-06', qty: 2 }).expect(201))
      .body as DocResult;
    expect(r.workOrder.materials.map((m) => [m.item.name, m.issuedQty])).toEqual([
      ['책상 상판', 2],
      ['볼트', 16.8],
    ]);
    const entry = await entryOf(r.doc.id);
    expect(entry.description).toMatch(/^\[생산원가\] \[생산입고\] MR-20261106-001/);
    // 상판(제품 150)·볼트(원재료 153)가 재공품으로, 재공품이 책상(제품 150)으로
    expect(lines(entry)).toEqual([
      '150 0/60800',
      '150 62480/0',
      '153 0/1680',
      '169 0/62480',
      '169 62480/0',
    ]);
    // 나머지 2대를 넣고 완료
    const done = (
      await receipt(desk!.id, { docDate: '2026-11-07', qty: 2, complete: true }).expect(201)
    ).body as DocResult;
    expect(done.workOrder).toMatchObject({ status: 'completed', receivedQty: 4, wip: 0 });
    expect(done.workOrder.materials.map((m) => m.issuedQty)).toEqual([4, 33.6]);
    // 완료한 지시에는 더 넣을 수 없다
    expect((await receipt(desk!.id, { docDate: '2026-11-08', qty: 1 }).expect(409)).body.code).toBe(
      'WORK_ORDER_CLOSED',
    );
  });

  it('덜 만들고 완료하면 마지막 입고가 남은 재공품을 모두 가져가고, 다시 열면 되돌린다', async () => {
    wo3 = await createWo({ itemId: item.T, qty: 10, startDate: '2026-11-08' });
    await issue(wo3.id, { docDate: '2026-11-08' }).expect(201);
    const r = (
      await receipt(wo3.id, { docDate: '2026-11-09', qty: 8, backflush: false }).expect(201)
    ).body as DocResult;
    expect(r.workOrder).toMatchObject({ receivedQty: 8, wip: 60_800 });
    expect(lines(await entryOf(r.doc.id))).toContain('150 243200/0');
    expect((await reconcile()).rows.find((x) => x.code === '169')).toMatchObject({
      stockValue: 60_800,
      ledgerBalance: 60_800,
    });

    const completed = (
      await owner.post(`/api/production/work-orders/${wo3.id}/complete`).expect(200)
    ).body as WorkOrder;
    expect(completed).toMatchObject({ status: 'completed', wip: 0 });
    // 완료로 원가가 바뀌어 원가 전표를 새로 만든다
    expect(lines(await entryOf(r.doc.id))).toEqual(['150 304000/0', '169 0/304000']);
    expect((await reconcile()).balanced).toBe(true);
    // 완료한 지시의 문서는 취소할 수 없다
    expect(
      (
        await owner
          .post(`/api/trade-docs/${r.doc.id}/cancel`)
          .send({ reason: '수량 오류' })
          .expect(409)
      ).body.code,
    ).toBe('WORK_ORDER_COMPLETED');

    const reopened = (await owner.post(`/api/production/work-orders/${wo3.id}/reopen`).expect(200))
      .body as WorkOrder;
    expect(reopened).toMatchObject({ status: 'open', wip: 60_800 });
    expect(lines(await entryOf(r.doc.id))).toEqual(['150 243200/0', '169 0/243200']);
  });

  it('생산입고를 취소하면 재공품으로 돌아가고, 자재 문서가 있는 지시는 취소할 수 없다', async () => {
    const { docs } = await wo(wo3.id);
    const receiptDoc = docs.find((d) => d.kind === 'production_receipt')!;
    await owner
      .post(`/api/trade-docs/${receiptDoc.id}/cancel`)
      .send({ reason: '다시 입력' })
      .expect(200);
    expect(await wo(wo3.id)).toMatchObject({ receivedQty: 0, wip: 304_000 });
    expect((await reconcile()).balanced).toBe(true);
    expect(
      (await owner.post(`/api/production/work-orders/${wo3.id}/cancel`).expect(409)).body.code,
    ).toBe('WORK_ORDER_HAS_DOCS');
    expect(
      (await owner.post(`/api/production/work-orders/${wo3.id}/complete`).expect(409)).body.code,
    ).toBe('NO_RECEIPT');
    // 다시 10개 입고
    await receipt(wo3.id, { docDate: '2026-11-10', qty: 10 }).expect(201);
    expect(await wo(wo3.id)).toMatchObject({ receivedQty: 10, wip: 0 });
  });

  it('원재료를 소급 매입하면 상판 → 책상 원가까지 다시 계산되고 장부와 맞는다', async () => {
    const deskWo = (
      (await owner.get('/api/production/work-orders').expect(200)).body as WorkOrder[]
    ).find((w) => w.woNo === 'WO-20261106-001')!;
    const before = (await wo(deskWo.id)).docs.filter((d) => d.kind === 'production_receipt');
    const beforeLines = lines(await entryOf(before[0]!.id));
    // 11/1 에 합판 10㎡ @23,000 을 더 샀다 → 11/3 합판 평단 (600,000 + 230,000) ÷ 40 = 20,750
    await owner
      .post('/api/trade-docs')
      .send({
        kind: 'receipt',
        docDate: '2026-11-01',
        partnerId: supplier,
        lines: [{ itemId: item.P, qty: 10, unitPrice: 23_000 }],
      })
      .expect(201);
    const issueDoc = (await wo(wo1.id)).docs.find((d) => d.kind === 'production_issue')!;
    expect(lines(await entryOf(issueDoc.id))).toEqual(['153 0/315250', '169 315250/0']);
    // 상판 원가 315,250 → 개당 31,525 → 책상 2대 첫 입고: 상판 63,050 + 볼트 1,680
    const afterLines = lines(await entryOf(before[0]!.id));
    expect(afterLines).not.toEqual(beforeLines);
    expect(afterLines).toEqual([
      '150 0/63050',
      '150 64730/0',
      '153 0/1680',
      '169 0/64730',
      '169 64730/0',
    ]);
    const rec = await reconcile();
    expect(rec.balanced).toBe(true);
    const tb = (await owner.get('/api/reports/trial-balance').query({ date: '2026-12-31' }))
      .body as { balanced: boolean };
    expect(tb.balanced).toBe(true);
  });

  it('LOT 자재는 자동 소모하지 않고 자재출고에서 LOT 을 지정한다, 재고가 모자라면 거부', async () => {
    await owner
      .put(`/api/production/boms/${item.X}`)
      .send({ lines: [{ componentItemId: item.L, qty: 2 }] })
      .expect(200);
    const lotWo = await createWo({ itemId: item.X, qty: 1, startDate: '2026-11-12' });
    // 재고가 없다
    expect(
      (
        await issue(lotWo.id, {
          docDate: '2026-11-12',
          lines: [{ itemId: item.L, qty: 2, lotNo: 'L-01' }],
        }).expect(409)
      ).body.code,
    ).toBe('INSUFFICIENT_STOCK');
    await owner
      .post('/api/trade-docs')
      .send({
        kind: 'receipt',
        docDate: '2026-11-11',
        partnerId: supplier,
        lines: [{ itemId: item.L, qty: 5, unitPrice: 1000, lotNo: 'L-01' }],
      })
      .expect(201);
    expect((await receipt(lotWo.id, { docDate: '2026-11-12', qty: 1 }).expect(400)).body.code).toBe(
      'LOT_REQUIRED',
    );
    expect((await issue(lotWo.id, { docDate: '2026-11-12' }).expect(400)).body.code).toBe(
      'LOT_REQUIRED',
    );
    await issue(lotWo.id, {
      docDate: '2026-11-12',
      lines: [{ itemId: item.L, qty: 2, lotNo: 'L-01' }],
    }).expect(201);
    const r = (await receipt(lotWo.id, { docDate: '2026-11-12', qty: 1 }).expect(201))
      .body as DocResult;
    expect(r.workOrder).toMatchObject({ receivedQty: 1, wip: 0 });
  });

  it('MRP 는 진행 중인 지시의 남은 생산을 입고 예정, 쓰지 않은 자재를 할당으로 본다', async () => {
    await createWo({ itemId: item.T, qty: 3, startDate: '2026-11-20' });
    await owner
      .post('/api/production/plans')
      // 상판 재고 16(만든 20 − 책상에 쓴 4) + 입고 예정 3 을 넘게 계획해 아래로 전개되게 한다
      .send({ itemId: item.T, planDate: '2026-11-30', qty: 30 })
      .expect(201);
    const mrp = (await owner.get('/api/production/mrp').expect(200)).body as {
      rows: { item: { name: string }; incoming: number; allocated: number; onHand: number }[];
    };
    const row = (name: string) => mrp.rows.find((r) => r.item.name === name)!;
    expect(row('책상 상판')).toMatchObject({ onHand: 16, incoming: 3 });
    // 합판 할당: 3 × 1.5 = 4.5, 볼트 3 × 4 = 12
    expect(row('합판')).toMatchObject({ allocated: 4.5 });
    expect(row('볼트')).toMatchObject({ allocated: 12 });
  });

  it('다른 회사는 작업지시를 볼 수도 고칠 수도 없다', async () => {
    await other.get(`/api/production/work-orders/${wo1.id}`).expect(404);
    await other
      .post(`/api/production/work-orders/${wo1.id}/issues`)
      .send({ docDate: '2026-11-03' })
      .expect(404);
    expect((await other.get('/api/production/work-orders').expect(200)).body).toEqual([]);
  });
});
