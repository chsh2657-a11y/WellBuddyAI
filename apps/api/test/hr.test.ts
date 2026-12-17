import type { NestExpressApplication } from '@nestjs/platform-express';
import { createDb } from '@wellbuddy/db';
import { TEST_DATABASE_URL_OWNER, truncateAll } from '@wellbuddy/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayKst } from '../src/common/dates.js';
import { MailService } from '../src/mail/mail.service.js';
import { type Agent, createTestApp, ownerWithCompany, signupAgent } from './helpers.js';

interface Employee {
  id: string;
  empNo: string;
  name: string;
  status: string;
  position: string | null;
  title: string | null;
  department: { name: string } | null;
  resignDate: string | null;
  restricted: boolean;
  linked: boolean;
  user: { email: string } | null;
  residentNoMasked: string | null;
  birthDate: string | null;
  gender: string | null;
  bankAccountMasked: string | null;
  baseSalary: number | null;
  dependents: { id: string; relationLabel: string; residentNoMasked: string | null }[];
  actions: {
    id: string;
    kind: string;
    actionDate: string;
    applied: boolean;
    fromDepartment: { name: string } | null;
    toDepartment: { name: string } | null;
    fromStatus: string | null;
    toStatus: string | null;
  }[];
}
interface Org {
  departments: {
    id: string;
    code: string;
    name: string;
    parentId: string | null;
    head: { name: string } | null;
    employees: { name: string }[];
  }[];
  unassigned: { name: string }[];
}

/**
 * P5-01 사원 인사카드(주민번호·계좌 암호화, 부양가족, 근로계약)·P5-02 조직도·인사발령
 * 경영지원본부(D01) ← 영업팀(D02). 박팀장(영업팀장), 이사원(입사 → 부서이동 → 휴직 → 복직 → 퇴사)
 */
describe('인사카드·조직도·인사발령(P5-01·02)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let staff: Agent;
  const ownerDb = createDb(TEST_DATABASE_URL_OWNER, { max: 1 });
  const dept: Record<string, string> = {};
  let lead: Employee;
  let lee: Employee;
  const today = todayKst();

  const card = async (id: string, agent = owner) =>
    (await agent.get(`/api/hr/employees/${id}`).expect(200)).body as Employee;
  const org = async () => (await owner.get('/api/hr/org').expect(200)).body as Org;
  const act = (id: string, body: object) =>
    owner.post(`/api/hr/employees/${id}/actions`).send(body);

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@hr.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@hr.local', '다른회사'));
  });

  afterAll(async () => {
    await ownerDb.$client.end();
    await app.close();
  });

  it('조직: 부서 코드 자동, 상위 부서, 순환 방지', async () => {
    dept.HQ = (
      await owner.post('/api/hr/departments').send({ name: '경영지원본부' }).expect(201)
    ).body.id;
    dept.SALES = (
      await owner
        .post('/api/hr/departments')
        .send({ name: '영업팀', parentId: dept.HQ, sortOrder: 1 })
        .expect(201)
    ).body.id;
    const chart = await org();
    expect(chart.departments.map((d) => [d.code, d.name, d.parentId])).toEqual([
      ['D01', '경영지원본부', null],
      ['D02', '영업팀', dept.HQ],
    ]);
    // 본부의 상위로 하위 부서(영업팀)를 지정하면 순환
    const cycle = await owner
      .patch(`/api/hr/departments/${dept.HQ}`)
      .send({ parentId: dept.SALES })
      .expect(409);
    expect(cycle.body.code).toBe('ORG_CYCLE');
    await owner.patch(`/api/hr/departments/${dept.HQ}`).send({ parentId: dept.HQ }).expect(409);
    // 회계 관리항목의 부서 목록에도 그대로 나온다
    const dims = (await owner.get('/api/departments').expect(200)).body as { name: string }[];
    expect(dims.map((d) => d.name)).toEqual(['경영지원본부', '영업팀']);
  });

  it('사원 등록: 사번 자동, 주민번호·계좌는 암호화하고 가린 값만, 입사 발령', async () => {
    lead = (
      await owner
        .post('/api/hr/employees')
        .send({
          name: '박팀장',
          hireDate: '2020-03-02',
          departmentId: dept.SALES,
          position: '과장',
          title: '팀장',
          email: 'park@hr.local',
        })
        .expect(201)
    ).body;
    lee = (
      await owner
        .post('/api/hr/employees')
        .send({
          name: '이사원',
          hireDate: '2026-01-02',
          departmentId: dept.HQ,
          position: '사원',
          email: 'lee@hr.local',
          residentNo: '9501012345678',
          bankName: '국민은행',
          bankAccount: '123-456-785678',
          accountHolder: '이사원',
          employmentType: 'contract',
          contractStart: '2026-01-02',
          contractEnd: '2026-12-31',
          payType: 'monthly',
          baseSalary: 3_000_000,
          weeklyHours: 40,
        })
        .expect(201)
    ).body;
    expect([lead.empNo, lee.empNo]).toEqual(['E0001', 'E0002']);
    expect(lee).toMatchObject({
      residentNoMasked: '950101-2******',
      birthDate: '1995-01-01',
      gender: 'F',
      bankAccountMasked: '****5678',
      baseSalary: 3_000_000,
      restricted: false,
      status: 'active',
      department: { name: '경영지원본부' },
    });
    expect(lee.actions.map((a) => [a.kind, a.actionDate, a.toDepartment?.name])).toEqual([
      ['hire', '2026-01-02', '경영지원본부'],
    ]);
    // DB 에는 원문이 없다
    const [row] = (await ownerDb.execute(sql`select * from employees where id = ${lee.id}`))
      .rows as Record<string, unknown>[];
    const dump = JSON.stringify(row);
    expect(dump).not.toContain('950101-2345678');
    expect(dump).not.toContain('123-456-785678');
    expect(String(row!.resident_no_enc)).toMatch(/^v1:/);

    // 같은 주민번호는 거부, 잘못된 번호는 안내
    const dup = await owner
      .post('/api/hr/employees')
      .send({ name: '중복', hireDate: '2026-01-02', residentNo: '950101-2345678' })
      .expect(409);
    expect(dup.body.code).toBe('DUPLICATE_RESIDENT_NO');
    await owner
      .post('/api/hr/employees')
      .send({ name: '오류', hireDate: '2026-01-02', residentNo: '951301-2345678' })
      .expect(400);

    // 부서장 지정 → 조직도
    await owner
      .patch(`/api/hr/departments/${dept.SALES}`)
      .send({ headEmployeeId: lead.id })
      .expect(200);
    const chart = await org();
    expect(chart.departments.find((d) => d.name === '영업팀')).toMatchObject({
      head: { name: '박팀장' },
      employees: [{ name: '박팀장' }],
    });
  });

  it('원문 보기는 인사 관리 권한에서만, 감사로그를 남긴다. 부양가족 주민번호도 암호화', async () => {
    const withDep = (
      await owner
        .post(`/api/hr/employees/${lee.id}/dependents`)
        .send({ relation: 'parent', name: '이부모', residentNo: '600505-1234567' })
        .expect(201)
    ).body as Employee;
    expect(withDep.dependents).toMatchObject([
      { relationLabel: '부모', residentNoMasked: '600505-1******' },
    ]);
    const secret = (await owner.get(`/api/hr/employees/${lee.id}/sensitive`).expect(200)).body;
    expect(secret).toEqual({
      residentNo: '950101-2345678',
      bankAccount: '123-456-785678',
      dependents: [{ id: withDep.dependents[0]!.id, residentNo: '600505-1234567' }],
    });
    const logs = (await owner.get('/api/audit-logs').expect(200)).body as {
      action: string;
      entityId: string | null;
    }[];
    expect(logs.some((l) => l.action === 'employee.reveal' && l.entityId === lee.id)).toBe(true);
  });

  it('로그인 연결: 초대를 수락하면 같은 이메일의 사원과 연결되고, 직원은 남의 개인정보를 못 본다', async () => {
    const invited = await owner.post(`/api/hr/employees/${lee.id}/invite`).send({}).expect(201);
    expect(invited.body).toEqual({ result: 'invited', email: 'lee@hr.local' });
    const sent = app.get(MailService).outbox.at(-1)!;
    expect(sent.to).toBe('lee@hr.local');
    const token = /\/invite\/([\w-]+)/.exec(sent.text)![1]!;
    staff = await signupAgent(app, 'lee@hr.local', '이사원');
    await staff.post('/api/invitations/accept').send({ token }).expect(200);
    expect(await card(lee.id)).toMatchObject({ linked: true, user: { email: 'lee@hr.local' } });

    // 본인 카드는 다 보이고, 남의 카드는 연락처만
    expect(await card(lee.id, staff)).toMatchObject({ restricted: false, baseSalary: 3_000_000 });
    expect(await card(lead.id, staff)).toMatchObject({
      restricted: true,
      residentNoMasked: null,
      baseSalary: null,
      dependents: [],
    });
    await staff.get(`/api/hr/employees/${lee.id}/sensitive`).expect(403);
    await staff.post('/api/hr/employees').send({ name: '몰래', hireDate: today }).expect(403);
    await staff.get('/api/hr/org').expect(200);
    // 이미 연결된 사원은 다시 초대하지 않는다
    expect(
      (await owner.post(`/api/hr/employees/${lee.id}/invite`).send({}).expect(409)).body.code,
    ).toBe('ALREADY_LINKED');
    // 대표는 이미 구성원 → 바로 연결
    const ceo = (
      await owner
        .post('/api/hr/employees')
        .send({ name: '김대표', hireDate: '2019-01-01', email: 'owner@hr.local', title: '대표' })
        .expect(201)
    ).body as Employee;
    expect(
      (await owner.post(`/api/hr/employees/${ceo.id}/invite`).send({}).expect(201)).body,
    ).toEqual({ result: 'linked', email: 'owner@hr.local' });
    expect((await org()).unassigned.map((e) => e.name)).toEqual(['김대표']);
  });

  it('인사발령: 부서이동·휴직·복직·퇴사가 사원에 반영되고, 마지막 발령부터 되돌린다', async () => {
    let e = (
      await act(lee.id, { actionDate: today, kind: 'transfer', toDepartmentId: dept.SALES }).expect(
        201,
      )
    ).body as Employee;
    expect(e.department?.name).toBe('영업팀');
    expect(e.actions[0]).toMatchObject({
      kind: 'transfer',
      applied: true,
      fromDepartment: { name: '경영지원본부' },
      toDepartment: { name: '영업팀' },
    });
    // 앞선 날짜는 거부, 상태에 맞지 않는 발령도 거부
    expect(
      (await act(lee.id, { actionDate: '2026-01-01', kind: 'leave' }).expect(400)).body.code,
    ).toBe('ACTION_DATE_ORDER');
    expect((await act(lee.id, { actionDate: today, kind: 'return' }).expect(409)).body.code).toBe(
      'ACTION_NOT_ALLOWED',
    );
    e = (await act(lee.id, { actionDate: today, kind: 'leave', memo: '육아휴직' }).expect(201))
      .body;
    expect(e.status).toBe('on_leave');
    e = (await act(lee.id, { actionDate: today, kind: 'return' }).expect(201)).body;
    expect(e.status).toBe('active');

    // 미래 발령은 그날까지 반영하지 않는다
    e = (
      await act(lee.id, { actionDate: '2099-03-01', kind: 'promotion', toPosition: '대리' }).expect(
        201,
      )
    ).body;
    expect(e).toMatchObject({ position: '사원' });
    expect(e.actions[0]).toMatchObject({ kind: 'promotion', applied: false });
    // 마지막이 아닌 발령은 취소할 수 없다
    const transfer = e.actions.find((a) => a.kind === 'transfer')!;
    expect(
      (await owner.delete(`/api/hr/employees/${lee.id}/actions/${transfer.id}`).expect(409)).body
        .code,
    ).toBe('NOT_LAST_ACTION');
    // 그날이 되면(발령일을 과거로 당겨 흉내) 조회할 때 반영된다
    await ownerDb.execute(
      sql`update hr_actions set action_date = ${today} where id = ${e.actions[0]!.id}`,
    );
    expect(await card(lee.id)).toMatchObject({ position: '대리' });

    // 퇴사 → 상태·퇴사일, 부서장 자리 비움. 취소하면 되돌아온다
    e = (await act(lead.id, { actionDate: today, kind: 'resign' }).expect(201)).body;
    expect(e).toMatchObject({ status: 'resigned', resignDate: today });
    expect((await org()).departments.find((d) => d.name === '영업팀')?.head).toBeNull();
    e = (await owner.delete(`/api/hr/employees/${lead.id}/actions/${e.actions[0]!.id}`).expect(200))
      .body;
    expect(e).toMatchObject({ status: 'active', resignDate: null });
    // 입사 발령은 취소하지 않는다
    expect(
      (await owner.delete(`/api/hr/employees/${lead.id}/actions/${e.actions[0]!.id}`).expect(409))
        .body.code,
    ).toBe('HIRE_ACTION');

    // 인사발령 대장
    const book = (await owner.get('/api/hr/actions').query({ from: today, to: today }).expect(200))
      .body as { kind: string; employee: { name: string } }[];
    expect(book.map((a) => `${a.employee.name}:${a.kind}`)).toEqual([
      '이사원:promotion',
      '이사원:return',
      '이사원:leave',
      '이사원:transfer',
    ]);
  });

  it('재직 사원이 있는 부서는 사용중지할 수 없다, 회사 격리', async () => {
    expect(
      (await owner.patch(`/api/hr/departments/${dept.SALES}`).send({ isActive: false }).expect(409))
        .body.code,
    ).toBe('DEPARTMENT_NOT_EMPTY');
    expect((await other.get('/api/hr/employees').expect(200)).body).toEqual([]);
    await other.get(`/api/hr/employees/${lee.id}`).expect(404);
    await other.get(`/api/hr/employees/${lee.id}/sensitive`).expect(404);
    // 다른 회사의 부서로 발령할 수 없다
    const foreign = (
      await other.post('/api/hr/departments').send({ name: '남의 부서' }).expect(201)
    ).body.id;
    expect(
      (
        await act(lee.id, { actionDate: today, kind: 'transfer', toDepartmentId: foreign }).expect(
          400,
        )
      ).body.code,
    ).toBe('REFERENCE_NOT_FOUND');
  });
});
