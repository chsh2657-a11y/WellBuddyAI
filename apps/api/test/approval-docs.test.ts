import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayKst } from '../src/common/dates.js';
import { MailService } from '../src/mail/mail.service.js';
import { PushService } from '../src/notifications/push.service.js';
import {
  type Agent,
  createTestApp,
  inviteAndJoin,
  ownerWithCompany,
  testConfig,
} from './helpers.js';

interface Doc {
  id: string;
  docNo: string;
  status: string;
  amount: number;
  currentStage: number | null;
  content: Record<string, unknown>;
  steps: {
    stage: number;
    kind: string;
    status: string;
    approver: { name: string };
    actedBy: { name: string } | null;
    delegated: boolean;
    comment: string | null;
    read: boolean;
  }[];
  my: {
    stepId: string | null;
    delegatedFor: { name: string } | null;
    canEdit: boolean;
    canWithdraw: boolean;
    canRedraft: boolean;
  };
}
interface Form {
  id: string;
  kind: string;
}

/**
 * P5-06 상신·승인·반려·회수·대결 · P5-07 결재함·알림
 * 조직: 영업팀(팀장 박팀장) ← 이사원, 정대리 / 회계팀 최과장 / 대표 김대표(부서 없음)
 * 규정: 지출결의 100만 원 미만 → 팀장 전결, 이상 → 팀장 → 대표
 */
describe('상신·승인·반려·회수·대결, 결재함·알림(P5-06·07)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let lead: Agent;
  let staff: Agent;
  let acct: Agent;
  let jung: Agent;
  let forms: Form[];
  const user: Record<string, string> = {};
  const today = todayKst();

  const form = (kind: string) => forms.find((f) => f.kind === kind)!.id;
  const steps = (d: Doc) =>
    d.steps.map((s) => `${s.stage}:${s.kind}:${s.approver.name}:${s.status}`);
  const expense = (agent: Agent, amount: number, submit = true) =>
    agent.post('/api/approval/docs').send({
      formId: form('expense'),
      title: `출장비 ${amount}`,
      content: { lines: [{ date: today, description: '부산 출장', amount }] },
      submit,
    });
  const act = (agent: Agent, id: string, action: string, body: object = {}) =>
    agent.post(`/api/approval/docs/${id}/${action}`).send(body);
  const inbox = async (agent: Agent, box: string) =>
    (
      (await agent.get('/api/approval/inbox').query({ box }).expect(200)).body as { id: string }[]
    ).map((r) => r.id);
  const notices = async (agent: Agent) =>
    (await agent.get('/api/notifications').expect(200)).body as { title: string; read: boolean }[];

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp(
      testConfig({ VAPID_PUBLIC_KEY: 'test-public-key', VAPID_PRIVATE_KEY: 'test-private-key' }),
    );
    ({ agent: owner } = await ownerWithCompany(app, 'owner@ad.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@ad.local', '다른회사'));
    lead = await inviteAndJoin(app, owner, 'park@ad.local', 'approver');
    acct = await inviteAndJoin(app, owner, 'choi@ad.local', 'approver');
    staff = await inviteAndJoin(app, owner, 'lee@ad.local', 'employee');
    jung = await inviteAndJoin(app, owner, 'jung@ad.local', 'employee');
    for (const m of (await owner.get('/api/hr/members').expect(200)).body as {
      userId: string;
      email: string;
    }[]) {
      user[m.email.split('@')[0]!] = m.userId;
    }
    const dept = async (name: string) =>
      (await owner.post('/api/hr/departments').send({ name }).expect(201)).body.id as string;
    const sales = await dept('영업팀');
    const accounting = await dept('회계팀');
    const hire = async (name: string, key: string, extra: object = {}) =>
      (
        await owner
          .post('/api/hr/employees')
          .send({ name, hireDate: '2025-01-02', userId: user[key], ...extra })
          .expect(201)
      ).body.id as string;
    await hire('김대표', 'owner', { title: '대표' });
    const park = await hire('박팀장', 'park', { departmentId: sales, title: '팀장' });
    await hire('이사원', 'lee', { departmentId: sales });
    await hire('정대리', 'jung', { departmentId: sales, position: '대리' });
    await hire('최과장', 'choi', { departmentId: accounting, position: '과장' });
    await owner.patch(`/api/hr/departments/${sales}`).send({ headEmployeeId: park }).expect(200);

    forms = (await owner.get('/api/approval/forms').expect(200)).body;
    const tpl = async (name: string, s: object[]) =>
      (await owner.post('/api/approval/line-templates').send({ name, steps: s }).expect(201)).body
        .id as string;
    const solo = await tpl('팀장 전결', [{ stage: 1, kind: 'approve', assignee: 'dept_head' }]);
    const two = await tpl('팀장 → 대표', [
      { stage: 1, kind: 'approve', assignee: 'dept_head' },
      { stage: 2, kind: 'approve', assignee: 'owner' },
    ]);
    await owner
      .post('/api/approval/rules')
      .send({ formId: form('expense'), maxAmount: 1_000_000, templateId: solo })
      .expect(201);
    await owner
      .post('/api/approval/rules')
      .send({ formId: form('expense'), minAmount: 1_000_000, templateId: two })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it('상신: 전결 규정으로 결재선이 잡히고 결재자에게 알림·메일·푸시가 간다', async () => {
    // 팀장 브라우저 푸시 구독
    expect((await lead.get('/api/notifications/push-key').expect(200)).body).toEqual({
      publicKey: 'test-public-key',
    });
    await lead
      .post('/api/notifications/push-subscriptions')
      .send({ endpoint: 'https://push.example/park', keys: { p256dh: 'p', auth: 'a' } })
      .expect(201);

    const mail = app.get(MailService).outbox;
    const before = mail.length;
    const doc = (await expense(staff, 1_500_000).expect(201)).body as Doc;
    expect(doc).toMatchObject({ status: 'in_progress', amount: 1_500_000, currentStage: 1 });
    expect(doc.docNo).toMatch(/^AP-\d{8}-001$/);
    expect(steps(doc)).toEqual(['1:approve:박팀장:pending', '2:approve:김대표:waiting']);
    expect(mail.slice(before).map((m) => [m.to, m.subject])).toEqual([
      ['park@ad.local', '[WellBuddy] 결재 요청: 출장비 1500000'],
    ]);
    expect(app.get(PushService).outbox.at(-1)).toMatchObject({
      endpoint: 'https://push.example/park',
      title: '결재 요청: 출장비 1500000',
      link: `/approval/docs/${doc.id}`,
    });
    expect((await lead.get('/api/notifications/unread-count').expect(200)).body).toEqual({
      unread: 1,
    });
    expect((await lead.get('/api/approval/inbox/counts').expect(200)).body).toEqual({
      pending: 1,
      ccUnread: 0,
    });
    expect(await inbox(lead, 'pending')).toEqual([doc.id]);
    expect(await inbox(staff, 'in_progress')).toEqual([doc.id]);

    // 차례가 아닌 사람은 결재할 수 없고, 관련 없는 사람은 볼 수 없다
    expect((await act(owner, doc.id, 'approve').expect(409)).body.code).toBe('NOT_YOUR_TURN');
    expect((await act(staff, doc.id, 'approve').expect(409)).body.code).toBe('NOT_YOUR_TURN');
    await jung.get(`/api/approval/docs/${doc.id}`).expect(404);
    await other.get(`/api/approval/docs/${doc.id}`).expect(404);

    // 팀장 승인 → 대표 차례(문서를 열면 알림 읽음)
    expect(
      (await lead.get(`/api/approval/docs/${doc.id}`).expect(200)).body.my.stepId,
    ).not.toBeNull();
    expect((await lead.get('/api/notifications/unread-count').expect(200)).body).toEqual({
      unread: 0,
    });
    let d = (await act(lead, doc.id, 'approve', { comment: '확인' }).expect(200)).body as Doc;
    expect(steps(d)).toEqual(['1:approve:박팀장:approved', '2:approve:김대표:pending']);
    expect(d.steps[0]).toMatchObject({
      actedBy: { name: '박팀장' },
      comment: '확인',
      delegated: false,
    });
    expect(await inbox(lead, 'pending')).toEqual([]);
    expect(await inbox(lead, 'in_progress')).toEqual([doc.id]);
    // 이미 결재한 사람이 있어 회수할 수 없다
    expect((await act(staff, doc.id, 'withdraw').expect(409)).body.code).toBe('ALREADY_ACTED');

    d = (await act(owner, doc.id, 'approve').expect(200)).body;
    expect(d).toMatchObject({ status: 'approved', currentStage: null });
    expect((await notices(staff)).map((n) => n.title)).toContain('승인 완료: 출장비 1500000');
    for (const a of [staff, lead, owner]) expect(await inbox(a, 'done')).toEqual([doc.id]);
    // 대표 관리자는 관련 없는 문서도 본다(전자결재 설정 권한)
    await owner.get(`/api/approval/docs/${doc.id}`).expect(200);
  });

  it('반려(사유 필수) → 다시 기안, 회수 → 고쳐서 다시 상신', async () => {
    const doc = (await expense(staff, 300_000).expect(201)).body as Doc;
    expect(steps(doc)).toEqual(['1:approve:박팀장:pending']);
    await act(lead, doc.id, 'reject').expect(400);
    const rejected = (await act(lead, doc.id, 'reject', { comment: '영수증 누락' }).expect(200))
      .body as Doc;
    expect(rejected.status).toBe('rejected');
    expect(rejected.my.canRedraft).toBe(false);
    expect((await notices(staff)).map((n) => n.title)).toContain('반려: 출장비 300000');
    expect(await inbox(staff, 'rejected')).toEqual([doc.id]);

    const copy = (await act(staff, doc.id, 'redraft').expect(201)).body as Doc;
    expect(copy).toMatchObject({ status: 'draft', amount: 300_000, my: { canEdit: true } });
    expect(copy.id).not.toBe(doc.id);
    expect(await inbox(staff, 'drafts')).toEqual([copy.id]);

    // 상신 → 아무도 처리하기 전 회수 → 금액 고쳐 다시 상신(규정이 바뀐다)
    let d = (await act(staff, copy.id, 'submit').expect(200)).body as Doc;
    expect(d.my.canWithdraw).toBe(true);
    d = (await act(staff, copy.id, 'withdraw').expect(200)).body;
    expect(d).toMatchObject({ status: 'withdrawn', steps: [] });
    await staff
      .patch(`/api/approval/docs/${copy.id}`)
      .send({
        content: {
          lines: [{ date: today, description: '부산 출장(숙박 포함)', amount: 1_200_000 }],
        },
      })
      .expect(200);
    d = (await act(staff, copy.id, 'submit').expect(200)).body;
    expect(d.amount).toBe(1_200_000);
    expect(steps(d)).toEqual(['1:approve:박팀장:pending', '2:approve:김대표:waiting']);
    // 진행 중인 문서는 고치거나 지울 수 없다
    await staff.patch(`/api/approval/docs/${copy.id}`).send({ title: 'x' }).expect(409);
    await staff.delete(`/api/approval/docs/${copy.id}`).expect(409);
    await act(lead, copy.id, 'reject', { comment: '다음 달로' }).expect(200);
  });

  it('직접 정한 결재선: 병렬 합의 → 결재, 참조는 그 단계에 이르면 알림', async () => {
    const doc = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: form('proposal'),
          title: '전시회 참가 품의',
          content: { body: '코엑스 가구 박람회 부스 참가', amount: 3_000_000 },
          line: [
            { stage: 1, kind: 'agree', userId: user.park },
            { stage: 1, kind: 'agree', userId: user.choi },
            { stage: 2, kind: 'approve', userId: user.owner },
            { stage: 2, kind: 'cc', userId: user.jung },
          ],
          submit: true,
        })
        .expect(201)
    ).body as Doc;
    expect(steps(doc)).toEqual([
      '1:agree:박팀장:pending',
      '1:agree:최과장:pending',
      '2:approve:김대표:waiting',
      '2:cc:정대리:waiting',
    ]);
    let d = (await act(lead, doc.id, 'approve').expect(200)).body as Doc;
    expect(d.currentStage).toBe(1);
    expect(await inbox(jung, 'cc')).toEqual([]);
    d = (await act(acct, doc.id, 'approve').expect(200)).body;
    expect(steps(d)).toEqual([
      '1:agree:박팀장:approved',
      '1:agree:최과장:approved',
      '2:approve:김대표:pending',
      '2:cc:정대리:done',
    ]);
    expect((await jung.get('/api/approval/inbox/counts').expect(200)).body).toEqual({
      pending: 0,
      ccUnread: 1,
    });
    // 참조자가 열면 읽음
    expect((await jung.get(`/api/approval/docs/${doc.id}`).expect(200)).body.my.stepId).toBeNull();
    expect((await jung.get('/api/approval/inbox/counts').expect(200)).body.ccUnread).toBe(0);
    d = (await act(owner, doc.id, 'approve').expect(200)).body;
    expect(d.status).toBe('approved');
    expect(await inbox(jung, 'cc')).toEqual([doc.id]);

    // 기안자 본인·결재 권한 없는 사람은 결재선에 넣을 수 없다
    const self = await staff
      .post('/api/approval/docs')
      .send({
        formId: form('proposal'),
        title: 'x',
        content: { body: 'x' },
        line: [{ stage: 1, kind: 'approve', userId: user.lee }],
      })
      .expect(400);
    expect(self.body.code).toBe('SELF_APPROVAL');
  });

  it('대결: 대표가 부재 중이면 팀장이 대신 결재하고 "대결"로 남는다', async () => {
    await owner
      .post('/api/approval/delegations')
      .send({ delegateUserId: user.owner, startDate: today, endDate: today })
      .expect(400);
    const list = (
      await owner
        .post('/api/approval/delegations')
        .send({ delegateUserId: user.park, startDate: today, endDate: today, memo: '해외 출장' })
        .expect(201)
    ).body as { id: string; active: boolean; delegate: { name: string } }[];
    expect(list).toMatchObject([{ active: true, delegate: { name: '박팀장' } }]);

    const doc = (await expense(staff, 2_000_000).expect(201)).body as Doc;
    await act(lead, doc.id, 'approve').expect(200);
    // 2단계(대표) 차례: 팀장 결재함에 대결로 보인다
    expect(await inbox(lead, 'pending')).toEqual([doc.id]);
    const view = (await lead.get(`/api/approval/docs/${doc.id}`).expect(200)).body as Doc;
    expect(view.my.delegatedFor).toMatchObject({ name: '김대표' });
    const d = (await act(lead, doc.id, 'approve').expect(200)).body as Doc;
    expect(d.status).toBe('approved');
    expect(d.steps[1]).toMatchObject({
      approver: { name: '김대표' },
      actedBy: { name: '박팀장' },
      delegated: true,
    });
    // 위임을 거두면 더는 대신할 수 없다(내일부터인 위임도 오늘은 안 된다)
    await owner.delete(`/api/approval/delegations/${list[0]!.id}`).expect(200);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const future = (
      await owner
        .post('/api/approval/delegations')
        .send({ delegateUserId: user.park, startDate: tomorrow, endDate: tomorrow })
        .expect(201)
    ).body as { active: boolean }[];
    expect(future.map((x) => x.active)).toEqual([false]);
    const next = (await expense(staff, 2_000_000).expect(201)).body as Doc;
    await act(lead, next.id, 'approve').expect(200);
    expect((await act(lead, next.id, 'approve').expect(409)).body.code).toBe('NOT_YOUR_TURN');
  });

  it('첨부: 올린 파일을 붙이고, 다시 기안하면 따라가며, 다른 회사 파일은 못 붙인다', async () => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const upload = async (agent: Agent, name: string) =>
      (await agent.post('/api/files').attach('file', PNG, name).expect(201)).body.id as string;
    const receipt = await upload(staff, '영수증.png');
    const doc = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: form('expense'),
          title: '회의비',
          content: { lines: [{ date: today, description: '거래처 미팅', amount: 45_000 }] },
          attachmentIds: [receipt],
          submit: true,
        })
        .expect(201)
    ).body as Doc & { attachments: { id: string; filename: string }[] };
    expect(doc.attachments).toMatchObject([{ id: receipt, filename: '영수증.png' }]);
    // 결재자도 첨부를 본다
    const seen = (await lead.get(`/api/approval/docs/${doc.id}`).expect(200)).body as typeof doc;
    expect(seen.attachments.map((a) => a.filename)).toEqual(['영수증.png']);
    await act(lead, doc.id, 'reject', { comment: '금액 확인' }).expect(200);
    const copy = (await act(staff, doc.id, 'redraft').expect(201)).body as typeof doc;
    expect(copy.attachments.map((a) => a.id)).toEqual([receipt]);
    // 첨부 바꾸기·다른 회사 파일
    const second = await upload(staff, '추가.png');
    const changed = (
      await staff
        .patch(`/api/approval/docs/${copy.id}`)
        .send({ attachmentIds: [second] })
        .expect(200)
    ).body as typeof doc;
    expect(changed.attachments.map((a) => a.filename)).toEqual(['추가.png']);
    const foreign = await upload(other, '남의파일.png');
    expect(
      (
        await staff
          .patch(`/api/approval/docs/${copy.id}`)
          .send({ attachmentIds: [foreign] })
          .expect(400)
      ).body.code,
    ).toBe('FILE_NOT_FOUND');
  });

  it('내용 검사·결재할 사람 없음·알림 목록', async () => {
    const bad = await staff
      .post('/api/approval/docs')
      .send({ formId: form('expense'), title: 'x', content: { lines: [] } })
      .expect(400);
    expect(bad.body.code).toBe('CONTENT_INVALID');
    await staff
      .post('/api/approval/docs')
      .send({
        formId: form('leave'),
        title: '반차',
        content: { leaveType: 'half_am', startDate: today, endDate: today, days: 1 },
      })
      .expect(400);
    const leave = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: form('leave'),
          title: '연차',
          content: {
            leaveType: 'annual',
            startDate: today,
            endDate: today,
            days: 1,
            reason: '가족 행사',
          },
        })
        .expect(201)
    ).body as Doc;
    expect(leave).toMatchObject({ status: 'draft', amount: 0 });

    // 대표는 부서가 없어 부서장 결재선이 비어 상신할 수 없다
    const ownerDoc = (
      await owner
        .post('/api/approval/docs')
        .send({ formId: form('proposal'), title: '대표 품의', content: { body: '검토' } })
        .expect(201)
    ).body as Doc;
    expect((await act(owner, ownerDoc.id, 'submit').expect(400)).body.code).toBe('NO_APPROVER');

    // 알림: 모두 읽음
    expect(
      (await staff.get('/api/notifications/unread-count').expect(200)).body.unread,
    ).toBeGreaterThan(0);
    await staff.post('/api/notifications/read-all').expect(200);
    expect((await notices(staff)).every((n) => n.read)).toBe(true);
    expect((await other.get('/api/notifications').expect(200)).body).toEqual([]);
  });
});
