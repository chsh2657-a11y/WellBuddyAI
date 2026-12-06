import { describe, expect, it } from 'vitest';
import {
  type Bom,
  BomError,
  bomRequirements,
  explodeBom,
  findBomCycle,
  requiredMilli,
  whereUsed,
} from './production.js';

const toMap = (list: Bom[]) => new Map(list.map((b) => [b.itemId, b]));

/**
 * 3단계 BOM
 * 책상(D) ← 상판(T)·다리세트(L)·볼트(B) 8개(로스 5%)
 *   상판(T) ← 합판(P) 1.2㎡(로스 10%)·에지밴드(E) 4.5m
 *   다리세트(L, 기준 2세트) ← 다리(G) 8개·볼트(B) 8개
 *     다리(G) ← 강관(S) 0.75m(로스 2%)
 */
const desk = toMap([
  {
    itemId: 'D',
    baseQty: 1,
    lines: [
      { componentId: 'T', qty: 1 },
      { componentId: 'L', qty: 1 },
      { componentId: 'B', qty: 8, lossRate: 5 },
    ],
  },
  {
    itemId: 'T',
    baseQty: 1,
    lines: [
      { componentId: 'P', qty: 1.2, lossRate: 10 },
      { componentId: 'E', qty: 4.5 },
    ],
  },
  {
    itemId: 'L',
    baseQty: 2,
    lines: [
      { componentId: 'G', qty: 8 },
      { componentId: 'B', qty: 8 },
    ],
  },
  { itemId: 'G', baseQty: 1, lines: [{ componentId: 'S', qty: 0.75, lossRate: 2 }] },
]);

describe('BOM 소요량', () => {
  it('상위 수량 × 부품 수량 ÷ 기준 수량 × (1 + 로스율)', () => {
    expect(requiredMilli(10_000, { qty: 1.2, lossRate: 10 }, 1000)).toBe(13_200);
    expect(requiredMilli(10_000, { qty: 8 }, 2000)).toBe(40_000);
  });

  it('0.001 단위로 올린다(모자라지 않게)', () => {
    // 3개 기준에 1개 → 1개 만들 때 0.333… → 0.334
    expect(requiredMilli(1000, { qty: 1 }, 3000)).toBe(334);
    // 0.001 × 0.001 도 0 이 되지 않는다
    expect(requiredMilli(1, { qty: 0.001 }, 1000)).toBe(1);
    // 나누어떨어지면 그대로
    expect(requiredMilli(3000, { qty: 1 }, 3000)).toBe(1000);
  });

  it('로스율은 0% 이상 100% 미만', () => {
    expect(() => requiredMilli(1000, { qty: 1, lossRate: 100 }, 1000)).toThrow(BomError);
    expect(() => requiredMilli(1000, { qty: 1, lossRate: -1 }, 1000)).toThrow(BomError);
    expect(() => requiredMilli(1000, { qty: 1 }, 0)).toThrow(BomError);
  });

  it('1단계 소요량', () => {
    expect(bomRequirements(desk.get('L')!, 3)).toEqual([
      { itemId: 'G', qty: 12 },
      { itemId: 'B', qty: 12 },
    ]);
  });
});

describe('다단계 BOM 전개', () => {
  it('3단계: 단계별 트리와 품목별 합계(하위 단계 코드)', () => {
    const r = explodeBom(desk, 'D', 10);
    const flat = (nodes: typeof r.tree): string[] =>
      nodes.flatMap((n) => [`${n.level}:${n.itemId}=${n.qty}`, ...flat(n.children)]);
    expect(flat(r.tree)).toEqual([
      '1:T=10',
      '2:P=13.2',
      '2:E=45',
      '1:L=10',
      '2:G=40',
      '3:S=30.6',
      '2:B=40',
      '1:B=84',
    ]);
    expect(r.totals).toEqual([
      { itemId: 'T', qty: 10, hasBom: true, level: 1 },
      { itemId: 'L', qty: 10, hasBom: true, level: 1 },
      { itemId: 'P', qty: 13.2, hasBom: false, level: 2 },
      { itemId: 'E', qty: 45, hasBom: false, level: 2 },
      { itemId: 'G', qty: 40, hasBom: true, level: 2 },
      // 볼트는 1단계(책상)와 2단계(다리세트) 모두에 쓰인다: 84 + 40, 가장 깊은 단계 2
      { itemId: 'B', qty: 124, hasBom: false, level: 2 },
      { itemId: 'S', qty: 30.6, hasBom: false, level: 3 },
    ]);
  });

  it('소수 수량도 단계마다 올려서 전개한다', () => {
    const r = explodeBom(desk, 'D', 0.5);
    const g = r.tree.find((n) => n.itemId === 'L')!.children.find((n) => n.itemId === 'G')!;
    expect(g.qty).toBe(2);
    // 강관: 2 × 0.75 × 1.02 = 1.53
    expect(g.children[0]!.qty).toBe(1.53);
    // 합판: 0.5 × 1.2 × 1.1 = 0.66
    expect(r.totals.find((t) => t.itemId === 'P')!.qty).toBe(0.66);
  });

  it('BOM 이 없는 품목은 빈 전개', () => {
    expect(explodeBom(desk, 'S', 5)).toMatchObject({ tree: [], totals: [] });
  });

  it('순환 참조는 전개하지 않고 오류', () => {
    const cyclic = toMap([
      { itemId: 'A', baseQty: 1, lines: [{ componentId: 'B', qty: 1 }] },
      { itemId: 'B', baseQty: 1, lines: [{ componentId: 'A', qty: 1 }] },
    ]);
    expect(() => explodeBom(cyclic, 'A', 1)).toThrow(BomError);
  });
});

describe('순환 참조·역전개', () => {
  it('여러 단계를 거친 순환 경로를 찾는다', () => {
    expect(findBomCycle(desk)).toBeNull();
    const withCycle = new Map(desk);
    withCycle.set('S', { itemId: 'S', baseQty: 1, lines: [{ componentId: 'L', qty: 1 }] });
    expect(findBomCycle(withCycle)).toEqual(['L', 'G', 'S', 'L']);
    const self = toMap([{ itemId: 'X', baseQty: 1, lines: [{ componentId: 'X', qty: 1 }] }]);
    expect(findBomCycle(self)).toEqual(['X', 'X']);
  });

  it('역전개: 강관 → 다리 → 다리세트 → 책상, 볼트는 책상·다리세트에 바로 쓰인다', () => {
    expect(whereUsed(desk, 'S').map((r) => `${r.level}:${r.itemId}`)).toEqual([
      '1:G',
      '2:L',
      '3:D',
    ]);
    expect(whereUsed(desk, 'B')).toEqual([
      { itemId: 'D', level: 1, componentId: 'B', qty: 8, baseQty: 1 },
      { itemId: 'L', level: 1, componentId: 'B', qty: 8, baseQty: 2 },
    ]);
    expect(whereUsed(desk, 'D')).toEqual([]);
  });
});
