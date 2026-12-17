import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

interface Brief {
  id: string;
  code: string;
  name: string;
}
interface ExplodedRow {
  item: Brief;
  level: number;
  qty: number;
  hasBom: boolean;
}

/** P4-01 다단계 BOM: 저장·순환 참조·서비스 품목·전개·역전개·권한·회사 격리 */
describe('다단계 BOM(P4-01)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let accountant: Agent;
  const item: Record<string, string> = {};
  let otherItem: string;

  const put = (agent: Agent, itemId: string | undefined, body: object) =>
    agent.put(`/api/production/boms/${itemId}`).send(body);
  const lines = (...list: [string, number, number?][]) =>
    list.map(([key, qty, lossRate]) => ({ componentItemId: item[key], qty, lossRate }));

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@bom.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@bom.local', '다른회사'));
    accountant = await inviteAndJoin(app, owner, 'acc@bom.local', 'accountant');
    const add = async (key: string, name: string, kind: string, unit = 'EA') => {
      item[key] = (await owner.post('/api/items').send({ name, kind, unit }).expect(201)).body.id;
    };
    await add('D', '사무용 책상', 'product');
    await add('T', '책상 상판', 'product');
    await add('L', '다리 세트', 'product', 'SET');
    await add('G', '책상 다리', 'product');
    await add('P', '합판', 'material', '㎡');
    await add('E', '에지밴드', 'material', 'M');
    await add('S', '강관', 'material', 'M');
    await add('B', '볼트', 'material');
    await add('X', '조립 용역', 'service');
    otherItem = (
      await other.post('/api/items').send({ name: '남의 자재', kind: 'material' }).expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('BOM 저장·조회: 기준 수량·로스율, 부품의 BOM 여부, 목록의 반제품 표시', async () => {
    // 아직 없으면 빈 BOM
    expect((await owner.get(`/api/production/boms/${item.D}`).expect(200)).body).toMatchObject({
      exists: false,
      baseQty: 1,
      lines: [],
    });
    await put(owner, item.G, { lines: lines(['S', 0.75, 2]) }).expect(200);
    await put(owner, item.L, { baseQty: 2, lines: lines(['G', 8], ['B', 8]) }).expect(200);
    await put(owner, item.T, {
      memo: '상판 1장',
      lines: lines(['P', 1.2, 10], ['E', 4.5]),
    }).expect(200);
    const desk = (
      await put(owner, item.D, { lines: lines(['T', 1], ['L', 1], ['B', 8, 5]) }).expect(200)
    ).body as {
      exists: boolean;
      lines: { component: Brief; qty: number; lossRate: number; hasBom: boolean }[];
    };
    expect(desk.exists).toBe(true);
    expect(desk.lines.map((l) => [l.component.name, l.qty, l.lossRate, l.hasBom])).toEqual([
      ['책상 상판', 1, 0, true],
      ['다리 세트', 1, 0, true],
      ['볼트', 8, 5, false],
    ]);

    const list = (await owner.get('/api/production/boms').expect(200)).body as {
      item: Brief;
      baseQty: number;
      lineCount: number;
      isComponent: boolean;
    }[];
    expect(list.map((r) => [r.item.name, r.baseQty, r.lineCount, r.isComponent])).toEqual([
      ['사무용 책상', 1, 3, false],
      ['책상 상판', 1, 2, true],
      ['다리 세트', 2, 2, true],
      ['책상 다리', 1, 1, true],
    ]);
  });

  it('3단계 전개: 단계별 소요량(로스율·기준 수량)과 품목별 합계', async () => {
    const r = (
      await owner.get(`/api/production/boms/${item.D}/explode`).query({ qty: 10 }).expect(200)
    ).body as { rows: ExplodedRow[]; totals: { item: Brief; qty: number; level: number }[] };
    expect(r.rows.map((n) => `${n.level}:${n.item.name}=${n.qty}`)).toEqual([
      '1:책상 상판=10',
      '2:합판=13.2',
      '2:에지밴드=45',
      '1:다리 세트=10',
      '2:책상 다리=40',
      '3:강관=30.6',
      '2:볼트=40',
      '1:볼트=84',
    ]);
    expect(r.totals.map((t) => `${t.level}:${t.item.name}=${t.qty}`)).toEqual([
      '1:책상 상판=10',
      '1:다리 세트=10',
      '2:합판=13.2',
      '2:에지밴드=45',
      '2:책상 다리=40',
      '2:볼트=124',
      '3:강관=30.6',
    ]);
    // 수량을 비우면 1개, 소수는 0.001 단위로 올린다
    const one = (await owner.get(`/api/production/boms/${item.L}/explode`).expect(200)).body as {
      totals: { item: Brief; qty: number }[];
    };
    expect(one.totals.map((t) => [t.item.name, t.qty])).toEqual([
      ['책상 다리', 4],
      ['볼트', 4],
      ['강관', 3.06],
    ]);
    await owner.get(`/api/production/boms/${item.D}/explode`).query({ qty: 0 }).expect(400);
    expect((await owner.get(`/api/production/boms/${item.S}/explode`).expect(404)).body.code).toBe(
      'BOM_NOT_FOUND',
    );
  });

  it('순환 참조·자기 자신·서비스 품목·중복 부품은 저장하지 않는다', async () => {
    // 강관 → 다리 세트 → 책상 다리 → 강관
    const cycle = (await put(owner, item.S, { lines: lines(['L', 1]) }).expect(409)).body;
    expect(cycle.code).toBe('BOM_CYCLE');
    expect(cycle.message).toBe('순환 참조가 생깁니다: 강관 → 다리 세트 → 책상 다리 → 강관');
    expect((await put(owner, item.B, { lines: lines(['B', 1]) }).expect(400)).body.code).toBe(
      'BOM_SELF',
    );
    expect((await put(owner, item.X, { lines: lines(['B', 1]) }).expect(400)).body.code).toBe(
      'BOM_SERVICE_ITEM',
    );
    expect((await put(owner, item.T, { lines: lines(['X', 1]) }).expect(400)).body.code).toBe(
      'BOM_SERVICE_ITEM',
    );
    expect(
      (await put(owner, item.T, { lines: lines(['P', 1], ['P', 2]) }).expect(400)).body.code,
    ).toBe('VALIDATION_ERROR');
    expect((await put(owner, item.T, { lines: lines(['P', 1, 100]) }).expect(400)).body.code).toBe(
      'VALIDATION_ERROR',
    );
    expect((await put(owner, item.T, { lines: [] }).expect(400)).body.code).toBe(
      'VALIDATION_ERROR',
    );
    // 실패한 저장은 아무것도 바꾸지 않는다
    expect(
      ((await owner.get(`/api/production/boms/${item.T}`).expect(200)).body as { lines: [] }).lines,
    ).toHaveLength(2);
    expect(
      ((await owner.get(`/api/production/boms/${item.S}`).expect(200)).body as { exists: boolean })
        .exists,
    ).toBe(false);
  });

  it('역전개: 강관 → 책상 다리 → 다리 세트 → 사무용 책상', async () => {
    const r = (await owner.get(`/api/production/boms/${item.S}/where-used`).expect(200)).body as {
      rows: { item: Brief; level: number; component: Brief; qty: number }[];
    };
    expect(r.rows.map((x) => `${x.level}:${x.item.name}(${x.component.name} ${x.qty})`)).toEqual([
      '1:책상 다리(강관 0.75)',
      '2:다리 세트(책상 다리 8)',
      '3:사무용 책상(다리 세트 1)',
    ]);
  });

  it('BOM 을 고치면 줄을 통째로 바꾸고, 지우면 상위 BOM 에서는 구매 자재가 된다', async () => {
    await put(owner, item.T, { lines: lines(['P', 1.5]) }).expect(200);
    await owner.delete(`/api/production/boms/${item.G}`).expect(204);
    await owner.delete(`/api/production/boms/${item.G}`).expect(404);
    const r = (
      await owner.get(`/api/production/boms/${item.D}/explode`).query({ qty: 2 }).expect(200)
    ).body as { totals: { item: Brief; qty: number; hasBom: boolean }[] };
    expect(r.totals.map((t) => `${t.item.name}=${t.qty}${t.hasBom ? '*' : ''}`)).toEqual([
      '책상 상판=2*',
      '다리 세트=2*',
      '합판=3',
      '책상 다리=8',
      '볼트=24.8',
    ]);
    // 부품으로 쓰이는 품목은 지울 수 없다
    expect((await owner.delete(`/api/items/${item.P}`).expect(409)).body.code).toBe('ITEM_IN_USE');
  });

  it('권한과 회사 격리: 회계 담당자는 조회만, 다른 회사 품목은 보이지 않는다', async () => {
    await accountant.get(`/api/production/boms/${item.D}`).expect(200);
    await put(accountant, item.D, { lines: lines(['T', 1]) }).expect(403);
    await other.get(`/api/production/boms/${item.D}`).expect(404);
    await put(other, item.D, { lines: [{ componentItemId: otherItem, qty: 1 }] }).expect(404);
    expect(
      (await put(owner, item.D, { lines: [{ componentItemId: otherItem, qty: 1 }] }).expect(404))
        .body.code,
    ).toBe('BOM_COMPONENT_NOT_FOUND');
    expect((await other.get('/api/production/boms').expect(200)).body).toEqual([]);
  });
});
