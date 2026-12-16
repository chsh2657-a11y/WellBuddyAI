import { assertWon, MoneyError } from './money.js';
import { toMilli } from './inventory.js';

/**
 * 제조원가 계산(P4-08)
 * - 월말에 제조원가 계정(500번대)의 가공비(노무비·경비)를 그달 생산입고에 배부한다.
 * - 배부는 큰 나머지 순으로 원 단위까지 나눠 합계가 정확히 가공비와 같다.
 * - 제조원가명세서는 재고 이동·원가 대체액으로 만들고 항등식을 지킨다.
 */

export type ManufacturingClass = 'material' | 'labor' | 'overhead';

export const MANUFACTURING_CLASS_LABELS: Record<ManufacturingClass, string> = {
  material: '재료비',
  labor: '노무비',
  overhead: '경비',
};

/** 500번대 계정 분류: 501·502 재료비, 503~509 노무비, 그 밖은 경비 */
export function classifyManufacturingAccount(code: string): ManufacturingClass {
  const n = Number(code.slice(0, 3));
  if (n === 501 || n === 502) return 'material';
  if (n >= 503 && n <= 509) return 'labor';
  return 'overhead';
}

export type AllocationBasis = 'material' | 'qty';

export interface AllocationTarget {
  id: string;
  /** 생산 수량 */
  qty: number;
  /** 재료비(재공품에서 가져온 금액) */
  material: number;
}

/**
 * 가공비 배부: 재료비 비율(material) 또는 생산 수량(qty)으로 나눈다.
 * 재료비 합이 0 이면 수량으로 나눈다. 원 미만은 큰 나머지 순으로 1원씩 더해 합계를 맞춘다.
 */
export function allocateProcessing(
  pool: number,
  targets: readonly AllocationTarget[],
  basis: AllocationBasis,
): Map<string, number> {
  assertWon(pool, '가공비');
  if (pool < 0) throw new MoneyError('배부할 가공비는 0 이상이어야 합니다.');
  const result = new Map<string, number>();
  if (targets.length === 0) {
    if (pool !== 0) throw new MoneyError('가공비를 배부할 생산입고가 없습니다.');
    return result;
  }
  const byQty = targets.map((t) => BigInt(Math.max(0, toMilli(t.qty))));
  const byMaterial = targets.map((t) => BigInt(Math.max(0, assertWon(t.material, '재료비'))));
  const sum = (ws: bigint[]) => ws.reduce((s, w) => s + w, 0n);
  let weights = basis === 'material' ? byMaterial : byQty;
  if (sum(weights) === 0n) weights = byQty;
  const total = sum(weights);
  if (total === 0n) throw new MoneyError('배부 기준(수량·재료비)이 모두 0입니다.');
  const p = BigInt(pool);
  const shares = weights.map((w) => (p * w) / total);
  let left = p - sum(shares);
  // 나머지(원 미만)가 큰 순, 같으면 앞의 것부터 1원씩
  const order = weights
    .map((w, i) => ({ i, rem: (p * w) % total }))
    .sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.i - b.i));
  for (const { i } of order) {
    if (left <= 0n) break;
    shares[i] = shares[i]! + 1n;
    left -= 1n;
  }
  targets.forEach((t, i) => result.set(t.id, Number(shares[i])));
  return result;
}

export interface StatementAccountLine {
  code: string;
  name: string;
  amount: number;
}

export interface CostStatementInput {
  /** 원재료·부재료(제품이 아닌 품목) 소모 금액 */
  materialConsumed: number;
  /** 원가 대체 전표로 재공품에 넣은 500번대 계정별 금액 */
  transferred: StatementAccountLine[];
  /** 생산입고에 바로 붙은 외주가공비 */
  outsourcing: number;
  /** 반제품(제품 품목) 투입 */
  semiConsumed: number;
  openingWip: number;
  closingWip: number;
  /** 생산입고 금액 합(당기제품제조원가) */
  completed: number;
}

export interface CostStatement {
  material: { consumed: number; accounts: StatementAccountLine[]; total: number };
  labor: { accounts: StatementAccountLine[]; total: number };
  overhead: { accounts: StatementAccountLine[]; outsourcing: number; total: number };
  /** Ⅳ 당기총제조비용 */
  totalManufacturing: number;
  /** Ⅴ 기초재공품 */
  openingWip: number;
  /** Ⅵ 반제품 투입(타계정에서 대체) */
  semiConsumed: number;
  /** Ⅶ 합계 */
  subtotal: number;
  /** Ⅷ 기말재공품 */
  closingWip: number;
  /** 타계정으로 대체(자료가 맞으면 0) */
  otherTransfer: number;
  /** Ⅸ 당기제품제조원가 */
  completed: number;
}

/**
 * 제조원가명세서: Ⅳ = 재료비 + 노무비 + 경비, Ⅶ = Ⅴ + Ⅳ + Ⅵ, Ⅸ = Ⅶ − Ⅷ − 타계정대체
 */
export function buildCostStatement(input: CostStatementInput): CostStatement {
  const by = (c: ManufacturingClass) =>
    input.transferred
      .filter((l) => l.amount !== 0 && classifyManufacturingAccount(l.code) === c)
      .sort((a, b) => a.code.localeCompare(b.code));
  const total = (lines: StatementAccountLine[]) => lines.reduce((s, l) => s + l.amount, 0);
  const materialAccounts = by('material');
  const laborAccounts = by('labor');
  const overheadAccounts = by('overhead');
  const material = {
    consumed: input.materialConsumed,
    accounts: materialAccounts,
    total: input.materialConsumed + total(materialAccounts),
  };
  const labor = { accounts: laborAccounts, total: total(laborAccounts) };
  const overhead = {
    accounts: overheadAccounts,
    outsourcing: input.outsourcing,
    total: total(overheadAccounts) + input.outsourcing,
  };
  const totalManufacturing = material.total + labor.total + overhead.total;
  const subtotal = input.openingWip + totalManufacturing + input.semiConsumed;
  return {
    material,
    labor,
    overhead,
    totalManufacturing,
    openingWip: input.openingWip,
    semiConsumed: input.semiConsumed,
    subtotal,
    closingWip: input.closingWip,
    otherTransfer: subtotal - input.closingWip - input.completed,
    completed: input.completed,
  };
}
