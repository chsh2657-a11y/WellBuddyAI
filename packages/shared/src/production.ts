import { z } from 'zod';
import { IsoDateSchema } from './journal.js';
import { QuantitySchema } from './sales.js';

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullish());

// ── BOM(P4-01) ───────────────────────────────────────────

const hasTwoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

/** 로스율(%): 0 이상 100 미만, 소수 둘째 자리까지. 비우면 0 */
export const LossRateSchema = z
  .preprocess(
    emptyToNull,
    z
      .number({ error: '로스율을 숫자로 입력해 주세요.' })
      .min(0, { error: '로스율은 0% 이상입니다.' })
      .lt(100, { error: '로스율은 100% 미만이어야 합니다.' })
      .refine(hasTwoDecimals, { error: '로스율은 소수 둘째 자리까지 입력할 수 있습니다.' })
      .nullish(),
  )
  .transform((v) => v ?? 0);

export const BomLineInputSchema = z.object({
  componentItemId: z.uuid({ error: '부품을 선택해 주세요.' }),
  /** 기준 수량만큼 만들 때 드는 부품 수량 */
  qty: QuantitySchema,
  lossRate: LossRateSchema,
  memo: optionalText(200),
});
export type BomLineInput = z.infer<typeof BomLineInputSchema>;

export const BomInputSchema = z.object({
  /** 생산 기준 수량(기본 1) */
  baseQty: QuantitySchema.default(1),
  memo: optionalText(500),
  lines: z
    .array(BomLineInputSchema)
    .min(1, { error: '부품을 하나 이상 입력해 주세요.' })
    .max(200, { error: '한 BOM 에 부품은 200개까지 넣을 수 있습니다.' })
    .refine((lines) => new Set(lines.map((l) => l.componentItemId)).size === lines.length, {
      error: '같은 부품을 두 번 넣을 수 없습니다. 수량을 합쳐 한 줄로 입력해 주세요.',
    }),
});
export type BomInput = z.infer<typeof BomInputSchema>;

// ── 생산계획(MPS, P4-02) ─────────────────────────────────

export const PRODUCTION_PLAN_STATUSES = ['open', 'closed'] as const;
export type ProductionPlanStatus = (typeof PRODUCTION_PLAN_STATUSES)[number];
export const PRODUCTION_PLAN_STATUS_LABELS: Record<ProductionPlanStatus, string> = {
  open: '진행 중',
  closed: '완료',
};

/** 기본값이 없는 생산계획 필드(수정은 보낸 필드만 바꾼다) */
const ProductionPlanFields = z.object({
  itemId: z.uuid({ error: '품목을 선택해 주세요.' }),
  /** 납기 */
  planDate: IsoDateSchema,
  qty: QuantitySchema,
  memo: optionalText(200),
});

export const ProductionPlanInputSchema = ProductionPlanFields;
export type ProductionPlanInput = z.infer<typeof ProductionPlanInputSchema>;

export const ProductionPlanUpdateSchema = ProductionPlanFields.omit({ itemId: true })
  .extend({ status: z.enum(PRODUCTION_PLAN_STATUSES) })
  .partial();
export type ProductionPlanUpdateInput = z.infer<typeof ProductionPlanUpdateSchema>;
