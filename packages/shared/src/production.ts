import { z } from 'zod';
import { IsoDateSchema, WonSchema } from './journal.js';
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

// ── 작업지시(P4-04)·자재출고·생산입고(P4-05) ─────────────

export const WORK_ORDER_STATUSES = ['open', 'completed', 'cancelled'] as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];
export const WORK_ORDER_STATUS_LABELS: Record<WorkOrderStatus, string> = {
  open: '진행 중',
  completed: '완료',
  cancelled: '취소',
};

const optionalUuid = z.preprocess(emptyToNull, z.uuid().nullish());

/** 기본값이 없는 작업지시 필드(수정은 보낸 필드만 바꾼다) */
const WorkOrderFields = z.object({
  /** 만들 품목(BOM 이 있어야 한다) */
  itemId: z.uuid({ error: '품목을 선택해 주세요.' }),
  qty: QuantitySchema,
  startDate: IsoDateSchema,
  dueDate: z.preprocess(emptyToNull, IsoDateSchema.nullish()),
  /** 완성품을 넣을 창고(비우면 기본 창고) */
  warehouseId: optionalUuid,
  /** 자재를 꺼낼 창고(비우면 기본 창고) */
  materialWarehouseId: optionalUuid,
  /** 이 지시를 낳은 생산계획 */
  planId: optionalUuid,
  /** 외주처(P4-06): 있으면 외주 가공 지시(자재는 외주처로 사급, 생산입고에 외주가공비) */
  partnerId: optionalUuid,
  memo: optionalText(500),
});

export const WorkOrderInputSchema = WorkOrderFields;
export type WorkOrderInput = z.infer<typeof WorkOrderInputSchema>;

export const WorkOrderUpdateSchema = WorkOrderFields.omit({
  itemId: true,
  planId: true,
  partnerId: true,
}).partial();
export type WorkOrderUpdateInput = z.infer<typeof WorkOrderUpdateSchema>;

/** 자재출고: 줄을 비우면 남은 소요량을 모두 꺼낸다 */
export const WorkOrderIssueSchema = z.object({
  docDate: IsoDateSchema,
  /** 꺼낼 창고(비우면 작업지시의 자재 창고) */
  warehouseId: optionalUuid,
  memo: optionalText(500),
  lines: z
    .array(
      z.object({
        itemId: z.uuid({ error: '자재를 선택해 주세요.' }),
        qty: QuantitySchema,
        lotNo: optionalText(50),
      }),
    )
    .max(200)
    .optional(),
});
export type WorkOrderIssueInput = z.infer<typeof WorkOrderIssueSchema>;

/** 생산입고: 완성 수량을 넣고, 자재는 BOM 기준으로 자동 소모(출고한 만큼은 빼고) */
export const WorkOrderReceiptSchema = z.object({
  docDate: IsoDateSchema,
  qty: QuantitySchema,
  /** 넣을 창고(비우면 작업지시의 완성품 창고) */
  warehouseId: optionalUuid,
  lotNo: optionalText(50),
  /** BOM 기준 자재 자동 소모(기본 켬) */
  backflush: z.boolean().default(true),
  /** 이 입고로 작업지시를 완료한다(남은 재공품을 모두 이 입고에 넣는다) */
  complete: z.boolean().default(false),
  /** 외주 지시: 개당 가공단가(비우면 거래처별 구매단가). 공급가액이 외주가공비가 된다 */
  unitPrice: z.preprocess(emptyToNull, WonSchema.nullish()),
  /** 외주 지시: 증빙(비우면 세금계산서) */
  evidenceType: z.preprocess(
    emptyToNull,
    z.enum(['tax_invoice', 'invoice', 'card', 'cash_receipt', 'none']).nullish(),
  ),
  memo: optionalText(500),
});
export type WorkOrderReceiptInput = z.infer<typeof WorkOrderReceiptSchema>;
