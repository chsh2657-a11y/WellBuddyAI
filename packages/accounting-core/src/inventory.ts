import { assertWon, MoneyError } from './money.js';

/**
 * 재고 수량·원가 계산(이동평균).
 * - 수량은 소수 셋째 자리까지라 1/1000 정수(milli)로 바꿔 계산한다(부동소수 오차 없음).
 * - 원가는 품목별로 회사 전체(모든 창고)를 하나로 보고 이동평균한다. 창고 이동은 원가를 바꾸지 않는다.
 * - 같은 날에는 들어온 것을 먼저 처리한다(같은 날 입고 뒤 출고를 나중에 입력해도 재고 부족이 아니다).
 * - 생산(P4): 작업지시 묶음 안의 자재 출고 금액은 재공품으로 쌓이고, 생산입고(derived)가 재공품에서 몫을 가져간다.
 *   같은 날에는 [묶음 밖 입고] → [생산 문서들(문서 순서, 문서 안에서는 자재 출고 → 생산입고)] → [묶음 밖 출고] 순서다.
 */

/** 수량 → 1/1000 정수 */
export function toMilli(qty: number): number {
  const m = Math.round(qty * 1000);
  if (!Number.isSafeInteger(m)) throw new MoneyError('수량이 너무 큽니다.');
  return m;
}

export function fromMilli(milli: number): number {
  return milli / 1000;
}

/** a × b ÷ c 를 정수로(반올림, 큰 수도 정확히). c 는 0 이 아니어야 한다. */
function mulDivRound(a: number, b: number, c: number): number {
  const sign = Math.sign(a) * Math.sign(b) * Math.sign(c);
  const num = BigInt(Math.abs(a)) * BigInt(Math.abs(b));
  const den = BigInt(Math.abs(c));
  const q = (num * 2n + den) / (den * 2n);
  return sign * Number(q);
}

/** 줄 공급가액 = 수량 × 단가(원 미만 절사) */
export function lineSupply(qty: number, unitPrice: number): number {
  assertWon(unitPrice, '단가');
  if (unitPrice < 0) throw new MoneyError('단가는 0 이상이어야 합니다.');
  const m = toMilli(qty);
  if (m <= 0) throw new MoneyError('수량은 0보다 커야 합니다.');
  const supply = (BigInt(m) * BigInt(unitPrice)) / 1000n;
  if (supply > BigInt(Number.MAX_SAFE_INTEGER)) throw new MoneyError('금액이 너무 큽니다.');
  return Number(supply);
}

/**
 * 원가 방식
 * - fixed: 금액이 정해진 이동(입고·구매·구매반품·기초재고). amount 를 그대로 쓴다.
 * - average: 이동평균 단가로 금액을 정하는 이동(출고·판매·판매반품·재고조정, 자재 출고·소모).
 * - none: 금액이 없는 이동(창고 간 이동). 품목 원가에 영향이 없다.
 * - derived: 생산입고. 작업지시 재공품의 몫 + addedCost(외주가공비·배부 가공비).
 */
export type Costing = 'fixed' | 'average' | 'none' | 'derived';

/** 생산 묶음(작업지시) */
export interface StockGroup {
  id: string;
  /** 지시 수량 */
  qty: number;
  /** 완료한 작업지시: 마지막 생산입고가 남은 재공품을 모두 가져간다 */
  closed: boolean;
  /** 지시 수량 전체에 드는 자재별 소요량(BOM). 재공품이 몇 개 분량인지 셀 때 쓴다 */
  materials?: ReadonlyMap<string, number>;
}

export interface StockMove {
  id: string;
  itemId: string;
  warehouseId: string;
  /** YYYY-MM-DD */
  date: string;
  /** 같은 날 입력 순서 */
  seq: number;
  /** 들어오면 +, 나가면 - (소수 셋째 자리까지) */
  qty: number;
  costing: Costing;
  /** fixed 일 때 금액(들어오면 +, 나가면 -) */
  amount?: number;
  lotNo?: string | null;
  /** 생산 묶음(작업지시) */
  group?: StockGroup | null;
  /** 이동이 속한 문서(묶음 이동은 문서 단위로 처리 순서를 정한다) */
  docId?: string;
  /** derived 일 때 재공품 몫에 더하는 원가 */
  addedCost?: number;
}

export interface CostResult {
  /** 이동마다 금액(들어오면 +, 나가면 -) */
  amounts: Map<string, number>;
  /** 품목별 기말 수량·금액 */
  balances: Map<string, { qty: number; value: number }>;
  /** 작업지시별 남은 재공품 금액 */
  groups: Map<string, number>;
}

type Sortable = Pick<StockMove, 'date' | 'seq' | 'qty'> & {
  group?: { id: string } | null;
  docId?: string;
};

/**
 * 처리 순서: 날짜 → 같은 날은 [묶음 밖 입고] → [생산 문서(문서 순서, 문서 안은 출고 먼저)] → [묶음 밖 출고] → 입력 순서
 */
export function sortMoves<T extends Sortable>(moves: T[]): T[] {
  // 생산 문서의 순서: 문서 안 가장 먼저 넣은 이동
  const docFirst = new Map<string, number>();
  for (const m of moves) {
    if (!m.group || !m.docId) continue;
    const v = docFirst.get(m.docId);
    if (v === undefined || m.seq < v) docFirst.set(m.docId, m.seq);
  }
  const phase = (m: T) => (m.group ? 1 : m.qty > 0 ? 0 : 2);
  const docOrder = (m: T) => (m.group ? (m.docId ? docFirst.get(m.docId)! : m.seq) : 0);
  return [...moves].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      phase(a) - phase(b) ||
      docOrder(a) - docOrder(b) ||
      (a.group ? Number(a.qty > 0) - Number(b.qty > 0) : 0) ||
      a.seq - b.seq,
  );
}

/** 이동평균으로 이동마다 금액을 정한다. */
export function costMoves(moves: StockMove[]): CostResult {
  const amounts = new Map<string, number>();
  const state = new Map<
    string,
    { qty: number; value: number; lastUnit: [number, number] | null }
  >();
  /** 작업지시별 재공품 금액, 지금까지 생산입고한 수량, 자재별 출고·소모 수량(milli) */
  const pools = new Map<
    string,
    { value: number; received: number; consumed: Map<string, number> }
  >();
  const sorted = sortMoves(moves);
  // 완료한 작업지시의 마지막 생산입고
  const lastDerived = new Map<string, string>();
  for (const move of sorted) {
    if (move.costing === 'derived' && move.group?.closed) lastDerived.set(move.group.id, move.id);
  }
  for (const move of sorted) {
    const s = state.get(move.itemId) ?? { qty: 0, value: 0, lastUnit: null };
    const m = toMilli(move.qty);
    const group = move.group ?? null;
    const pool = group
      ? (pools.get(group.id) ?? { value: 0, received: 0, consumed: new Map<string, number>() })
      : null;
    let amount = 0;
    if (move.costing === 'none') {
      amount = 0;
    } else if (move.costing === 'derived') {
      // 생산입고: 재공품 × 입고 수량 ÷ 재공품이 감당하는 수량(다 채우거나 완료한 지시의 마지막 입고는 전부)
      if (!group || !pool) throw new MoneyError('생산입고는 작업지시에 묶여 있어야 합니다.');
      if (m <= 0) throw new MoneyError('생산입고 수량은 0보다 커야 합니다.');
      const covered = Math.min(coverage(group, pool), toMilli(group.qty) - pool.received);
      const takeAll = lastDerived.get(group.id) === move.id || m >= covered;
      const share = takeAll ? pool.value : mulDivRound(m, pool.value, covered);
      amount = share + assertWon(move.addedCost ?? 0);
      pool.value -= share;
      pool.received += m;
    } else if (move.costing === 'fixed') {
      amount = move.amount ?? 0;
      assertWon(amount);
    } else if (m > 0) {
      // 평균 단가로 들어옴(판매 반품·재고 증가): 지금 평단, 재고가 없으면 마지막 평단
      if (s.qty > 0) amount = mulDivRound(m, s.value, s.qty);
      else if (s.lastUnit) amount = mulDivRound(m, s.lastUnit[0], s.lastUnit[1]);
    } else if (m < 0) {
      // 평균 단가로 나감: 남은 수량을 모두 내보내면 남은 금액 전부(끝전이 남지 않게)
      const out = -m;
      if (s.qty > 0) amount = out >= s.qty ? -s.value : -mulDivRound(out, s.value, s.qty);
      else if (s.lastUnit) amount = -mulDivRound(out, s.lastUnit[0], s.lastUnit[1]);
    }
    if (move.costing !== 'none') {
      s.qty += m;
      s.value += amount;
      if (s.qty > 0) s.lastUnit = [s.value, s.qty];
    }
    // 묶음 안 자재 출고(소모)는 재공품으로 쌓인다(되돌리면 줄어든다)
    if (pool && move.costing !== 'derived' && move.costing !== 'none') {
      pool.value -= amount;
      pool.consumed.set(move.itemId, (pool.consumed.get(move.itemId) ?? 0) - m);
    }
    if (group && pool) pools.set(group.id, pool);
    amounts.set(move.id, amount);
    state.set(move.itemId, s);
  }
  const balances = new Map<string, { qty: number; value: number }>();
  for (const [itemId, s] of state) balances.set(itemId, { qty: fromMilli(s.qty), value: s.value });
  const groups = new Map<string, number>();
  for (const [id, p] of pools) groups.set(id, p.value);
  return { amounts, balances, groups };
}

/**
 * 재공품이 감당하는 수량(milli): 자재별로 (출고·소모 수량 ÷ 소요량 × 지시 수량)의 최솟값 − 이미 입고한 수량.
 * - 미리 다 꺼냈으면 남은 지시 수량 전부, 생산입고 때 그만큼만 자동 소모했으면 이번 입고 수량이 된다.
 * - 자재 목록이 없으면 남은 지시 수량으로 본다.
 */
function coverage(
  group: StockGroup,
  pool: { received: number; consumed: Map<string, number> },
): number {
  const planned = toMilli(group.qty);
  if (!group.materials || group.materials.size === 0) return planned - pool.received;
  let units = Number.POSITIVE_INFINITY;
  for (const [itemId, required] of group.materials) {
    const req = toMilli(required);
    if (req <= 0) continue;
    const used = Math.max(0, pool.consumed.get(itemId) ?? 0);
    units = Math.min(units, Number((BigInt(used) * BigInt(planned)) / BigInt(req)));
  }
  if (!Number.isFinite(units)) return planned - pool.received;
  return units - pool.received;
}

export interface Shortage {
  itemId: string;
  warehouseId: string;
  lotNo: string | null;
  date: string;
  /** 모자란 수량(양수) */
  short: number;
}

/**
 * 재고 부족 찾기: 품목·창고(LOT 를 쓰면 LOT 까지)별 누적 수량이 어느 날이든 0보다 작아지는 곳.
 * 같은 칸에서 처음 부족해지는 날 하나만 돌려준다.
 */
export function stockShortages(moves: StockMove[], options: { byLot?: boolean } = {}): Shortage[] {
  const running = new Map<string, number>();
  const found = new Map<string, Shortage>();
  for (const move of sortMoves(moves)) {
    const lot = options.byLot ? (move.lotNo ?? null) : null;
    const key = `${move.itemId}|${move.warehouseId}|${lot ?? ''}`;
    const next = (running.get(key) ?? 0) + toMilli(move.qty);
    running.set(key, next);
    if (next < 0 && !found.has(key)) {
      found.set(key, {
        itemId: move.itemId,
        warehouseId: move.warehouseId,
        lotNo: lot,
        date: move.date,
        short: fromMilli(-next),
      });
    }
  }
  return [...found.values()];
}

export interface SerialDuplicate {
  itemId: string;
  lotNo: string;
  date: string;
}

/**
 * 시리얼 중복 찾기: 같은 품목·시리얼이 하루를 마칠 때 회사 전체에 2개 이상 남는 곳.
 * 창고 이동(none)은 회사 전체 수량을 바꾸지 않으므로 빼고, 같은 날 판매·반품처럼 들고 나는 것은 하루 끝에서 본다.
 */
export function serialDuplicates(moves: StockMove[]): SerialDuplicate[] {
  const running = new Map<string, number>();
  const found = new Map<string, SerialDuplicate>();
  const byDay = new Map<string, StockMove[]>();
  for (const move of sortMoves(moves)) {
    if (!move.lotNo || move.costing === 'none') continue;
    const list = byDay.get(move.date) ?? [];
    list.push(move);
    byDay.set(move.date, list);
  }
  for (const [date, list] of byDay) {
    const touched = new Set<string>();
    for (const move of list) {
      const key = `${move.itemId}|${move.lotNo}`;
      running.set(key, (running.get(key) ?? 0) + toMilli(move.qty));
      touched.add(key);
    }
    for (const key of touched) {
      if ((running.get(key) ?? 0) > 1000 && !found.has(key)) {
        const [itemId, lotNo] = key.split('|') as [string, string];
        found.set(key, { itemId, lotNo, date });
      }
    }
  }
  return [...found.values()];
}
