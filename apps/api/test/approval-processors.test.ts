import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, todayInKorea } from '@wellbuddy/accounting-core';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

const today = todayInKorea();
const d = (n: number) => addDays(today, -n);
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));
/** 1×1 PNG(영수증 사진 대용) */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

interface Doc {
  id: string;
  docNo: string;
  status: string;
  amount: number;
  content: { lines: { evidence?: { kind: string; id: string } | null; amount: number }[] };
  attachments: { id: string; filename: string }[];
  result: {
    entryId: string | null;
    tradeDocId: string | null;
    note: string | null;
    error: string | null;
  };
  my: { canReprocess: boolean };
}
interface ReviewItem {
  evidenceKind: string;
  evidenceId: string;
  counterparty: string | null;
  accountId: string | null;
  accountCode: string | null;
  departmentId?: string | null;
  method: string;
  reason: string | null;
  edited: boolean;
  memo: string | null;
}
interface Journal {
  status: string;
  source: string;
  description: string;
  lines: {
    accountCode: string;
    debit: number;
    credit: number;
    partnerName: string | null;
    departmentName: string | null;
  }[];
  attachments: { filename: string }[];
}

/**
 * P5-09 결재 후 자동 처리 · P5-10 증빙센터 원클릭 지출결의
 * 조직: 영업팀(팀장 박팀장) ← 이사원(직원), 최회계(회계 담당). 규정 없음 → 기본 결재선(부서장 전결)
 */
describe('결재 후 자동 처리, 증빙센터 원클릭 지출결의(P5-09·10)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let lead: Agent;
  let staff: Agent;
  let acct: Agent;
  const acc: Record<string, string> = {};
  const card: Record<string, string> = {};
  let forms: { id: string; kind: string }[];
  let cashId: string;
  let acctEmployee: string;
  let staffEmployee: string;
  let salesDept: string;

  const form = (kind: string) => forms.find((f) => f.kind === kind)!.id;
  const act = (agent: Agent, id: string, action: string, body: object = {}) =>
    agent.post(`/api/approval/docs/${id}/${action}`).send(body);
  const fromEvidence = (agent: Agent, kind: string, id: string) =>
    agent.post('/api/approval/docs/from-evidence').send({ kind, id });
  const review = async () =>
    (await owner.get('/api/auto-journal/review').expect(200)).body as ReviewItem[];
  const journal = async (id: string) =>
    (await owner.get(`/api/journals/${id}`).expect(200)).body as Journal;
  const upload = (kind: string, file: Buffer, name: string, extra: object = {}) =>
    owner
      .post('/api/evidence/uploads/commit')
      .field('options', JSON.stringify({ kind, ...extra }))
      .attach('file', file, name)
      .expect(200);

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@ap9.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@ap9.local', '다른회사'));
    lead = await inviteAndJoin(app, owner, 'park@ap9.local', 'approver');
    staff = await inviteAndJoin(app, owner, 'lee@ap9.local', 'employee');
    acct = await inviteAndJoin(app, owner, 'choi@ap9.local', 'accountant');
    const user: Record<string, string> = {};
    for (const m of (await owner.get('/api/hr/members').expect(200)).body as {
      userId: string;
      email: string;
    }[]) {
      user[m.email.split('@')[0]!] = m.userId;
    }
    salesDept = (await owner.post('/api/hr/departments').send({ name: '영업팀' }).expect(201)).body
      .id;
    const hire = async (name: string, key: string) =>
      (
        await owner
          .post('/api/hr/employees')
          .send({ name, hireDate: '2025-01-02', userId: user[key], departmentId: salesDept })
          .expect(201)
      ).body.id as string;
    const park = await hire('박팀장', 'park');
    staffEmployee = await hire('이사원', 'lee');
    acctEmployee = await hire('최회계', 'choi');
    await owner
      .patch(`/api/hr/departments/${salesDept}`)
      .send({ headEmployeeId: park })
      .expect(200);
    forms = (await owner.get('/api/approval/forms').expect(200)).body;

    for (const a of (await owner.get('/api/accounts').expect(200)).body as {
      id: string;
      code: string;
    }[]) {
      acc[a.code] = a.id;
    }
    const cardId = (
      await owner
        .post('/api/corporate-cards')
        .send({
          cardCompany: '0306',
          alias: '법인카드',
          cardNo: '4518123456789012',
          ledgerAccountId: acc['253'],
        })
        .expect(201)
    ).body.id;
    await upload(
      'card',
      csv([
        ['승인일자', '승인시간', '가맹점명', '업종', '승인금액', '승인번호', '승인구분'],
        [d(3), '12:30', '스타벅스 역삼점', '커피전문점', '"11,000"', '30010001', '승인'],
        [d(3), '13:00', '김밥천국 역삼점', '일반음식점', '"8,000"', '30010002', '승인'],
        [d(2), '09:00', '김밥천국 역삼점', '일반음식점', '"8,000"', '30010002', '취소'],
        [d(2), '19:00', '고깃집 강남점', '일반음식점', '"132,000"', '30010003', '승인'],
      ]),
      'card.csv',
      { sourceId: cardId },
    );
    for (const c of (await owner.get('/api/evidence/card-transactions').expect(200)).body as {
      id: string;
      merchantName: string;
      cancelled: boolean;
    }[]) {
      card[c.cancelled ? `${c.merchantName}(취소)` : c.merchantName] = c.id;
    }
    await upload(
      'cash_receipt',
      csv([
        ['매입일시', '가맹점명', '부가세', '총금액', '승인번호', '승인구분', '공제여부'],
        [`${d(1)} 11:00:00`, '문구나라', '"1,000"', '"11,000"', 'A0001', '승인거래', '지출증빙'],
      ]),
      '현금영수증.csv',
      { direction: 'purchase' },
    );
    cashId = (
      (await owner.get('/api/evidence/cash-receipts').expect(200)).body as { id: string }[]
    )[0]!.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('증빙센터 원클릭: 카드 승인으로 지출결의 초안(가맹점·금액·증빙 연결), 중복·권한·취소·격리', async () => {
    const doc = (await fromEvidence(acct, 'card', card['스타벅스 역삼점']!).expect(201))
      .body as Doc;
    expect(doc).toMatchObject({ status: 'draft', amount: 11_000 });
    expect(doc.content.lines).toEqual([
      expect.objectContaining({
        date: d(3),
        description: '스타벅스 역삼점',
        amount: 11_000,
        evidence: { kind: 'card', id: card['스타벅스 역삼점'] },
      }),
    ]);

    // 같은 증빙으로 또 기안할 수 없다(작성중 문서가 잡고 있다)
    const dup = await fromEvidence(owner, 'card', card['스타벅스 역삼점']!).expect(409);
    expect(dup.body).toMatchObject({ code: 'EVIDENCE_IN_APPROVAL', details: { docId: doc.id } });
    expect(dup.body.message).toContain(doc.docNo);

    // 증빙센터 배지: 이 증빙을 쓰는 지출결의
    const refs = (
      await owner
        .get('/api/approval/evidence-refs')
        .query({ ids: `${card['스타벅스 역삼점']},${card['고깃집 강남점']}` })
        .expect(200)
    ).body;
    expect(refs).toEqual([
      expect.objectContaining({
        evidenceId: card['스타벅스 역삼점'],
        docId: doc.id,
        docNo: doc.docNo,
        status: 'draft',
        statusLabel: '작성중',
      }),
    ]);

    // 증빙을 볼 수 없는 직원은 증빙으로 기안하거나 배지를 볼 수 없다
    await fromEvidence(staff, 'card', card['고깃집 강남점']!).expect(403);
    await staff.get('/api/approval/evidence-refs').query({ ids: cashId }).expect(403);
    // 취소된 카드 승인, 제외(또는 전기)한 증빙, 다른 회사 증빙
    expect(
      (await fromEvidence(acct, 'card', card['김밥천국 역삼점(취소)']!).expect(409)).body.code,
    ).toBe('EVIDENCE_CANCELLED');
    const setStatus = (status: string) =>
      owner
        .patch(`/api/evidence/card/${card['고깃집 강남점']}/status`)
        .send({ status })
        .expect(204);
    await setStatus('ignored');
    expect((await fromEvidence(acct, 'card', card['고깃집 강남점']!).expect(409)).body.code).toBe(
      'EVIDENCE_PROCESSED',
    );
    await setStatus('pending');
    await fromEvidence(other, 'card', card['고깃집 강남점']!).expect(404);
    expect(
      await other.get('/api/approval/evidence-refs').query({ ids: card['스타벅스 역삼점'] }),
    ).toMatchObject({ status: 200, body: [] });
  });

  it('지출결의 승인: 카드 줄은 검토함 추천(계정·부서·근거)으로, 개인 지출 줄은 작성중 전표(미지급금·직원 거래처)로', async () => {
    const draft = (await fromEvidence(acct, 'card', card['고깃집 강남점']!).expect(201))
      .body as Doc;
    // 계정을 고르고 개인 지출 두 줄(계정 없는 줄은 소모품비)을 더해 상신
    const doc = (
      await acct
        .patch(`/api/approval/docs/${draft.id}`)
        .send({
          title: '영업팀 회식·출장',
          content: {
            lines: [
              { ...draft.content.lines[0], accountId: acc['811'] },
              { date: d(1), description: 'KTX 부산', accountId: acc['812'], amount: 59_800 },
              { date: d(1), description: '복사 용지', amount: 12_000 },
            ],
          },
        })
        .expect(200)
    ).body as Doc;
    expect(doc.amount).toBe(132_000 + 59_800 + 12_000);
    await act(acct, doc.id, 'submit').expect(200);
    const approved = (await act(lead, doc.id, 'approve').expect(200)).body as Doc;
    expect(approved.status).toBe('approved');
    expect(approved.result.error).toBeNull();
    expect(approved.result.note).toMatch(/검토함에 카드·현금영수증 1건/);
    expect(approved.result.note).toMatch(/개인 지출 2줄/);

    // 검토함: 고른 계정·기안 부서·적요가 사람이 정한 추천으로 들어간다(이중 전기 없음)
    const item = (await review()).find((i) => i.evidenceId === card['고깃집 강남점'])!;
    expect(item).toMatchObject({
      accountCode: '811',
      method: 'manual',
      reason: `지출결의 ${doc.docNo} 승인`,
      edited: true,
      memo: '고깃집 강남점',
    });

    // 작성중 전표: (차) 812 59,800·830 12,000 (영업팀) / (대) 253 71,800 최회계(직원 E…)
    const j = await journal(approved.result.entryId!);
    expect(j).toMatchObject({ status: 'draft', source: 'approval' });
    expect(j.description).toContain(doc.docNo);
    expect(j.lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['812', 59_800, 0],
      ['830', 12_000, 0],
      ['253', 0, 71_800],
    ]);
    expect(j.lines[0]!.departmentName).toBe('영업팀');
    expect(j.lines[2]!.partnerName).toMatch(/^최회계\(직원 E\d{4}\)$/);

    // 결재가 끝난 증빙은 다시 상신할 수 없다(복사한 문서로 상신 → 막힘)
    const copy = (
      await acct
        .post('/api/approval/docs')
        .send({
          formId: form('expense'),
          title: '중복',
          content: { lines: [{ ...draft.content.lines[0], accountId: acc['811'] }] },
          submit: true,
        })
        .expect(409)
    ).body;
    expect(copy.code).toBe('EVIDENCE_IN_APPROVAL');
  });

  it('현금영수증·영수증: 짝지은 영수증은 카드로, 짝 없는 영수증은 개인 지출(파일 첨부)로', async () => {
    // 현금영수증 원클릭 → 승인 → 검토함
    const cash = (await fromEvidence(acct, 'cash_receipt', cashId).expect(201)).body as Doc;
    expect(cash.amount).toBe(11_000);
    await act(acct, cash.id, 'submit').expect(200);
    const done = (await act(lead, cash.id, 'approve').expect(200)).body as Doc;
    expect(done.result.entryId).toBeNull();
    expect((await review()).find((i) => i.evidenceId === cashId)).toMatchObject({
      method: 'manual',
      reason: `지출결의 ${cash.docNo} 승인`,
    });

    // 짝 없는 영수증(직접 입력) → 파일 첨부된 초안 → 승인하면 개인 지출 전표, 영수증 파일도 붙는다
    const r = (
      await acct
        .post('/api/evidence/receipts')
        .attach('file', Buffer.concat([PNG, Buffer.from('taxi')]), 'taxi.png')
        .expect(200)
    ).body as { id: string };
    await acct
      .patch(`/api/evidence/receipts/${r.id}`)
      .send({ txDate: d(1), merchantName: '서울택시', totalAmount: 15_400 })
      .expect(200);
    const taxi = (await fromEvidence(acct, 'receipt', r.id).expect(201)).body as Doc;
    expect(taxi.attachments.map((a) => a.filename)).toEqual(['taxi.png']);
    expect(taxi.content.lines[0]!.evidence).toEqual({ kind: 'receipt', id: r.id });
    await act(acct, taxi.id, 'submit').expect(200);
    const paid = (await act(lead, taxi.id, 'approve').expect(200)).body as Doc;
    const j = await journal(paid.result.entryId!);
    expect(j.lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['830', 15_400, 0],
      ['253', 0, 15_400],
    ]);
    expect(j.attachments.map((a) => a.filename)).toEqual(['taxi.png']);
  });

  it('처리 실패는 결재를 되돌리지 않고 오류만 남긴다 → 원인을 고치고 [다시 처리]', async () => {
    const doc = (await fromEvidence(acct, 'card', card['김밥천국 역삼점']!).expect(201))
      .body as Doc;
    await act(acct, doc.id, 'submit').expect(200);
    // 결재 중에 회계 담당이 그 증빙을 제외해 버렸다
    await owner
      .patch(`/api/evidence/card/${card['김밥천국 역삼점']}/status`)
      .send({ status: 'ignored' })
      .expect(204);
    const failed = (await act(lead, doc.id, 'approve').expect(200)).body as Doc;
    expect(failed.status).toBe('approved');
    expect(failed.result.error).toMatch(/이미 전표로 처리됐거나 제외됐습니다/);
    // 기안자는 다시 처리할 수 있고, 다른 직원은 못 한다
    const mine = (await acct.get(`/api/approval/docs/${doc.id}`).expect(200)).body as Doc;
    expect(mine.my.canReprocess).toBe(true);
    await act(lead, doc.id, 'reprocess').expect(403);

    await owner
      .patch(`/api/evidence/card/${card['김밥천국 역삼점']}/status`)
      .send({ status: 'pending' })
      .expect(204);
    const fixed = (await act(acct, doc.id, 'reprocess').expect(200)).body as Doc;
    expect(fixed.result).toMatchObject({ error: null });
    expect((await review()).find((i) => i.evidenceId === card['김밥천국 역삼점'])).toMatchObject({
      reason: `지출결의 ${doc.docNo} 승인`,
    });
  });

  it('구매요청 승인: 거래처가 있으면 발주서(단가 자동), 없으면 안내만', async () => {
    const supplier = (
      await owner.post('/api/partners').send({ name: '(주)문구유통', kind: 'supplier' }).expect(201)
    ).body.id as string;
    const toner = (
      await owner
        .post('/api/items')
        .send({ name: '토너', unit: 'BOX', purchasePrice: 40_000 })
        .expect(201)
    ).body.id as string;
    const request = (partnerId: string | null) =>
      staff
        .post('/api/approval/docs')
        .send({
          formId: form('purchase_request'),
          title: '토너 구매',
          content: { partnerId, neededBy: addDays(today, 7), lines: [{ itemId: toner, qty: 3 }] },
          submit: true,
        })
        .expect(201)
        .then((r) => r.body as Doc);

    const withPartner = await request(supplier);
    const done = (await act(lead, withPartner.id, 'approve').expect(200)).body as Doc;
    expect(done.result.note).toBe('발주서를 만들었습니다.');
    const po = (await owner.get(`/api/trade-docs/${done.result.tradeDocId}`).expect(200)).body as {
      kind: string;
      partnerId: string;
      dueDate: string;
      memo: string;
      lines: { itemId: string; qty: number; unitPrice: number }[];
    };
    expect(po).toMatchObject({
      kind: 'purchase_order',
      partnerId: supplier,
      dueDate: addDays(today, 7),
    });
    expect(po.memo).toContain(withPartner.docNo);
    expect(po.lines).toEqual([
      expect.objectContaining({ itemId: toner, qty: 3, unitPrice: 40_000 }),
    ]);

    const noPartner = await request(null);
    const noted = (await act(lead, noPartner.id, 'approve').expect(200)).body as Doc;
    expect(noted.result).toMatchObject({ tradeDocId: null, error: null });
    expect(noted.result.note).toMatch(/발주서는 만들지 않았습니다/);
  });

  it('휴가·연장근무 승인: 근태 기록(인사카드)에 한 번만 남는다', async () => {
    const leave = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: form('leave'),
          title: '연차',
          content: {
            leaveType: 'annual',
            startDate: addDays(today, 10),
            endDate: addDays(today, 11),
            days: 2,
            reason: '가족 여행',
          },
          submit: true,
        })
        .expect(201)
    ).body as Doc;
    const overtime = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: form('overtime'),
          title: '야근',
          content: { workDate: today, kind: 'night', hours: 2.5 },
          submit: true,
        })
        .expect(201)
    ).body as Doc;
    const l = (await act(lead, leave.id, 'approve').expect(200)).body as Doc;
    expect(l.result.note).toMatch(/휴가 2일/);
    await act(lead, overtime.id, 'approve').expect(200);

    const card = (await staff.get(`/api/hr/employees/${staffEmployee}`).expect(200)).body as {
      attendance: {
        kind: string;
        label: string;
        startDate: string;
        endDate: string;
        days: number | null;
        hours: number | null;
        sourceDocNo: string;
      }[];
    };
    expect(card.attendance).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'leave',
          startDate: addDays(today, 10),
          endDate: addDays(today, 11),
          days: 2,
          hours: null,
          sourceDocNo: leave.docNo,
        }),
        expect.objectContaining({
          kind: 'overtime',
          days: null,
          hours: 2.5,
          sourceDocNo: overtime.docNo,
        }),
      ]),
    );
    expect(card.attendance).toHaveLength(2);
    // 남의 인사카드에서는 근태가 보이지 않는다
    const others = (await staff.get(`/api/hr/employees/${acctEmployee}`).expect(200)).body;
    expect(others.attendance).toEqual([]);
  });
});
