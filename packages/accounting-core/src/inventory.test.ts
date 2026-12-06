import { describe, expect, it } from 'vitest';
import { MoneyError } from './money.js';
import {
  costMoves,
  lineSupply,
  serialDuplicates,
  type StockMove,
  sortMoves,
  stockShortages,
  toMilli,
} from './inventory.js';

let seq = 0;
const move = (
  date: string,
  qty: number,
  costing: StockMove['costing'],
  amount?: number,
  extra: Partial<StockMove> = {},
): StockMove => ({
  id: `m${++seq}`,
  itemId: 'A',
  warehouseId: 'W1',
  date,
  seq,
  qty,
  costing,
  amount,
  ...extra,
});

describe('수량·공급가액', () => {
  it('수량은 1/1000 정수로 바꿔 부동소수 오차 없이 계산한다', () => {
    expect(toMilli(0.1 + 0.2)).toBe(300);
    expect(lineSupply(3, 1_000)).toBe(3_000);
    expect(lineSupply(1.5, 999)).toBe(1_498); // 1,498.5 → 원 미만 절사
    expect(lineSupply(0.001, 1_000_000)).toBe(1_000);
    // 큰 수도 정확히: 999,999.999 × 9,999,999 = 9,999,998,990,000.001
    expect(lineSupply(999_999.999, 9_999_999)).toBe(9_999_998_990_000);
    // 원 단위로 다룰 수 있는 범위를 넘으면 거부
    expect(() => lineSupply(999_999_999_999, 99_999_999)).toThrow();
  });

  it('수량 0·음수, 단가 음수·소수는 거부한다', () => {
    expect(() => lineSupply(0, 100)).toThrow();
    expect(() => lineSupply(-1, 100)).toThrow();
    expect(() => lineSupply(1, -100)).toThrow();
    expect(() => lineSupply(1, 10.5)).toThrow();
  });
});

describe('이동평균', () => {
  it('입고 금액으로 평단을 만들고, 출고는 평단으로, 전량 출고는 남은 금액 전부', () => {
    const moves = [
      move('2026-10-01', 10, 'fixed', 10_000), // 평단 1,000
      move('2026-10-02', 5, 'fixed', 6_000), // 15개 16,000 → 평단 1,066.67
      move('2026-10-03', -4, 'average'), // 4 × 16,000/15 = 4,266.67 → 4,267
      move('2026-10-04', -11, 'average'), // 남은 11개 전부 = 11,733
    ];
    const { amounts, balances } = costMoves(moves);
    expect(moves.map((m) => amounts.get(m.id))).toEqual([10_000, 6_000, -4_267, -11_733]);
    expect(balances.get('A')).toEqual({ qty: 0, value: 0 });
  });

  it('같은 날에는 들어온 것을 먼저 처리한다(나중에 입력한 입고도 먼저)', () => {
    const out = move('2026-10-05', -2, 'average');
    const inn = move('2026-10-05', 2, 'fixed', 3_000);
    expect(sortMoves([out, inn]).map((m) => m.id)).toEqual([inn.id, out.id]);
    const { amounts } = costMoves([out, inn]);
    expect(amounts.get(out.id)).toBe(-3_000);
    expect(stockShortages([out, inn])).toEqual([]);
  });

  it('평균 단가로 들어오는 반품은 지금 평단(재고가 없으면 마지막 평단)', () => {
    const moves = [
      move('2026-10-01', 4, 'fixed', 10_000), // 평단 2,500
      move('2026-10-02', -4, 'average'), // -10,000, 재고 0
      move('2026-10-03', 1, 'average'), // 반품: 마지막 평단 2,500
    ];
    const { amounts, balances } = costMoves(moves);
    expect(amounts.get(moves[2]!.id)).toBe(2_500);
    expect(balances.get('A')).toEqual({ qty: 1, value: 2_500 });
  });

  it('창고 이동(none)은 금액이 없고 품목 원가를 바꾸지 않는다', () => {
    const moves = [
      move('2026-10-01', 3, 'fixed', 3_000),
      move('2026-10-02', -1, 'none', undefined, { warehouseId: 'W1' }),
      move('2026-10-02', 1, 'none', undefined, { warehouseId: 'W2' }),
      move('2026-10-03', -1, 'average', undefined, { warehouseId: 'W2' }),
    ];
    const { amounts, balances } = costMoves(moves);
    expect(amounts.get(moves[1]!.id)).toBe(0);
    expect(amounts.get(moves[3]!.id)).toBe(-1_000);
    expect(balances.get('A')).toEqual({ qty: 2, value: 2_000 });
  });

  it('불변식: 이동 금액의 합 = 기말 금액, 소수 수량도 끝전 없이 0으로 끝난다', () => {
    // 무작위 입출고(재고가 음수가 되지 않게)
    let rnd = 7;
    const next = () => (rnd = (rnd * 48_271) % 2_147_483_647) / 2_147_483_647;
    const moves: StockMove[] = [];
    let qty = 0;
    for (let i = 0; i < 300; i++) {
      const date = `2026-${String(1 + Math.floor(i / 30)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`;
      if (qty < 1 || next() < 0.5) {
        const q = Math.round((1 + next() * 20) * 1000) / 1000;
        moves.push(move(date, q, 'fixed', Math.floor(q * (900 + next() * 300))));
        qty = Math.round((qty + q) * 1000) / 1000;
      } else {
        const q = Math.min(qty, Math.round((0.1 + next() * 10) * 1000) / 1000);
        moves.push(move(date, -q, 'average'));
        qty = Math.round((qty - q) * 1000) / 1000;
      }
    }
    moves.push(move('2026-12-31', -qty, 'average'));
    const { amounts, balances } = costMoves(moves);
    const total = [...amounts.values()].reduce((s, v) => s + v, 0);
    expect(balances.get('A')).toEqual({ qty: 0, value: 0 });
    expect(total).toBe(0);
    expect([...amounts.values()].every(Number.isInteger)).toBe(true);
  });

  it('품목마다 따로 계산한다', () => {
    const moves = [
      move('2026-10-01', 1, 'fixed', 1_000, { itemId: 'A' }),
      move('2026-10-01', 1, 'fixed', 5_000, { itemId: 'B' }),
      move('2026-10-02', -1, 'average', undefined, { itemId: 'B' }),
    ];
    const { amounts } = costMoves(moves);
    expect(amounts.get(moves[2]!.id)).toBe(-5_000);
  });
});

describe('재고 부족', () => {
  it('품목·창고별로 처음 부족해지는 날과 수량을 찾는다', () => {
    const moves = [
      move('2026-10-01', 5, 'fixed', 5_000, { warehouseId: 'W1' }),
      move('2026-10-02', -3, 'average', undefined, { warehouseId: 'W2' }),
      move('2026-10-03', -6, 'average', undefined, { warehouseId: 'W1' }),
    ];
    expect(stockShortages(moves)).toEqual([
      { itemId: 'A', warehouseId: 'W2', lotNo: null, date: '2026-10-02', short: 3 },
      { itemId: 'A', warehouseId: 'W1', lotNo: null, date: '2026-10-03', short: 1 },
    ]);
  });

  it('소급 출고가 이후 재고를 마이너스로 만들면 찾는다', () => {
    const moves = [
      move('2026-10-01', 2, 'fixed', 2_000),
      move('2026-10-05', -2, 'average'),
      move('2026-10-03', -1, 'average'), // 나중에 입력한 소급 출고
    ];
    expect(stockShortages(moves)).toEqual([
      { itemId: 'A', warehouseId: 'W1', lotNo: null, date: '2026-10-05', short: 1 },
    ]);
  });

  it('LOT 별로도 따진다', () => {
    const moves = [
      move('2026-10-01', 2, 'fixed', 2_000, { lotNo: 'L1' }),
      move('2026-10-02', -1, 'average', undefined, { lotNo: 'L2' }),
    ];
    expect(stockShortages(moves)).toEqual([]);
    expect(stockShortages(moves, { byLot: true })).toEqual([
      { itemId: 'A', warehouseId: 'W1', lotNo: 'L2', date: '2026-10-02', short: 1 },
    ]);
  });
});

describe('시리얼 중복', () => {
  const sn = (date: string, qty: number, lotNo: string, extra: Partial<StockMove> = {}) =>
    move(date, qty, qty > 0 ? 'fixed' : 'average', qty > 0 ? 1000 : undefined, { lotNo, ...extra });

  it('같은 시리얼이 회사 전체에 2개가 되는 날을 찾는다(창고가 달라도)', () => {
    expect(
      serialDuplicates([
        sn('2026-10-01', 1, 'SN1'),
        sn('2026-10-02', 1, 'SN2'),
        sn('2026-10-03', 1, 'SN1', { warehouseId: 'W2' }),
      ]),
    ).toEqual([{ itemId: 'A', lotNo: 'SN1', date: '2026-10-03' }]);
  });

  it('나갔다가 다시 들어오면(반품) 중복이 아니고, 같은 날 판매·반품도 하루 끝에서 본다', () => {
    expect(
      serialDuplicates([
        sn('2026-10-01', 1, 'SN1'),
        sn('2026-10-02', -1, 'SN1'),
        sn('2026-10-05', 1, 'SN1'),
        sn('2026-10-06', -1, 'SN1'),
        sn('2026-10-06', 1, 'SN1'),
      ]),
    ).toEqual([]);
  });

  it('창고 이동은 회사 전체 수량을 바꾸지 않으므로 보지 않는다', () => {
    expect(
      serialDuplicates([
        sn('2026-10-01', 1, 'SN1'),
        move('2026-10-02', -1, 'none', undefined, { lotNo: 'SN1' }),
        move('2026-10-02', 1, 'none', undefined, { lotNo: 'SN1', warehouseId: 'W2' }),
      ]),
    ).toEqual([]);
  });
});

describe('생산 묶음(작업지시) 원가', () => {
  const wo = (id: string, qty: number, closed = false) => ({ id, qty, closed });
  const at = (
    itemId: string,
    date: string,
    qty: number,
    costing: StockMove['costing'],
    extra: Partial<StockMove> = {},
  ) => move(date, qty, costing, extra.amount, { itemId, ...extra });

  it('자재 출고는 재공품이 되고, 생산입고는 남은 지시 수량에 비례해 가져간다(다 채우면 전부)', () => {
    const g = wo('WO1', 4);
    const buy = at('M', '2026-11-01', 10, 'fixed', { amount: 10_000 });
    const issue = at('M', '2026-11-02', -6, 'average', { group: g, docId: 'I1' });
    const r1 = at('P', '2026-11-03', 1, 'derived', { group: g, docId: 'R1' });
    const r2 = at('P', '2026-11-04', 3, 'derived', { group: g, docId: 'R2' });
    const { amounts, balances, groups } = costMoves([buy, issue, r1, r2]);
    expect(amounts.get(issue.id)).toBe(-6000);
    // 6,000 × 1 ÷ 4
    expect(amounts.get(r1.id)).toBe(1500);
    // 남은 3 을 다 채움 → 남은 재공품 4,500 전부
    expect(amounts.get(r2.id)).toBe(4500);
    expect(balances.get('P')).toEqual({ qty: 4, value: 6000 });
    expect(groups.get('WO1')).toBe(0);
  });

  it('덜 만들고 완료한 지시는 마지막 입고가 재공품을 모두 가져가고, 진행 중이면 재공품이 남는다', () => {
    const run = (closed: boolean) => {
      const g = wo('WO1', 10, closed);
      const buy = at('M', '2026-11-01', 10, 'fixed', { amount: 10_000 });
      const issue = at('M', '2026-11-02', -10, 'average', { group: g, docId: 'I1' });
      const r1 = at('P', '2026-11-03', 6, 'derived', { group: g, docId: 'R1' });
      return { r: costMoves([buy, issue, r1]), r1 };
    };
    const open = run(false);
    expect(open.r.amounts.get(open.r1.id)).toBe(6000);
    expect(open.r.groups.get('WO1')).toBe(4000);
    const closed = run(true);
    expect(closed.r.amounts.get(closed.r1.id)).toBe(10_000);
    expect(closed.r.groups.get('WO1')).toBe(0);
  });

  it('자동 소모(입고 때 그만큼만 자재를 씀)는 이번 입고가 재공품을 모두 가져간다', () => {
    // 4대 지시, 자재 A 8개(대당 2): 2대 입고 때 A 4개만 소모
    const g = { ...wo('WO1', 4), materials: new Map([['A', 8]]) };
    const buy = at('A', '2026-11-01', 8, 'fixed', { amount: 8000 });
    const use1 = at('A', '2026-11-02', -4, 'average', { group: g, docId: 'R1' });
    const r1 = at('P', '2026-11-02', 2, 'derived', { group: g, docId: 'R1' });
    const use2 = at('A', '2026-11-03', -4, 'average', { group: g, docId: 'R2' });
    const r2 = at('P', '2026-11-03', 2, 'derived', { group: g, docId: 'R2' });
    const { amounts, groups } = costMoves([buy, use1, r1, use2, r2]);
    expect(amounts.get(r1.id)).toBe(4000);
    expect(amounts.get(r2.id)).toBe(4000);
    expect(groups.get('WO1')).toBe(0);
  });

  it('자재를 절반만 미리 꺼냈으면 그 분량(5대)에 비례해 가져간다', () => {
    // 10대 지시, 자재 A 20개·B 40개: A 10개·B 20개(5대분)를 꺼낸 뒤 3대 입고
    const g = {
      ...wo('WO1', 10),
      materials: new Map([
        ['A', 20],
        ['B', 40],
      ]),
    };
    const buyA = at('A', '2026-11-01', 20, 'fixed', { amount: 20_000 });
    const buyB = at('B', '2026-11-01', 40, 'fixed', { amount: 4000 });
    const useA = at('A', '2026-11-02', -10, 'average', { group: g, docId: 'I1' });
    const useB = at('B', '2026-11-02', -20, 'average', { group: g, docId: 'I1' });
    const r1 = at('P', '2026-11-03', 3, 'derived', { group: g, docId: 'R1' });
    const { amounts, groups } = costMoves([buyA, buyB, useA, useB, r1]);
    // 재공품 12,000(5대분) × 3 ÷ 5
    expect(amounts.get(r1.id)).toBe(7200);
    expect(groups.get('WO1')).toBe(4800);
  });

  it('생산입고에 외주가공비·배부 가공비를 더한다', () => {
    const g = wo('WO1', 2);
    const buy = at('M', '2026-11-01', 2, 'fixed', { amount: 3000 });
    const use = at('M', '2026-11-02', -2, 'average', { group: g, docId: 'R1' });
    const made = at('P', '2026-11-02', 2, 'derived', { group: g, docId: 'R1', addedCost: 1200 });
    expect(costMoves([buy, use, made]).amounts.get(made.id)).toBe(4200);
  });

  it('같은 날 3단계: 매입 → 반제품 생산 → 완제품 생산 → 판매를 입력 순서와 관계없이 처리', () => {
    const semi = wo('WO-S', 2);
    const final = wo('WO-F', 1);
    // 판매를 가장 먼저, 원재료 매입을 가장 나중에 입력해도
    const sale = at('F', '2026-11-05', -1, 'average', { seq: 1 });
    const useM = at('M', '2026-11-05', -10, 'average', { seq: 2, group: semi, docId: 'RS' });
    const makeS = at('S', '2026-11-05', 2, 'derived', {
      seq: 3,
      group: semi,
      docId: 'RS',
      addedCost: 1000,
    });
    const useS = at('S', '2026-11-05', -2, 'average', { seq: 4, group: final, docId: 'RF' });
    const makeF = at('F', '2026-11-05', 1, 'derived', { seq: 5, group: final, docId: 'RF' });
    const buy = at('M', '2026-11-05', 10, 'fixed', { seq: 6, amount: 5000 });
    const moves = [sale, useM, makeS, useS, makeF, buy];
    expect(sortMoves(moves).map((m) => m.id)).toEqual(
      [buy, useM, makeS, useS, makeF, sale].map((m) => m.id),
    );
    const { amounts } = costMoves(moves);
    expect(amounts.get(useM.id)).toBe(-5000);
    expect(amounts.get(makeS.id)).toBe(6000);
    expect(amounts.get(useS.id)).toBe(-6000);
    expect(amounts.get(makeF.id)).toBe(6000);
    expect(amounts.get(sale.id)).toBe(-6000);
    expect(stockShortages(moves)).toEqual([]);
  });

  it('원재료 단가가 바뀌면 반제품 → 완제품 → 매출원가까지 다시 계산된다', () => {
    const run = (price: number) => {
      const semi = wo('WO-S', 1);
      const final = wo('WO-F', 1);
      const buy = at('M', '2026-11-01', 4, 'fixed', { amount: 4 * price });
      const useM = at('M', '2026-11-02', -4, 'average', { group: semi, docId: 'RS' });
      const makeS = at('S', '2026-11-02', 1, 'derived', { group: semi, docId: 'RS' });
      const useS = at('S', '2026-11-03', -1, 'average', { group: final, docId: 'RF' });
      const makeF = at('F', '2026-11-03', 1, 'derived', { group: final, docId: 'RF' });
      const sale = at('F', '2026-11-04', -1, 'average');
      return costMoves([buy, useM, makeS, useS, makeF, sale]).amounts.get(sale.id);
    };
    expect(run(1000)).toBe(-4000);
    expect(run(1250)).toBe(-5000);
  });

  it('같은 날 상위 지시를 먼저 입력하면 반제품이 모자란다(문서 순서대로 처리)', () => {
    const semi = wo('WO-S', 1);
    const final = wo('WO-F', 1);
    const buy = at('M', '2026-11-05', 1, 'fixed', { seq: 1, amount: 1000 });
    const useS = at('S', '2026-11-05', -1, 'average', { seq: 2, group: final, docId: 'RF' });
    const makeF = at('F', '2026-11-05', 1, 'derived', { seq: 3, group: final, docId: 'RF' });
    const useM = at('M', '2026-11-05', -1, 'average', { seq: 4, group: semi, docId: 'RS' });
    const makeS = at('S', '2026-11-05', 1, 'derived', { seq: 5, group: semi, docId: 'RS' });
    expect(stockShortages([buy, useS, makeF, useM, makeS])).toMatchObject([
      { itemId: 'S', date: '2026-11-05', short: 1 },
    ]);
  });

  it('생산입고는 작업지시 묶음이 있어야 한다', () => {
    expect(() => costMoves([at('P', '2026-11-01', 1, 'derived')])).toThrow(MoneyError);
  });
});
