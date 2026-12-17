import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, todayInKorea } from '@wellbuddy/accounting-core';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

const today = todayInKorea();
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));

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

interface Step {
  id: string;
  stage: number;
  kind: 'approve' | 'agree' | 'cc';
  status: string;
  approver: { id: string; name: string };
}
interface Doc {
  id: string;
  docNo: string;
  status: string;
  amount: number;
  currentStage: number | null;
  steps: Step[];
  result: { entryId: string | null; note: string | null; error: string | null };
}
interface Journal {
  id: string;
  status: string;
  source: string;
  sourceRef: string | null;
  lines: { accountCode: string; debit: number; credit: number; departmentName: string | null }[];
}

/**
 * P5-14 단계 완료 기준(API)
 * 조직: 대표 김대표 ← 영업팀장 박팀장 ← 사원 이사원(영업팀), 회계 최회계
 * 전결 규정: 지출결의 100만 원 미만 → 팀장 전결, 이상 → 팀장 → 대표
 */
describe('P5 완료 기준: 지출결의 상신 → 결재선 자동 지정 → 2단계 승인 → 검토함·전표 초안', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let lead: Agent;
  let staff: Agent;
  let acct: Agent;
  const user: Record<string, string> = {};
  const acc: Record<string, string> = {};
  const card: Record<string, string> = {};
  let expenseForm: string;

  const doc = async (agent: Agent, id: string) =>
    (await agent.get(`/api/approval/docs/${id}`).expect(200)).body as Doc;
  const act = (agent: Agent, id: string, action: string, body: object = {}) =>
    agent.post(`/api/approval/docs/${id}/${action}`).send(body);
  const line = (d: Doc) =>
    d.steps.map((s) => `${s.stage}:${s.kind}:${s.approver.name}:${s.status}`).sort();
  const journals = async () =>
    (
      (await owner.get('/api/journals').query({ limit: 500 }).expect(200)).body as {
        items: Journal[];
      }
    ).items;

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@p5.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@p5.local', '다른회사'));
    lead = await inviteAndJoin(app, owner, 'park@p5.local', 'approver');
    staff = await inviteAndJoin(app, owner, 'lee@p5.local', 'employee');
    acct = await inviteAndJoin(app, owner, 'choi@p5.local', 'accountant');
    for (const m of (await owner.get('/api/hr/members').expect(200)).body as {
      userId: string;
      email: string;
    }[]) {
      user[m.email.split('@')[0]!] = m.userId;
    }
    const sales = (await owner.post('/api/hr/departments').send({ name: '영업팀' }).expect(201))
      .body.id as string;
    const hire = async (name: string, key: string, extra: object = {}) =>
      (
        await owner
          .post('/api/hr/employees')
          .send({ name, hireDate: '2024-03-04', userId: user[key], ...extra })
          .expect(201)
      ).body.id as string;
    await hire('김대표', 'owner', { title: '대표' });
    const park = await hire('박팀장', 'park', { departmentId: sales, title: '팀장' });
    await hire('이사원', 'lee', { departmentId: sales });
    await hire('최회계', 'choi');
    await owner.patch(`/api/hr/departments/${sales}`).send({ headEmployeeId: park }).expect(200);

    const forms = (await owner.get('/api/approval/forms').expect(200)).body as {
      id: string;
      kind: string;
    }[];
    expenseForm = forms.find((f) => f.kind === 'expense')!.id;
    const tpl = async (name: string, steps: object[]) =>
      (await owner.post('/api/approval/line-templates').send({ name, steps }).expect(201)).body
        .id as string;
    const solo = await tpl('팀장 전결', [{ stage: 1, kind: 'approve', assignee: 'dept_head' }]);
    const two = await tpl('팀장 → 대표', [
      { stage: 1, kind: 'approve', assignee: 'dept_head' },
      { stage: 2, kind: 'approve', assignee: 'owner' },
    ]);
    await owner
      .post('/api/approval/rules')
      .send({ formId: expenseForm, maxAmount: 1_000_000, templateId: solo })
      .expect(201);
    await owner
      .post('/api/approval/rules')
      .send({ formId: expenseForm, minAmount: 1_000_000, templateId: two })
      .expect(201);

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
    await owner
      .post('/api/evidence/uploads/commit')
      .field('options', JSON.stringify({ kind: 'card', sourceId: cardId }))
      .attach(
        'file',
        csv([
          ['승인일자', '승인시간', '가맹점명', '업종', '승인금액', '승인번호', '승인구분'],
          [
            addDays(today, -2),
            '19:00',
            '한우명가 강남점',
            '일반음식점',
            '"880,000"',
            '40010001',
            '승인',
          ],
        ]),
        'card.csv',
      )
      .expect(200);
    for (const c of (await owner.get('/api/evidence/card-transactions').expect(200)).body as {
      id: string;
      merchantName: string;
    }[]) {
      card[c.merchantName] = c.id;
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('사원 지출결의(카드 + 개인 지출, 100만 원 이상) → 팀장 → 대표 → 검토함 추천·작성중 전표 금액', async () => {
    const created = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: expenseForm,
          title: '거래처 접대·출장',
          content: {
            lines: [
              {
                date: addDays(today, -2),
                description: '한우명가 거래처 접대',
                accountId: acc['813'],
                amount: 880_000,
                evidence: { kind: 'card', id: card['한우명가 강남점'] },
              },
              {
                date: addDays(today, -1),
                description: 'KTX 부산 왕복',
                accountId: acc['812'],
                amount: 119_600,
              },
              {
                date: addDays(today, -1),
                description: '부산 숙박',
                accountId: acc['812'],
                amount: 88_000,
              },
            ],
          },
          submit: true,
        })
        .expect(201)
    ).body as Doc;
    // 결재선 자동 지정: 107만 7,600원 → 팀장 → 대표
    expect(created.amount).toBe(1_087_600);
    expect(line(created)).toEqual(['1:approve:박팀장:pending', '2:approve:김대표:waiting']);

    // 차례가 아닌 사람은 결재할 수 없고, 다른 회사는 볼 수 없다
    expect((await act(owner, created.id, 'approve').expect(409)).body.code).toBe('NOT_YOUR_TURN');
    await other.get(`/api/approval/docs/${created.id}`).expect(404);
    await act(staff, created.id, 'approve').expect(409);

    await act(lead, created.id, 'approve', { comment: '확인' }).expect(200);
    const mid = await doc(staff, created.id);
    expect(mid).toMatchObject({ status: 'in_progress', currentStage: 2 });
    // 결재 중에는 아무것도 만들지 않는다
    expect((await journals()).filter((j) => j.sourceRef === created.id)).toEqual([]);

    const done = (await act(owner, created.id, 'approve').expect(200)).body as Doc;
    expect(done.status).toBe('approved');
    expect(done.result.error).toBeNull();
    // 카드 줄 → 검토함 추천(접대비·영업팀·근거)
    const review = (await acct.get('/api/auto-journal/review').expect(200)).body as {
      evidenceId: string;
      accountCode: string | null;
      method: string;
      reason: string | null;
    }[];
    expect(review.find((r) => r.evidenceId === card['한우명가 강남점'])).toMatchObject({
      accountCode: '813',
      method: 'manual',
      reason: `지출결의 ${done.docNo} 승인`,
    });
    // 개인 지출 줄 → 작성중 전표 (차) 812 119,600 + 88,000 (영업팀) / (대) 253 207,600
    const [entry] = (await journals()).filter((j) => j.sourceRef === created.id);
    expect(entry).toMatchObject({ id: done.result.entryId, status: 'draft', source: 'approval' });
    expect(entry!.lines.map((l) => [l.accountCode, l.debit, l.credit, l.departmentName])).toEqual([
      ['812', 119_600, 0, '영업팀'],
      ['812', 88_000, 0, '영업팀'],
      ['253', 0, 207_600, null],
    ]);
    // 다시 처리할 일은 없다(결과는 한 번만)
    expect((await act(staff, created.id, 'reprocess').expect(409)).body.code).toBe(
      'NOTHING_TO_PROCESS',
    );

    // 100만 원 미만은 팀장 전결
    const small = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: expenseForm,
          title: '문구',
          content: { lines: [{ date: today, description: '복사 용지', amount: 30_000 }] },
          submit: true,
        })
        .expect(201)
    ).body as Doc;
    expect(line(small)).toEqual(['1:approve:박팀장:pending']);
    expect((await act(lead, small.id, 'approve').expect(200)).body.status).toBe('approved');
  });

  it('병렬 합의·참조·반려·회수·대결이 한 문서 흐름에서 맞물린다', async () => {
    // 직접 정한 결재선: 1단계 팀장 결재 + 회계 합의(병렬), 대표 참조, 2단계 대표 결재
    const draft = (manual: object[]) =>
      staff
        .post('/api/approval/docs')
        .send({
          formId: expenseForm,
          title: '세미나 등록비',
          content: { lines: [{ date: today, description: '세미나', amount: 200_000 }] },
          line: manual,
          submit: true,
        })
        .expect(201)
        .then((r) => r.body as Doc);
    const manual = [
      { stage: 1, kind: 'approve', userId: user.park },
      { stage: 1, kind: 'agree', userId: user.choi },
      { stage: 1, kind: 'cc', userId: user.owner },
      { stage: 2, kind: 'approve', userId: user.owner },
    ];
    const d = await draft(manual);
    // 같은 사람(대표)은 마지막 단계 한 번만
    expect(line(d)).toEqual([
      '1:agree:최회계:pending',
      '1:approve:박팀장:pending',
      '2:approve:김대표:waiting',
    ]);
    await act(acct, d.id, 'approve').expect(200);
    expect((await doc(staff, d.id)).currentStage).toBe(1); // 팀장이 아직
    // 반려하면 남은 단계는 건너뛰고 기안자에게 알림
    await act(lead, d.id, 'reject', { comment: '금액 재확인' }).expect(200);
    const rejected = await doc(staff, d.id);
    expect(rejected.status).toBe('rejected');
    expect(line(rejected)).toEqual([
      '1:agree:최회계:approved',
      '1:approve:박팀장:rejected',
      '2:approve:김대표:skipped',
    ]);

    // 한 사람이 결재와 참조에 함께 있으면 결재로 한 번만
    const both = await draft([
      { stage: 1, kind: 'approve', userId: user.park },
      { stage: 1, kind: 'cc', userId: user.park },
    ]);
    expect(line(both)).toEqual(['1:approve:박팀장:pending']);
    await act(staff, both.id, 'withdraw').expect(200);

    // 회수: 아무도 처리하기 전에만
    const again = await draft(manual);
    expect((await act(staff, again.id, 'withdraw').expect(200)).body.status).toBe('withdrawn');
    const third = await draft(manual);
    await act(acct, third.id, 'approve').expect(200);
    expect((await act(staff, third.id, 'withdraw').expect(409)).body.code).toBe('ALREADY_ACTED');

    // 대결: 팀장이 오늘 부재 → 회계가 대신 결재(대결 표시)
    await lead
      .post('/api/approval/delegations')
      .send({ delegateUserId: user.choi, startDate: today, endDate: today })
      .expect(201);
    await act(acct, third.id, 'approve').expect(200);
    const delegated = await doc(staff, third.id);
    expect(delegated.currentStage).toBe(2);
    expect(delegated.steps.find((s) => s.approver.name === '박팀장')).toMatchObject({
      status: 'approved',
      delegated: true,
    });
  });

  for (const seed of [5, 2026, 31337]) {
    it(`무작위 결재 시나리오(시드 ${seed}): 차례 단계는 하나, 상태 일치, 결과는 정확히 한 번`, async () => {
      const rand = mulberry32(seed);
      const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
      const agents: Record<string, Agent> = {
        [user.owner!]: owner,
        [user.park!]: lead,
        [user.lee!]: staff,
        [user.choi!]: acct,
      };
      const ids = Object.keys(agents);
      const finished: Doc[] = [];

      /** 문서 상태와 단계 상태가 맞는지 */
      const check = (d: Doc) => {
        const deciders = d.steps.filter((s) => s.kind !== 'cc');
        const pending = deciders.filter((s) => s.status === 'pending');
        if (d.status === 'in_progress') {
          expect(new Set(pending.map((s) => s.stage))).toEqual(new Set([d.currentStage]));
          for (const s of deciders) {
            if (s.stage < d.currentStage!) expect(s.status).toBe('approved');
            if (s.stage > d.currentStage!) expect(s.status).toBe('waiting');
          }
        } else {
          expect(d.currentStage).toBeNull();
          expect(pending).toEqual([]);
        }
        if (d.status === 'approved') {
          expect(deciders.every((s) => s.status === 'approved')).toBe(true);
          expect(d.steps.filter((s) => s.kind === 'cc').every((s) => s.status === 'done')).toBe(
            true,
          );
        }
        if (d.status === 'rejected') {
          expect(deciders.filter((s) => s.status === 'rejected')).toHaveLength(1);
          expect(d.steps.some((s) => s.status === 'waiting')).toBe(false);
        }
        if (d.status === 'withdrawn') expect(d.steps).toEqual([]);
      };

      for (let n = 0; n < 8; n++) {
        const drafterId = pick([user.lee!, user.choi!, user.park!]);
        const drafter = agents[drafterId]!;
        const others = ids.filter((u) => u !== drafterId);
        const stages = 1 + Math.floor(rand() * 3);
        const manual: { stage: number; kind: string; userId: string }[] = [];
        for (let st = 1; st <= stages; st++) {
          const count = 1 + Math.floor(rand() * 2);
          for (let k = 0; k < count; k++) {
            manual.push({
              stage: st,
              kind: k === 0 ? 'approve' : pick(['agree', 'cc']),
              userId: pick(others),
            });
          }
        }
        const amount = 10_000 * (1 + Math.floor(rand() * 200));
        let d = (
          await drafter
            .post('/api/approval/docs')
            .send({
              formId: expenseForm,
              title: `무작위 ${seed}-${n}`,
              content: { lines: [{ date: today, description: `비용 ${n}`, amount }] },
              line: manual,
              submit: true,
            })
            .expect(201)
        ).body as Doc;
        check(d);
        if (rand() < 0.15) {
          d = (await act(drafter, d.id, 'withdraw').expect(200)).body as Doc;
          check(d);
        }
        let guard = 0;
        while (d.status === 'in_progress' && guard++ < 20) {
          const step = pick(d.steps.filter((s) => s.status === 'pending'));
          // 차례가 아닌 사람이 시도하면 막히고 상태는 그대로
          const outsider = ids.find(
            (u) => !d.steps.some((s) => s.status === 'pending' && s.approver.id === u),
          );
          if (outsider && rand() < 0.3) {
            await act(agents[outsider]!, d.id, 'approve').expect(409);
            expect((await doc(owner, d.id)).steps).toEqual(d.steps);
          }
          const reject = rand() < 0.15;
          d = (
            await act(agents[step.approver.id]!, d.id, reject ? 'reject' : 'approve', {
              comment: reject ? '반려' : null,
            }).expect(200)
          ).body as Doc;
          check(d);
        }
        expect(d.status).not.toBe('in_progress');
        finished.push(d);
      }

      // 결과(작성중 전표)는 승인된 문서마다 정확히 한 번, 나머지는 없음
      const bySource = new Map<string, Journal[]>();
      for (const j of await journals()) {
        if (j.source === 'approval' && j.sourceRef) {
          bySource.set(j.sourceRef, [...(bySource.get(j.sourceRef) ?? []), j]);
        }
      }
      for (const d of finished) {
        const made = bySource.get(d.id) ?? [];
        if (d.status === 'approved') {
          expect(made).toHaveLength(1);
          expect(made[0]!.id).toBe(d.result.entryId);
          expect(made[0]!.lines.at(-1)).toMatchObject({ accountCode: '253', credit: d.amount });
        } else {
          expect(made).toEqual([]);
        }
      }
      expect(finished.some((d) => d.status === 'approved')).toBe(true);
    });
  }
});
