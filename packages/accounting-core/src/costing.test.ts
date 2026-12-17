import { describe, expect, it } from 'vitest';
import { allocateProcessing, buildCostStatement, classifyManufacturingAccount } from './costing.js';
import { MoneyError } from './money.js';

describe('가공비 배부', () => {
  const targets = [
    { id: 'A', qty: 1, material: 100 },
    { id: 'B', qty: 1, material: 100 },
    { id: 'C', qty: 1, material: 100 },
  ];

  it('재료비 비율로 나누고, 원 미만은 큰 나머지 순으로 1원씩 더해 합계를 맞춘다', () => {
    // 100 ÷ 3 = 33.33… → 34, 33, 33
    expect([...allocateProcessing(100, targets, 'material')]).toEqual([
      ['A', 34],
      ['B', 33],
      ['C', 33],
    ]);
    const r = allocateProcessing(
      1000,
      [
        { id: 'X', qty: 1, material: 304_000 },
        { id: 'Y', qty: 1, material: 62_480 },
        { id: 'Z', qty: 1, material: 1 },
      ],
      'material',
    );
    expect([...r.values()].reduce((s, v) => s + v, 0)).toBe(1000);
    // 304,000 ÷ 366,481 × 1,000 = 829.5… → 830, 62,480 → 170.4… → 170, 1 → 0
    expect([...r]).toEqual([
      ['X', 830],
      ['Y', 170],
      ['Z', 0],
    ]);
  });

  it('수량 기준, 재료비가 모두 0 이면 수량으로 나눈다', () => {
    const items = [
      { id: 'A', qty: 3, material: 0 },
      { id: 'B', qty: 1, material: 0 },
    ];
    expect([...allocateProcessing(1000, items, 'qty')]).toEqual([
      ['A', 750],
      ['B', 250],
    ]);
    expect([...allocateProcessing(1000, items, 'material')]).toEqual([
      ['A', 750],
      ['B', 250],
    ]);
  });

  it('가공비 0 은 모두 0, 대상이 없거나 음수면 오류', () => {
    expect([...allocateProcessing(0, targets, 'material').values()]).toEqual([0, 0, 0]);
    expect(allocateProcessing(0, [], 'material').size).toBe(0);
    expect(() => allocateProcessing(10, [], 'material')).toThrow(MoneyError);
    expect(() => allocateProcessing(-1, targets, 'qty')).toThrow(MoneyError);
  });
});

describe('제조원가명세서', () => {
  it('500번대 분류: 501·502 재료비, 503~509 노무비, 그 밖은 경비', () => {
    expect(
      ['501', '502', '503', '508', '509', '510', '516', '533'].map(classifyManufacturingAccount),
    ).toEqual([
      'material',
      'material',
      'labor',
      'labor',
      'labor',
      'overhead',
      'overhead',
      'overhead',
    ]);
  });

  it('Ⅳ = 재료비 + 노무비 + 경비, Ⅸ = Ⅴ + Ⅳ + Ⅵ − Ⅷ', () => {
    const s = buildCostStatement({
      materialConsumed: 300_000,
      transferred: [
        { code: '516', name: '전력비', amount: 20_000 },
        { code: '503', name: '급여(제조)', amount: 100_000 },
        { code: '501', name: '원재료비', amount: 5000 },
        { code: '511', name: '복리후생비(제조)', amount: 0 },
      ],
      outsourcing: 50_000,
      semiConsumed: 60_000,
      openingWip: 10_000,
      closingWip: 40_000,
      completed: 505_000,
    });
    expect(s.material).toMatchObject({ consumed: 300_000, total: 305_000 });
    expect(s.labor.total).toBe(100_000);
    expect(s.overhead).toMatchObject({ outsourcing: 50_000, total: 70_000 });
    expect(s.overhead.accounts.map((a) => a.code)).toEqual(['516']);
    expect(s.totalManufacturing).toBe(475_000);
    expect(s.subtotal).toBe(545_000);
    expect(s.otherTransfer).toBe(0);
  });
});
