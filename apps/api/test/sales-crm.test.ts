import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, ownerWithCompany } from './helpers.js';

interface CustomerRow {
  partnerId: string;
  name: string;
  receivable: number;
  overdue: number;
  yearSales: number;
  lastSaleDate: string | null;
  openOrders: number;
  lastActivityDate: string | null;
  nextAction: { date: string; text: string } | null;
}
interface Activity {
  id: string;
  kind: string;
  kindLabel: string;
  subject: string;
  nextAction: string | null;
  nextActionDate: string | null;
  done: boolean;
  partnerName: string;
}

/** P3-15 영업 거래처 관리: 매출처별 미수금·올해 매출·진행 중 견적/주문과 영업 활동 */
describe('영업 거래처 관리(P3-15)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  const partner: Record<string, string> = {};
  const acc: Record<string, string> = {};
  let toner: string;
  let otherPartner: string;

  const create = (body: object) => owner.post('/api/trade-docs').send(body);
  const customers = async () =>
    (await owner.get('/api/sales/customers').query({ date: '2026-10-31' }).expect(200)).body as {
      rows: CustomerRow[];
      totals: { receivable: number; yearSales: number };
    };
  const row = async (name: string) => (await customers()).rows.find((r) => r.name === name);
  const addActivity = (partnerId: string | undefined, body: object) =>
    owner.post(`/api/sales/customers/${partnerId}/activities`).send(body);

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@crm.local', '영업상사'));
    ({ agent: other } = await ownerWithCompany(app, 'other@crm.local', '다른회사'));
    for (const a of (await owner.get('/api/accounts').expect(200)).body as {
      id: string;
      code: string;
    }[]) {
      acc[a.code] = a.id;
    }
    const add = async (key: string, body: object) => {
      partner[key] = (await owner.post('/api/partners').send(body).expect(201)).body.id;
    };
    await add('hanbit', { name: '한빛상사', kind: 'customer' });
    await add('seoul', { name: '서울상사', kind: 'both' });
    await add('daehan', { name: '대한물산', kind: 'supplier' });
    otherPartner = (
      await other.post('/api/partners').send({ name: '남의거래처', kind: 'customer' }).expect(201)
    ).body.id;
    toner = (
      await owner
        .post('/api/items')
        .send({ name: '토너', unit: 'BOX', salesPrice: 55_000 })
        .expect(201)
    ).body.id;
    await create({
      kind: 'receipt',
      docDate: '2026-10-01',
      partnerId: partner.daehan,
      lines: [{ itemId: toner, qty: 20, unitPrice: 40_000 }],
    }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it('매출처 목록: 미수금은 장부 잔액, 올해 매출은 판매 − 반품(취소 제외), 진행 중 견적, 매입처는 빠진다', async () => {
    const sale = (
      await create({
        kind: 'sale',
        docDate: '2026-10-05',
        partnerId: partner.hanbit,
        lines: [{ itemId: toner, qty: 3 }],
      }).expect(201)
    ).body as { id: string; lines: { id: string }[] };
    await create({
      kind: 'sales_return',
      docDate: '2026-10-06',
      partnerId: partner.hanbit,
      sourceDocId: sale.id,
      lines: [{ itemId: toner, qty: 1, sourceLineId: sale.lines[0]!.id }],
    }).expect(201);
    const cancelled = (
      await create({
        kind: 'sale',
        docDate: '2026-10-07',
        partnerId: partner.hanbit,
        lines: [{ itemId: toner, qty: 5 }],
      }).expect(201)
    ).body.id;
    await owner
      .post(`/api/trade-docs/${cancelled}/cancel`)
      .send({ reason: '중복 입력' })
      .expect(200);
    await create({
      kind: 'quote',
      docDate: '2026-10-08',
      partnerId: partner.hanbit,
      lines: [{ itemId: toner, qty: 10 }],
    }).expect(201);

    const list = await customers();
    expect(list.rows.map((r) => r.name)).toEqual(['한빛상사', '서울상사']);
    expect(list.rows[0]).toMatchObject({
      name: '한빛상사',
      receivable: 121_000, // 181,500 − 60,500
      overdue: 0,
      yearSales: 110_000, // 165,000 − 55,000
      lastSaleDate: '2026-10-05',
      openOrders: 1,
      nextAction: null,
    });
    expect(list.totals).toMatchObject({ receivable: 121_000, yearSales: 110_000 });
    // 장부의 거래처별 외상매출금 잔액과 같다
    const ledger = (
      await owner
        .get('/api/reports/account-ledger')
        .query({
          accountId: acc['108'],
          partnerId: partner.hanbit,
          from: '2026-01-01',
          to: '2026-10-31',
        })
        .expect(200)
    ).body as { closing: number };
    expect(ledger.closing).toBe(121_000);
  });

  it('영업 활동: 기록·검증·다른 회사 거래처, 다음 할 일은 기준일까지 미완료만 일정에 나온다', async () => {
    expect(
      (
        await addActivity(partner.hanbit, {
          activityDate: '2026-10-09',
          kind: 'call',
          subject: '',
        }).expect(400)
      ).body.code,
    ).toBe('VALIDATION_ERROR');
    expect(
      (
        await addActivity(partner.hanbit, {
          activityDate: '2026-10-09',
          kind: 'fax',
          subject: '전화',
        }).expect(400)
      ).body.code,
    ).toBe('VALIDATION_ERROR');
    await addActivity(otherPartner, {
      activityDate: '2026-10-09',
      kind: 'call',
      subject: '남의 거래처',
    }).expect(404);

    const call = (
      await addActivity(partner.hanbit, {
        activityDate: '2026-10-09',
        kind: 'call',
        subject: '견적 설명',
        content: '토너 10박스 견적 설명, 단가 조정 요청',
        nextAction: '수정 견적 회신',
        nextActionDate: '2026-10-12',
      }).expect(201)
    ).body as Activity;
    expect(call).toMatchObject({ kindLabel: '전화', partnerName: '한빛상사', done: false });
    await addActivity(partner.hanbit, {
      activityDate: '2026-10-10',
      kind: 'visit',
      subject: '방문 미팅',
      nextAction: '계약서 전달',
      nextActionDate: '2026-10-20',
    }).expect(201);

    expect(await row('한빛상사')).toMatchObject({
      lastActivityDate: '2026-10-10',
      nextAction: { date: '2026-10-12', text: '수정 견적 회신' },
    });
    const due = async (date: string) =>
      (
        (await owner.get('/api/sales/activities/due').query({ date }).expect(200))
          .body as Activity[]
      ).map((a) => a.nextAction);
    expect(await due('2026-10-11')).toEqual([]);
    expect(await due('2026-10-12')).toEqual(['수정 견적 회신']);
    expect(await due('2026-10-31')).toEqual(['수정 견적 회신', '계약서 전달']);

    // 완료하면 일정과 목록에서 빠지고 다음 할 일이 앞당겨진다
    await owner.patch(`/api/sales/activities/${call.id}`).send({ done: true }).expect(200);
    expect(await due('2026-10-31')).toEqual(['계약서 전달']);
    expect((await row('한빛상사'))!.nextAction).toMatchObject({ text: '계약서 전달' });

    // 다른 회사는 이 활동을 볼 수도 고칠 수도 없다
    await other.patch(`/api/sales/activities/${call.id}`).send({ done: false }).expect(404);
    await other.get(`/api/sales/customers/${partner.hanbit}`).expect(404);
  });

  it('거래처 상세: 요약·최근 판매 문서·영업 이력, 활동 삭제', async () => {
    const detail = (
      await owner
        .get(`/api/sales/customers/${partner.hanbit}`)
        .query({ date: '2026-10-31' })
        .expect(200)
    ).body as {
      partner: { name: string };
      receivable: number;
      yearSales: number;
      docs: { kindLabel: string; status: string }[];
      activities: Activity[];
    };
    expect(detail).toMatchObject({
      partner: { name: '한빛상사' },
      receivable: 121_000,
      yearSales: 110_000,
    });
    expect(detail.docs.map((d) => `${d.kindLabel} ${d.status}`)).toEqual([
      '견적서 open',
      '판매 cancelled',
      '판매반품 posted',
      '판매 posted',
    ]);
    expect(detail.activities.map((a) => a.subject)).toEqual(['방문 미팅', '견적 설명']);

    const id = detail.activities[0]!.id;
    await owner.delete(`/api/sales/activities/${id}`).expect(204);
    await owner.patch(`/api/sales/activities/${id}`).send({ done: true }).expect(404);
    expect((await row('한빛상사'))!.nextAction).toBeNull();
  });
});
