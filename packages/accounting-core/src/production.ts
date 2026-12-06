import { fromMilli, toMilli } from './inventory.js';

/**
 * 생산(P4): 다단계 BOM(자재명세서) 전개.
 * - 수량은 1/1000 정수(milli)로 계산해 부동소수 오차가 없다.
 * - 소요량 = 상위 수량 × 부품 수량 ÷ 기준 수량 × (1 + 로스율), 0.001 단위로 올린다(모자라지 않게).
 * - 부품에 BOM 이 있으면(반제품) 그 소요량으로 다시 전개한다.
 */

export class BomError extends Error {}

/** BOM 단계 한도(이보다 깊으면 순환이거나 잘못 만든 BOM 으로 본다) */
export const BOM_MAX_DEPTH = 20;

export interface BomLine {
  componentId: string;
  /** 기준 수량만큼 만들 때 드는 부품 수량 */
  qty: number;
  /** 로스율(%) 소수 둘째 자리까지 */
  lossRate?: number;
}

export interface Bom {
  itemId: string;
  /** 생산 기준 수량(기본 1) */
  baseQty: number;
  lines: BomLine[];
}

export interface BomNode {
  itemId: string;
  /** 1 = 바로 아래 부품 */
  level: number;
  /** 이 자리에서 필요한 수량 */
  qty: number;
  /** 상위 1단위당이 아니라 BOM 에 적힌 부품 수량·로스율 */
  lineQty: number;
  lossRate: number;
  /** 이 부품에도 BOM 이 있는가(반제품) */
  hasBom: boolean;
  children: BomNode[];
}

export interface BomTotal {
  itemId: string;
  /** 모든 단계에서 필요한 수량 합 */
  qty: number;
  hasBom: boolean;
  /** 가장 깊은 단계(하위 단계 코드: MRP 는 이 순서로 순소요를 계산한다) */
  level: number;
}

export interface BomExplosion {
  itemId: string;
  qty: number;
  tree: BomNode[];
  /** 품목별 합계(단계 → 처음 나온 순서) */
  totals: BomTotal[];
}

/** 로스율(%) → 1/100 % 정수 */
function lossCenti(rate: number | undefined): number {
  const c = Math.round((rate ?? 0) * 100);
  if (c < 0 || c >= 10_000) throw new BomError('로스율은 0% 이상 100% 미만이어야 합니다.');
  return c;
}

/** 소요량(milli) = ⌈상위 × 부품 × (1 + 로스율) ÷ 기준⌉ */
export function requiredMilli(
  parentMilli: number,
  line: Pick<BomLine, 'qty' | 'lossRate'>,
  baseMilli: number,
): number {
  if (baseMilli <= 0) throw new BomError('BOM 기준 수량은 0보다 커야 합니다.');
  const num =
    BigInt(parentMilli) * BigInt(toMilli(line.qty)) * BigInt(10_000 + lossCenti(line.lossRate));
  const den = BigInt(baseMilli) * 10_000n;
  const q = (num + den - 1n) / den;
  if (q > BigInt(Number.MAX_SAFE_INTEGER)) throw new BomError('소요량이 너무 큽니다.');
  return Number(q);
}

/** 상위 수량에 대한 바로 아래 부품 소요량(1단계) */
export function bomRequirements(bom: Bom, qty: number): { itemId: string; qty: number }[] {
  const parent = toMilli(qty);
  const base = toMilli(bom.baseQty);
  return bom.lines.map((l) => ({
    itemId: l.componentId,
    qty: fromMilli(requiredMilli(parent, l, base)),
  }));
}

/** 다단계 전개: 단계별 트리와 품목별 합계 */
export function explodeBom(
  boms: ReadonlyMap<string, Bom>,
  itemId: string,
  qty: number,
): BomExplosion {
  const totals = new Map<string, { milli: number; hasBom: boolean; level: number }>();
  const walk = (
    parentId: string,
    parentMilli: number,
    level: number,
    path: string[],
  ): BomNode[] => {
    const bom = boms.get(parentId);
    if (!bom) return [];
    if (level > BOM_MAX_DEPTH) throw new BomError(`BOM 이 ${BOM_MAX_DEPTH}단계를 넘습니다.`);
    const base = toMilli(bom.baseQty);
    return bom.lines.map((line) => {
      if (path.includes(line.componentId)) {
        throw new BomError('BOM 에 순환 참조가 있습니다.');
      }
      const milli = requiredMilli(parentMilli, line, base);
      const hasBom = boms.has(line.componentId);
      const t = totals.get(line.componentId) ?? { milli: 0, hasBom, level };
      t.milli += milli;
      t.level = Math.max(t.level, level);
      totals.set(line.componentId, t);
      return {
        itemId: line.componentId,
        level,
        qty: fromMilli(milli),
        lineQty: line.qty,
        lossRate: line.lossRate ?? 0,
        hasBom,
        children: walk(line.componentId, milli, level + 1, [...path, line.componentId]),
      };
    });
  };
  const tree = walk(itemId, toMilli(qty), 1, [itemId]);
  const order = [...totals.keys()];
  return {
    itemId,
    qty,
    tree,
    totals: order
      .map((id) => {
        const t = totals.get(id)!;
        return { itemId: id, qty: fromMilli(t.milli), hasBom: t.hasBom, level: t.level };
      })
      .sort((a, b) => a.level - b.level || order.indexOf(a.itemId) - order.indexOf(b.itemId)),
  };
}

/**
 * 순환 참조 찾기: 어떤 품목이 자기 자신을 (여러 단계를 거쳐) 부품으로 쓰면 그 경로를 돌려준다.
 * 예: [A, B, C, A] = A → B → C → A. 없으면 null.
 */
export function findBomCycle(boms: ReadonlyMap<string, Bom>): string[] | null {
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, path: string[]): string[] | null => {
    const s = state.get(id);
    if (s === 'done') return null;
    if (s === 'visiting') return [...path.slice(path.indexOf(id)), id];
    state.set(id, 'visiting');
    for (const line of boms.get(id)?.lines ?? []) {
      const found = visit(line.componentId, [...path, id]);
      if (found) return found;
    }
    state.set(id, 'done');
    return null;
  };
  for (const id of boms.keys()) {
    const found = visit(id, []);
    if (found) return found;
  }
  return null;
}

export interface WhereUsedRow {
  /** 상위 품목 */
  itemId: string;
  /** 1 = 이 품목을 바로 쓰는 품목 */
  level: number;
  /** 상위 품목 BOM 에 적힌 부품(1단계는 찾는 품목, 그 위는 중간 반제품) */
  componentId: string;
  qty: number;
  baseQty: number;
}

/** 이 품목을 부품으로 쓰는 상위 품목들(역전개, 여러 단계) */
export function whereUsed(boms: ReadonlyMap<string, Bom>, itemId: string): WhereUsedRow[] {
  const parents = new Map<string, { bom: Bom; line: BomLine }[]>();
  for (const bom of boms.values()) {
    for (const line of bom.lines) {
      const list = parents.get(line.componentId) ?? [];
      list.push({ bom, line });
      parents.set(line.componentId, list);
    }
  }
  const result: WhereUsedRow[] = [];
  const seen = new Set<string>([itemId]);
  let frontier = [itemId];
  for (let level = 1; frontier.length > 0 && level <= BOM_MAX_DEPTH; level++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const { bom, line } of parents.get(id) ?? []) {
        if (seen.has(bom.itemId)) continue;
        seen.add(bom.itemId);
        result.push({
          itemId: bom.itemId,
          level,
          componentId: id,
          qty: line.qty,
          baseQty: bom.baseQty,
        });
        next.push(bom.itemId);
      }
    }
    frontier = next;
  }
  return result;
}
