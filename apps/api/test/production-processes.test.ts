import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, ownerWithCompany } from './helpers.js';

interface Process {
  id: string;
  code: string;
  name: string;
  kind: string;
  partner: { name: string } | null;
}
interface Step {
  id: string;
  name: string;
  partnerName: string | null;
  status: string;
  goodQty: number;
  defectQty: number;
  defectRate: number;
  startedOn: string | null;
  finishedOn: string | null;
  logs: { id: string; goodQty: number }[];
}
interface WorkOrder {
  id: string;
  steps: Step[];
}

/** P4-07 공정별 진행관리: 공정 마스터, 품목 라우팅, 작업지시 공정, 공정 실적과 앞 공정 제한, 진행 보드 */
describe('공정별 진행관리(P4-07)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  const proc: Record<string, Process> = {};
  let top: string;
  let wo: WorkOrder;

  const log = (stepId: string, body: object) =>
    owner.post(`/api/production/work-orders/${wo.id}/steps/${stepId}/logs`).send(body);
  const steps = (w: WorkOrder) =>
    w.steps.map((s) => `${s.name}:${s.status}:${s.goodQty}/${s.defectQty}`);

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@proc.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@proc.local', '다른회사'));
    top = (await owner.post('/api/items').send({ name: '책상 상판', kind: 'product' }).expect(201))
      .body.id;
    const ply = (
      await owner.post('/api/items').send({ name: '합판', kind: 'material' }).expect(201)
    ).body.id;
    await owner
      .put(`/api/production/boms/${top}`)
      .send({ lines: [{ componentItemId: ply, qty: 1 }] })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
  });

  it('공정 마스터: 코드 자동 부여(P01 …), 외주 공정의 기본 외주처, 코드 중복 거부', async () => {
    const painter = (
      await owner.post('/api/partners').send({ name: '한빛도장', kind: 'supplier' }).expect(201)
    ).body.id;
    const add = async (key: string, body: object) => {
      proc[key] = (await owner.post('/api/production/processes').send(body).expect(201))
        .body as Process;
    };
    await add('cut', { name: '재단' });
    await add('build', { name: '조립' });
    await add('paint', { name: '도장', kind: 'outsourced', partnerId: painter });
    await add('pack', { code: 'PK', name: '포장' });
    expect(
      Object.values(proc).map((p) => [p.code, p.name, p.kind, p.partner?.name ?? null]),
    ).toEqual([
      ['P01', '재단', 'internal', null],
      ['P02', '조립', 'internal', null],
      ['P03', '도장', 'outsourced', '한빛도장'],
      ['PK', '포장', 'internal', null],
    ]);
    expect(
      (await owner.post('/api/production/processes').send({ code: 'PK', name: '검사' }).expect(409))
        .body.code,
    ).toBe('PROCESS_CODE_TAKEN');
    await owner.post('/api/production/processes').send({ name: '' }).expect(400);
    // 쓰지 않은 공정은 지울 수 있다
    await owner.delete(`/api/production/processes/${proc.pack!.id}`).expect(204);
  });

  it('품목 라우팅: 공정 순서 저장·조회, 같은 공정 두 번은 거부', async () => {
    const saved = (
      await owner
        .put(`/api/production/routings/${top}`)
        .send({
          steps: [
            { processId: proc.cut!.id },
            { processId: proc.build!.id, memo: '본드 건조 2시간' },
            { processId: proc.paint!.id },
          ],
        })
        .expect(200)
    ).body as { steps: { seq: number; process: { name: string }; memo: string | null }[] };
    expect(saved.steps.map((s) => [s.seq, s.process.name, s.memo])).toEqual([
      [1, '재단', null],
      [2, '조립', '본드 건조 2시간'],
      [3, '도장', null],
    ]);
    await owner
      .put(`/api/production/routings/${top}`)
      .send({ steps: [{ processId: proc.cut!.id }, { processId: proc.cut!.id }] })
      .expect(400);
    // 라우팅에 쓰인 공정은 지울 수 없다
    expect(
      (await owner.delete(`/api/production/processes/${proc.cut!.id}`).expect(409)).body.code,
    ).toBe('PROCESS_IN_USE');
  });

  it('작업지시 공정: 라우팅을 복사하고, 양품 누계는 앞 공정을 넘을 수 없다', async () => {
    wo = (
      await owner
        .post('/api/production/work-orders')
        .send({ itemId: top, qty: 10, startDate: '2026-11-03' })
        .expect(201)
    ).body as WorkOrder;
    expect(steps(wo)).toEqual(['재단:pending:0/0', '조립:pending:0/0', '도장:pending:0/0']);
    expect(wo.steps[2]!.partnerName).toBe('한빛도장');
    const [cut, build, paint] = wo.steps.map((s) => s.id) as [string, string, string];

    wo = (await log(cut, { logDate: '2026-11-03', goodQty: 10, defectQty: 1 }).expect(201))
      .body as WorkOrder;
    expect(wo.steps[0]).toMatchObject({
      status: 'done',
      defectRate: 9.1,
      startedOn: '2026-11-03',
      finishedOn: '2026-11-03',
    });
    wo = (await log(build, { logDate: '2026-11-04', goodQty: 6, worker: '김조립' }).expect(201))
      .body as WorkOrder;
    expect((await log(build, { logDate: '2026-11-05', goodQty: 5 }).expect(409)).body.message).toBe(
      '앞 공정(재단) 양품 10개보다 많이 진행할 수 없습니다.',
    );
    expect((await log(paint, { logDate: '2026-11-05', goodQty: 7 }).expect(409)).body.code).toBe(
      'PROCESS_QTY_EXCEEDED',
    );
    wo = (await log(paint, { logDate: '2026-11-06', goodQty: 6 }).expect(201)).body as WorkOrder;
    expect(steps(wo)).toEqual(['재단:done:10/1', '조립:in_progress:6/0', '도장:in_progress:6/0']);
    await log(paint, { logDate: '2026-11-06', goodQty: 0, defectQty: 0 }).expect(400);
  });

  it('실적 지우기: 다음 공정이 더 진행했으면 거부, 지우면 누계·상태를 다시 계산', async () => {
    const buildLog = wo.steps[1]!.logs[0]!.id;
    expect(
      (await owner.delete(`/api/production/work-orders/${wo.id}/step-logs/${buildLog}`).expect(409))
        .body.message,
    ).toBe('다음 공정(도장)이 이미 6개를 진행했습니다. 그 실적부터 지워 주세요.');
    const paintLog = wo.steps[2]!.logs[0]!.id;
    await owner.delete(`/api/production/work-orders/${wo.id}/step-logs/${paintLog}`).expect(200);
    wo = (
      await owner.delete(`/api/production/work-orders/${wo.id}/step-logs/${buildLog}`).expect(200)
    ).body as WorkOrder;
    expect(steps(wo)).toEqual(['재단:done:10/1', '조립:pending:0/0', '도장:pending:0/0']);
    // 다시 진행하고, 덜 만든 공정을 직접 완료로 바꾼다
    await log(wo.steps[1]!.id, { logDate: '2026-11-07', goodQty: 9, defectQty: 1 }).expect(201);
    wo = (
      await owner
        .patch(`/api/production/work-orders/${wo.id}/steps/${wo.steps[1]!.id}`)
        .send({ status: 'done' })
        .expect(200)
    ).body as WorkOrder;
    expect(wo.steps[1]).toMatchObject({ status: 'done', finishedOn: '2026-11-07' });
  });

  it('진행 보드: 진행 중인 지시와 공정별 상태, 완료한 지시에는 실적을 넣지 않는다', async () => {
    const board = (await owner.get('/api/production/work-orders/board').expect(200)).body as {
      id: string;
      steps: { name: string; status: string; goodQty: number }[];
    }[];
    expect(board).toHaveLength(1);
    expect(board[0]!.steps.map((s) => `${s.name}:${s.status}:${s.goodQty}`)).toEqual([
      '재단:done:10',
      '조립:done:9',
      '도장:pending:0',
    ]);
    // 생산입고로 완료하면 보드에서 빠지고, 더는 공정 실적을 넣지 않는다
    await owner
      .post(`/api/production/work-orders/${wo.id}/receipts`)
      .send({ docDate: '2026-11-08', qty: 9, backflush: false, complete: true })
      .expect(201);
    expect((await owner.get('/api/production/work-orders/board').expect(200)).body).toEqual([]);
    expect(
      (await log(wo.steps[2]!.id, { logDate: '2026-11-09', goodQty: 1 }).expect(409)).body.code,
    ).toBe('WORK_ORDER_CLOSED');
  });

  it('다른 회사는 공정·라우팅·작업지시 공정을 볼 수 없다', async () => {
    expect((await other.get('/api/production/processes').expect(200)).body).toEqual([]);
    await other.get(`/api/production/routings/${top}`).expect(404);
    await other
      .post(`/api/production/work-orders/${wo.id}/steps/${wo.steps[0]!.id}/logs`)
      .send({ logDate: '2026-11-03', goodQty: 1 })
      .expect(404);
  });
});
