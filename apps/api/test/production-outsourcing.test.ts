import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { bizNo } from '@wellbuddy/integrations';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, ownerWithCompany } from './helpers.js';

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));
const OWN = '0000000000';
const HANBIT = bizNo('220811234');
const won = (n: number) => `"${n.toLocaleString('en-US')}"`;

interface WorkOrder {
  id: string;
  status: string;
  receivedQty: number;
  wip: number;
  partner: { name: string } | null;
  docs: { id: string; kind: string; docNo: string }[];
}
interface DocResult {
  doc: { id: string; docNo: string };
  workOrder: WorkOrder;
}
interface TradeDoc {
  partnerName: string | null;
  supplyTotal: number;
  vatTotal: number;
  total: number;
  entry: { id: string } | null;
  costEntry: { id: string } | null;
  taxInvoice: { status: string; sharedWith: number } | null;
}
interface Journal {
  type: string;
  description: string;
  lines: { accountCode: string; debit: number; credit: number; partnerName: string | null }[];
}

/**
 * P4-06 외주 가공: 사급 자재 출고 → 가공품 입고(외주가공비·부가세·외상매입금) → 외주 현황,
 * 외주가공비는 생산입고 원가에 들어가고(533 → 169 → 150), 외주처 세금계산서와 짝지어진다.
 */
describe('외주 가공(P4-06)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  const item: Record<string, string> = {};
  let outsourcer: string;
  let wo: WorkOrder;
  const receipts: DocResult[] = [];

  const doc = async (id: string) =>
    (await owner.get(`/api/trade-docs/${id}`).expect(200)).body as TradeDoc;
  const journal = async (id: string) =>
    (await owner.get(`/api/journals/${id}`).expect(200)).body as Journal;
  const lines = (j: Journal) =>
    j.lines
      .map(
        (l) => `${l.accountCode} ${l.debit}/${l.credit}${l.partnerName ? ` ${l.partnerName}` : ''}`,
      )
      .sort();
  const outsourcing = async () =>
    (await owner.get('/api/production/work-orders/outsourcing').expect(200)).body as {
      partner: { name: string };
      workOrder: { woNo: string; receivedQty: number; wip: number };
      fees: number;
      materials: { item: { name: string }; issuedQty: number; atPartnerQty: number }[];
    }[];

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@out.local', '바른가구'));
    const add = async (key: string, body: object) => {
      item[key] = (await owner.post('/api/items').send(body).expect(201)).body.id;
    };
    await add('T', { name: '책상 상판', kind: 'product' });
    await add('P', { name: '합판', kind: 'material', unit: '㎡' });
    await add('B', { name: '볼트', kind: 'material' });
    const supplier = (
      await owner.post('/api/partners').send({ name: '대한목재', kind: 'supplier' }).expect(201)
    ).body.id;
    outsourcer = (
      await owner
        .post('/api/partners')
        .send({ name: '한빛가공', kind: 'supplier', bizRegNo: HANBIT })
        .expect(201)
    ).body.id;
    await owner
      .put(`/api/production/boms/${item.T}`)
      .send({
        lines: [
          { componentItemId: item.P, qty: 1.5 },
          { componentItemId: item.B, qty: 4 },
        ],
      })
      .expect(200);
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

  it('외주 지시: 사급 자재 출고는 외주처 앞으로 재공품이 된다', async () => {
    wo = (
      await owner
        .post('/api/production/work-orders')
        .send({ itemId: item.T, qty: 10, startDate: '2026-11-03', partnerId: outsourcer })
        .expect(201)
    ).body as WorkOrder;
    expect(wo.partner).toMatchObject({ name: '한빛가공' });
    const issued = (
      await owner
        .post(`/api/production/work-orders/${wo.id}/issues`)
        .send({ docDate: '2026-11-03' })
        .expect(201)
    ).body as DocResult;
    const d = await doc(issued.doc.id);
    expect(d.partnerName).toBe('한빛가공');
    expect(d.entry).toBeNull();
    expect(lines(await journal(d.costEntry!.id))).toEqual(['153 0/304000', '169 304000/0']);
    expect(await outsourcing()).toMatchObject([
      {
        partner: { name: '한빛가공' },
        workOrder: { receivedQty: 0, wip: 304_000 },
        fees: 0,
        materials: [
          { item: { name: '합판' }, issuedQty: 15, atPartnerQty: 15 },
          { item: { name: '볼트' }, issuedQty: 40, atPartnerQty: 40 },
        ],
      },
    ]);
  });

  it('가공품 입고: 외주가공비·부가세·외상매입금 전표, 외주가공비는 제품 원가에 들어간다', async () => {
    receipts.push(
      (
        await owner
          .post(`/api/production/work-orders/${wo.id}/receipts`)
          .send({ docDate: '2026-11-10', qty: 4, unitPrice: 5000 })
          .expect(201)
      ).body as DocResult,
    );
    const d = await doc(receipts[0]!.doc.id);
    expect(d).toMatchObject({ supplyTotal: 20_000, vatTotal: 2000, total: 22_000 });
    const main = await journal(d.entry!.id);
    expect(main.type).toBe('purchase');
    expect(main.description).toMatch(/^\[외주가공\] \[생산입고\] MR-20261110-001 한빛가공/);
    expect(lines(main)).toEqual(['135 2000/0', '251 0/22000 한빛가공', '533 20000/0']);
    // 재공품 × 4 ÷ 10 = 121,600 + 외주가공비 20,000
    expect(lines(await journal(d.costEntry!.id))).toEqual([
      '150 141600/0',
      '169 0/141600',
      '169 20000/0',
      '533 0/20000',
    ]);
    const [row] = await outsourcing();
    expect(row).toMatchObject({
      workOrder: { receivedQty: 4, wip: 182_400 },
      fees: 20_000,
      materials: [{ atPartnerQty: 9 }, { atPartnerQty: 24 }],
    });

    receipts.push(
      (
        await owner
          .post(`/api/production/work-orders/${wo.id}/receipts`)
          .send({ docDate: '2026-11-15', qty: 6, unitPrice: 5000, complete: true })
          .expect(201)
      ).body as DocResult,
    );
    expect(receipts[1]!.workOrder).toMatchObject({ status: 'completed', wip: 0 });
    expect(lines(await journal((await doc(receipts[1]!.doc.id)).costEntry!.id))).toEqual([
      '150 212400/0',
      '169 0/212400',
      '169 30000/0',
      '533 0/30000',
    ]);
  });

  it('장부: 외주가공비는 재공품으로 넘어가 0, 외상매입금은 외주처 55,000, 재고 대사·시산표 일치', async () => {
    const accounts = (await owner.get('/api/accounts').expect(200)).body as {
      id: string;
      code: string;
    }[];
    const acc = (code: string) => accounts.find((a) => a.code === code)!.id;
    const closing = async (code: string, partnerId?: string) =>
      (
        (
          await owner
            .get('/api/reports/account-ledger')
            .query({
              accountId: acc(code),
              from: '2026-01-01',
              to: '2026-12-31',
              ...(partnerId ? { partnerId } : {}),
            })
            .expect(200)
        ).body as { closing: number }
      ).closing;
    expect(await closing('533')).toBe(0);
    expect(await closing('169')).toBe(0);
    expect(await closing('251', outsourcer)).toBe(55_000);
    // 상판 10개 = 자재 304,000 + 외주가공비 50,000
    expect(await closing('150')).toBe(354_000);
    const rec = (await owner.get('/api/inventory/reconcile').query({ date: '2026-12-31' }))
      .body as { balanced: boolean };
    expect(rec.balanced).toBe(true);
    const tb = (await owner.get('/api/reports/trial-balance').query({ date: '2026-12-31' }))
      .body as { balanced: boolean };
    expect(tb.balanced).toBe(true);
  });

  it('외주처가 끊은 월합계 세금계산서는 가공품 입고 둘과 짝지어 다시 분개하지 않는다', async () => {
    await owner
      .post('/api/evidence/uploads/commit')
      .field('options', JSON.stringify({ kind: 'tax_invoice' }))
      .attach(
        'file',
        csv([
          [
            '작성일자',
            '승인번호',
            '공급자사업자등록번호',
            '상호',
            '공급받는자사업자등록번호',
            '상호',
            '합계금액',
            '공급가액',
            '세액',
            '품목명',
          ],
          [
            '2026-11-30',
            '20261130-41000000-00000301',
            HANBIT,
            '한빛가공',
            OWN,
            '바른가구',
            won(55_000),
            won(50_000),
            won(5000),
            '상판 가공',
          ],
        ]),
        'tax_invoice.csv',
      )
      .expect(200);
    const before = (await owner.get('/api/journals').query({ limit: 1 }).expect(200)).body
      .total as number;
    expect(
      (await owner.post('/api/auto-journal/run').expect(200)).body.matched,
    ).toBeGreaterThanOrEqual(1);
    expect((await owner.get('/api/journals').query({ limit: 1 }).expect(200)).body.total).toBe(
      before,
    );
    for (const r of receipts) {
      expect((await doc(r.doc.id)).taxInvoice).toMatchObject({
        status: 'collected',
        sharedWith: 1,
      });
    }
  });
});
