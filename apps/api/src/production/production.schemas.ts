import { ITEM_KINDS, QuantitySchema } from '@wellbuddy/shared';
import { z } from 'zod';

/** 화면에 보여줄 품목 요약 */
export const ProductionItemSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  spec: z.string().nullable(),
  unit: z.string(),
  kind: z.enum(ITEM_KINDS),
  isActive: z.boolean(),
});

// ── BOM ──────────────────────────────────────────────────

export const BomListRowSchema = z.object({
  item: ProductionItemSchema,
  baseQty: z.number(),
  lineCount: z.number().int(),
  /** 다른 BOM 의 부품으로 쓰이는 품목(반제품) */
  isComponent: z.boolean(),
  memo: z.string().nullable(),
  updatedAt: z.string(),
});

export const BomSchema = z.object({
  item: ProductionItemSchema,
  /** BOM 이 아직 없으면 false(빈 줄) */
  exists: z.boolean(),
  baseQty: z.number(),
  memo: z.string().nullable(),
  updatedAt: z.string().nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      component: ProductionItemSchema,
      qty: z.number(),
      lossRate: z.number(),
      memo: z.string().nullable(),
      /** 부품에도 BOM 이 있다(반제품) */
      hasBom: z.boolean(),
    }),
  ),
});

/** 전개 한 줄(깊이 우선 순서: 부모 바로 아래에 자식) */
const ExplodedRowSchema = z.object({
  item: ProductionItemSchema,
  level: z.number().int(),
  /** 이 자리에서 필요한 수량 */
  qty: z.number(),
  /** BOM 에 적힌 부품 수량 */
  lineQty: z.number(),
  lossRate: z.number(),
  hasBom: z.boolean(),
});

export const BomExplosionSchema = z.object({
  item: ProductionItemSchema,
  qty: z.number(),
  /** 단계별 전개(깊이 우선) */
  rows: z.array(ExplodedRowSchema),
  /** 품목별 소요량 합계(하위 단계 코드 순) */
  totals: z.array(
    z.object({
      item: ProductionItemSchema,
      qty: z.number(),
      hasBom: z.boolean(),
      level: z.number().int(),
    }),
  ),
});

export const BomExplodeQuerySchema = z.object({
  qty: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? 1 : Number(v)))
    .pipe(QuantitySchema),
});

export const WhereUsedSchema = z.object({
  item: ProductionItemSchema,
  rows: z.array(
    z.object({
      /** 상위 품목 */
      item: ProductionItemSchema,
      level: z.number().int(),
      /** 상위 품목 BOM 에 적힌 부품 */
      component: ProductionItemSchema,
      qty: z.number(),
      baseQty: z.number(),
    }),
  ),
});
