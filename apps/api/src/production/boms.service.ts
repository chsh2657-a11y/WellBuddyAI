import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  type Bom,
  BomError,
  type BomNode,
  explodeBom,
  findBomCycle,
  whereUsed,
} from '@wellbuddy/accounting-core';
import { bomLines, boms, items, type Transaction } from '@wellbuddy/db';
import { type BomInput, isStockItem } from '@wellbuddy/shared';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';

type ItemRow = typeof items.$inferSelect;

/** 화면에 보여줄 품목 요약 */
export const itemBrief = (i: ItemRow) => ({
  id: i.id,
  code: i.code,
  name: i.name,
  spec: i.spec,
  unit: i.unit,
  kind: i.kind,
  isActive: i.isActive,
});

/** 회사의 모든 BOM(다단계 전개·순환 검사·MRP 가 함께 쓴다) */
export async function loadBomsIn(tx: Transaction): Promise<Map<string, Bom>> {
  const heads = await tx
    .select({ id: boms.id, itemId: boms.itemId, baseQty: boms.baseQty })
    .from(boms);
  const lines = await tx
    .select({
      bomId: bomLines.bomId,
      componentId: bomLines.componentItemId,
      qty: bomLines.qty,
      lossRate: bomLines.lossRate,
    })
    .from(bomLines)
    .orderBy(asc(bomLines.lineNo));
  const byBom = new Map<string, Bom>();
  const result = new Map<string, Bom>();
  for (const h of heads) {
    const bom: Bom = { itemId: h.itemId, baseQty: h.baseQty, lines: [] };
    byBom.set(h.id, bom);
    result.set(h.itemId, bom);
  }
  for (const l of lines) {
    byBom
      .get(l.bomId)
      ?.lines.push({ componentId: l.componentId, qty: l.qty, lossRate: l.lossRate });
  }
  return result;
}

/**
 * BOM(자재명세서, P4-01): 품목마다 하나. 부품에도 BOM 이 있으면 반제품으로 보고 다단계로 전개한다.
 * 저장할 때 순환 참조(A → B → … → A)를 막는다.
 */
@Injectable()
export class BomsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  /** BOM 목록(품목코드 순) */
  async list() {
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select({
          bom: boms,
          item: items,
          lineCount: sql<number>`(select count(*)::int from bom_lines l where l.bom_id = ${boms.id})`,
        })
        .from(boms)
        .innerJoin(items, eq(items.id, boms.itemId))
        .orderBy(asc(items.code));
      const used = await tx.selectDistinct({ id: bomLines.componentItemId }).from(bomLines);
      const usedIds = new Set(used.map((u) => u.id));
      return rows.map((r) => ({
        item: itemBrief(r.item),
        baseQty: r.bom.baseQty,
        lineCount: r.lineCount,
        /** 다른 BOM 의 부품으로 쓰이면 반제품 */
        isComponent: usedIds.has(r.item.id),
        memo: r.bom.memo,
        updatedAt: r.bom.updatedAt.toISOString(),
      }));
    });
  }

  /** 품목의 BOM. 아직 없으면 exists: false 와 빈 줄 */
  async get(itemId: string) {
    return this.db.tenant((tx) => this.getIn(tx, itemId));
  }

  private async getIn(tx: Transaction, itemId: string) {
    const [item] = await tx.select().from(items).where(eq(items.id, itemId));
    if (!item) throw new NotFoundException();
    const [bom] = await tx.select().from(boms).where(eq(boms.itemId, itemId));
    const lines = bom
      ? await tx
          .select({ line: bomLines, item: items })
          .from(bomLines)
          .innerJoin(items, eq(items.id, bomLines.componentItemId))
          .where(eq(bomLines.bomId, bom.id))
          .orderBy(asc(bomLines.lineNo))
      : [];
    const withBom = lines.length
      ? new Set(
          (
            await tx
              .select({ itemId: boms.itemId })
              .from(boms)
              .where(
                inArray(
                  boms.itemId,
                  lines.map((l) => l.item.id),
                ),
              )
          ).map((b) => b.itemId),
        )
      : new Set<string>();
    return {
      item: itemBrief(item),
      exists: Boolean(bom),
      baseQty: bom?.baseQty ?? 1,
      memo: bom?.memo ?? null,
      updatedAt: bom ? bom.updatedAt.toISOString() : null,
      lines: lines.map((l) => ({
        id: l.line.id,
        component: itemBrief(l.item),
        qty: l.line.qty,
        lossRate: l.line.lossRate,
        memo: l.line.memo,
        hasBom: withBom.has(l.item.id),
      })),
    };
  }

  /** 저장: 머리는 고치고 줄은 통째로 바꾼다 */
  async save(itemId: string, input: BomInput) {
    const { companyId, userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      // 동시에 두 BOM 을 고쳐 순환이 생기지 않게 회사 단위로 줄 세운다
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`bom:${companyId}`}))`);
      const [item] = await tx.select().from(items).where(eq(items.id, itemId));
      if (!item) throw new NotFoundException();
      if (!isStockItem(item.kind)) {
        throw new AppException(
          'BOM_SERVICE_ITEM',
          '서비스 품목은 재고를 두지 않아 BOM 을 만들 수 없습니다.',
        );
      }
      const componentIds = input.lines.map((l) => l.componentItemId);
      const components = await tx.select().from(items).where(inArray(items.id, componentIds));
      const byId = new Map(components.map((c) => [c.id, c]));
      for (const [i, line] of input.lines.entries()) {
        const c = byId.get(line.componentItemId);
        if (!c) {
          throw new AppException(
            'BOM_COMPONENT_NOT_FOUND',
            `${i + 1}행 부품을 찾을 수 없습니다.`,
            HttpStatus.NOT_FOUND,
          );
        }
        if (c.id === itemId) {
          throw new AppException(
            'BOM_SELF',
            `${i + 1}행: 품목을 자기 자신의 부품으로 쓸 수 없습니다.`,
          );
        }
        if (!isStockItem(c.kind)) {
          throw new AppException(
            'BOM_SERVICE_ITEM',
            `${i + 1}행 '${c.name}'은(는) 서비스 품목이라 부품으로 쓸 수 없습니다.`,
          );
        }
      }

      // 이 BOM 으로 바꿨을 때 순환이 생기는지
      const all = await loadBomsIn(tx);
      const before = all.get(itemId) ?? null;
      all.set(itemId, {
        itemId,
        baseQty: input.baseQty,
        lines: input.lines.map((l) => ({
          componentId: l.componentItemId,
          qty: l.qty,
          lossRate: l.lossRate,
        })),
      });
      const found = findBomCycle(all);
      if (found) {
        // 원래 순환이 없었으므로 새 순환은 이 품목을 지난다: 이 품목부터 보여 준다
        const core = found.slice(0, -1);
        const at = Math.max(core.indexOf(itemId), 0);
        const cycle = [...core.slice(at), ...core.slice(0, at), core[at]!];
        const names = await this.namesIn(tx, cycle);
        throw new AppException(
          'BOM_CYCLE',
          `순환 참조가 생깁니다: ${cycle.map((id) => names.get(id) ?? '?').join(' → ')}`,
          HttpStatus.CONFLICT,
          { path: cycle },
        );
      }

      const [head] = await tx
        .insert(boms)
        .values({
          companyId,
          itemId,
          baseQty: input.baseQty,
          memo: input.memo ?? null,
          updatedBy: userId,
        })
        .onConflictDoUpdate({
          target: [boms.companyId, boms.itemId],
          set: {
            baseQty: input.baseQty,
            memo: input.memo ?? null,
            updatedBy: userId,
            updatedAt: new Date(),
          },
        })
        .returning({ id: boms.id });
      await tx.delete(bomLines).where(eq(bomLines.bomId, head!.id));
      await tx.insert(bomLines).values(
        input.lines.map((l, i) => ({
          companyId,
          bomId: head!.id,
          lineNo: i + 1,
          componentItemId: l.componentItemId,
          qty: l.qty,
          lossRate: l.lossRate,
          memo: l.memo ?? null,
        })),
      );
      const summary = (b: Bom | null) =>
        b && {
          baseQty: b.baseQty,
          lines: b.lines.map((l) => ({
            componentId: l.componentId,
            qty: l.qty,
            lossRate: l.lossRate,
          })),
        };
      await this.audit.record(
        {
          action: before ? 'bom.update' : 'bom.create',
          entity: 'bom',
          entityId: head!.id,
          before: summary(before),
          after: { itemId, ...summary(all.get(itemId)!) },
        },
        tx,
      );
      return this.getIn(tx, itemId);
    });
  }

  async remove(itemId: string) {
    await this.db.tenant(async (tx) => {
      const [row] = await tx
        .delete(boms)
        .where(eq(boms.itemId, itemId))
        .returning({ id: boms.id, baseQty: boms.baseQty });
      if (!row) throw new NotFoundException();
      await this.audit.record(
        { action: 'bom.delete', entity: 'bom', entityId: row.id, before: { itemId, ...row } },
        tx,
      );
    });
  }

  /** 다단계 전개: 생산 수량에 대한 단계별 소요량과 품목별 합계 */
  async explode(itemId: string, qty: number) {
    return this.db.tenant(async (tx) => {
      const [item] = await tx.select().from(items).where(eq(items.id, itemId));
      if (!item) throw new NotFoundException();
      const all = await loadBomsIn(tx);
      if (!all.has(itemId)) {
        throw new AppException('BOM_NOT_FOUND', 'BOM 이 없는 품목입니다.', HttpStatus.NOT_FOUND);
      }
      let result: ReturnType<typeof explodeBom>;
      try {
        result = explodeBom(all, itemId, qty);
      } catch (e) {
        if (e instanceof BomError) throw new AppException('BOM_INVALID', e.message);
        throw e;
      }
      const ids = result.totals.map((t) => t.itemId);
      const rows = ids.length ? await tx.select().from(items).where(inArray(items.id, ids)) : [];
      const brief = new Map(rows.map((r) => [r.id, itemBrief(r)]));
      const flat = (nodes: BomNode[]): ReturnType<typeof row>[] =>
        nodes.flatMap((n) => [row(n), ...flat(n.children)]);
      const row = (n: BomNode) => ({
        item: brief.get(n.itemId)!,
        level: n.level,
        qty: n.qty,
        lineQty: n.lineQty,
        lossRate: n.lossRate,
        hasBom: n.hasBom,
      });
      return {
        item: itemBrief(item),
        qty,
        rows: flat(result.tree),
        totals: result.totals.map((t) => ({
          item: brief.get(t.itemId)!,
          qty: t.qty,
          hasBom: t.hasBom,
          level: t.level,
        })),
      };
    });
  }

  /** 역전개: 이 품목을 부품으로 쓰는 상위 품목(여러 단계) */
  async whereUsed(itemId: string) {
    return this.db.tenant(async (tx) => {
      const [item] = await tx.select().from(items).where(eq(items.id, itemId));
      if (!item) throw new NotFoundException();
      const rows = whereUsed(await loadBomsIn(tx), itemId);
      const ids = [...new Set(rows.flatMap((r) => [r.itemId, r.componentId]))];
      const found = ids.length ? await tx.select().from(items).where(inArray(items.id, ids)) : [];
      const brief = new Map(found.map((r) => [r.id, itemBrief(r)]));
      return {
        item: itemBrief(item),
        rows: rows.map((r) => ({
          item: brief.get(r.itemId)!,
          level: r.level,
          component: brief.get(r.componentId)!,
          qty: r.qty,
          baseQty: r.baseQty,
        })),
      };
    });
  }

  private async namesIn(tx: Transaction, ids: string[]) {
    const rows = await tx
      .select({ id: items.id, name: items.name })
      .from(items)
      .where(inArray(items.id, [...new Set(ids)]));
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}
