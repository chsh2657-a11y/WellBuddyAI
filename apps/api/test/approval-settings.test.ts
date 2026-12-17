import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

interface Form {
  id: string;
  kind: string;
  name: string;
  builtin: boolean;
  fields: { key: string; label: string; type: string; isAmount: boolean }[];
}
interface Preview {
  rule: { id: string } | null;
  template: { name: string } | null;
  steps: { stage: number; kind: string; user: { name: string; title: string | null } }[];
  skipped: { assigneeLabel: string; reason: string }[];
}

/**
 * P5-03 결재 양식 · P5-04 결재선 · P5-05 전결 규정
 * 조직: 영업팀(팀장 박팀장) ← 이사원. 대표(대표 관리자)는 부서 없음.
 * 규정: 지출결의 100만 원 미만 → 팀장 전결, 이상 → 팀장 → 대표
 */
describe('결재 양식·결재선·전결 규정(P5-03·04·05)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let lead: Agent;
  let staff: Agent;
  let forms: Form[];
  const tpl: Record<string, string> = {};
  const user: Record<string, string> = {};

  const form = (kind: string) => forms.find((f) => f.kind === kind)!;
  const preview = async (agent: Agent, kind: string, amount: number) =>
    (
      await agent
        .get('/api/approval/line-preview')
        .query({ formId: form(kind).id, amount })
        .expect(200)
    ).body as Preview;
  const line = (p: Preview) => p.steps.map((s) => `${s.stage}:${s.kind}:${s.user.name}`);

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@ap.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@ap.local', '다른회사'));
    lead = await inviteAndJoin(app, owner, 'park@ap.local', 'approver');
    staff = await inviteAndJoin(app, owner, 'lee@ap.local', 'employee');
    for (const m of (await owner.get('/api/hr/members').expect(200)).body as {
      userId: string;
      email: string;
    }[]) {
      user[m.email] = m.userId;
    }
    const sales = (await owner.post('/api/hr/departments').send({ name: '영업팀' }).expect(201))
      .body.id as string;
    const hire = async (name: string, email: string, extra: object = {}) =>
      (
        await owner
          .post('/api/hr/employees')
          .send({ name, hireDate: '2025-01-02', userId: user[email], ...extra })
          .expect(201)
      ).body.id as string;
    await hire('김대표', 'owner@ap.local', { title: '대표' });
    const park = await hire('박팀장', 'park@ap.local', { departmentId: sales, title: '팀장' });
    await hire('이사원', 'lee@ap.local', { departmentId: sales, position: '사원' });
    await owner.patch(`/api/hr/departments/${sales}`).send({ headEmployeeId: park }).expect(200);
  });

  afterAll(async () => {
    await app.close();
  });

  it('기본 양식 5종이 생기고, 사용자 정의 양식은 항목 키를 채운다', async () => {
    forms = (await staff.get('/api/approval/forms').expect(200)).body;
    expect(forms.map((f) => [f.kind, f.name, f.builtin])).toEqual([
      ['expense', '지출결의서', true],
      ['proposal', '품의서', true],
      ['leave', '휴가신청서', true],
      ['purchase_request', '구매요청서', true],
      ['overtime', '연장근무신청서', true],
    ]);
    // 다시 불러도 늘지 않는다
    expect((await owner.get('/api/approval/forms').expect(200)).body).toHaveLength(5);

    const custom = (
      await owner
        .post('/api/approval/forms')
        .send({
          name: '교육 신청서',
          fields: [
            { label: '교육명', type: 'text', required: true },
            { label: '교육비', type: 'money', isAmount: true },
            { key: 'kind', label: '구분', type: 'select', options: ['사내', '사외'] },
          ],
        })
        .expect(201)
    ).body as Form;
    expect(custom.fields.map((f) => `${f.key}:${f.type}:${f.isAmount}`)).toEqual([
      'f1:text:false',
      'f2:money:true',
      'kind:select:false',
    ]);
    // 선택형은 보기, 금액 기준은 하나, 기본 양식 항목은 못 바꾼다
    await owner
      .post('/api/approval/forms')
      .send({ name: 'x', fields: [{ label: '구분', type: 'select' }] })
      .expect(400);
    await owner
      .post('/api/approval/forms')
      .send({
        name: 'x',
        fields: [
          { label: 'a', type: 'money', isAmount: true },
          { label: 'b', type: 'money', isAmount: true },
        ],
      })
      .expect(400);
    expect(
      (
        await owner
          .patch(`/api/approval/forms/${form('expense').id}`)
          .send({ fields: [{ label: 'a', type: 'text' }] })
          .expect(400)
      ).body.code,
    ).toBe('BUILTIN_FORM');
    // 직원은 설정을 바꿀 수 없다
    await staff
      .post('/api/approval/forms')
      .send({ name: 'x', fields: [{ label: 'a', type: 'text' }] })
      .expect(403);
    forms = (await owner.get('/api/approval/forms').expect(200)).body;
  });

  it('결재선 템플릿: 단계 번호를 1부터 다시 붙이고, 구성원만 지정할 수 있다', async () => {
    const create = async (name: string, steps: object[]) =>
      (await owner.post('/api/approval/line-templates').send({ name, steps }).expect(201)).body as {
        id: string;
        steps: {
          stage: number;
          kindLabel: string;
          assigneeLabel: string;
          user: { name: string } | null;
        }[];
      };
    const solo = await create('팀장 전결', [{ stage: 3, kind: 'approve', assignee: 'dept_head' }]);
    expect(solo.steps.map((s) => `${s.stage}:${s.kindLabel}:${s.assigneeLabel}`)).toEqual([
      '1:결재:부서장',
    ]);
    const two = await create('팀장 → 대표', [
      { stage: 2, kind: 'approve', assignee: 'dept_head' },
      { stage: 5, kind: 'approve', assignee: 'owner' },
      { stage: 5, kind: 'cc', assignee: 'user', userId: user['lee@ap.local'] },
    ]);
    expect(
      two.steps.map((s) => `${s.stage}:${s.kindLabel}:${s.user?.name ?? s.assigneeLabel}`),
    ).toEqual(['1:결재:부서장', '2:결재:대표', '2:참조:이사원']);
    tpl.solo = solo.id;
    tpl.two = two.id;
    // 다른 회사 사람·참조만 있는 결재선은 거부
    const outsider = (await other.get('/api/hr/members').expect(200)).body[0].userId;
    expect(
      (
        await owner
          .post('/api/approval/line-templates')
          .send({
            name: 'x',
            steps: [{ stage: 1, kind: 'approve', assignee: 'user', userId: outsider }],
          })
          .expect(400)
      ).body.code,
    ).toBe('USER_NOT_MEMBER');
    await owner
      .post('/api/approval/line-templates')
      .send({ name: 'x', steps: [{ stage: 1, kind: 'cc', assignee: 'owner' }] })
      .expect(400);
  });

  it('전결 규정: 금액으로 결재선이 자동으로 잡힌다(기안자 기준)', async () => {
    await owner
      .post('/api/approval/rules')
      .send({
        formId: form('expense').id,
        maxAmount: 1_000_000,
        templateId: tpl.solo,
        memo: '팀장 전결',
      })
      .expect(201);
    await owner
      .post('/api/approval/rules')
      .send({ formId: form('expense').id, minAmount: 1_000_000, templateId: tpl.two })
      .expect(201);
    await owner
      .post('/api/approval/rules')
      .send({ minAmount: 2_000_000, maxAmount: 1_000_000, templateId: tpl.two })
      .expect(400);

    // 사원: 99만 원은 팀장 전결, 100만 원부터 팀장 → 대표(참조는 이사원 본인이라 빠짐)
    let p = await preview(staff, 'expense', 990_000);
    expect(p.template?.name).toBe('팀장 전결');
    expect(line(p)).toEqual(['1:approve:박팀장']);
    p = await preview(staff, 'expense', 1_000_000);
    expect(line(p)).toEqual(['1:approve:박팀장', '2:approve:김대표']);
    expect(p.steps[0]!.user.title).toBe('팀장');

    // 팀장이 기안하면 부서장(본인)이 없어 대표만
    p = await preview(lead, 'expense', 1_500_000);
    expect(line(p)).toEqual(['1:approve:김대표', '1:cc:이사원']);
    expect(p.skipped.map((s) => s.assigneeLabel)).toEqual(['부서장']);

    // 규정이 없는 양식은 부서장 결재
    p = await preview(staff, 'proposal', 5_000_000);
    expect(p.template).toBeNull();
    expect(line(p)).toEqual(['1:approve:박팀장']);
    // 양식 기본 결재선을 정하면 그것을 쓴다
    await owner
      .patch(`/api/approval/forms/${form('proposal').id}`)
      .send({ defaultTemplateId: tpl.two })
      .expect(200);
    expect(line(await preview(staff, 'proposal', 0))).toEqual([
      '1:approve:박팀장',
      '2:approve:김대표',
    ]);
  });

  it('규정이 쓰는 결재선은 지울 수 없고, 다른 회사의 결재선·양식은 못 쓴다', async () => {
    expect(
      (await owner.delete(`/api/approval/line-templates/${tpl.solo}`).expect(409)).body.code,
    ).toBe('TEMPLATE_IN_USE');
    const theirs = (await other.get('/api/approval/forms').expect(200)).body as Form[];
    expect(theirs).toHaveLength(5);
    expect(theirs.every((f) => !forms.some((m) => m.id === f.id))).toBe(true);
    expect(
      (await other.post('/api/approval/rules').send({ templateId: tpl.two }).expect(400)).body.code,
    ).toBe('REFERENCE_NOT_FOUND');
    await other
      .get('/api/approval/line-preview')
      .query({ formId: form('expense').id })
      .expect(404);
    const approvers = (await staff.get('/api/approval/approvers').expect(200)).body as {
      name: string;
    }[];
    expect(approvers.map((a) => a.name)).toEqual(['김대표', '박팀장', '이사원']);
  });
});
