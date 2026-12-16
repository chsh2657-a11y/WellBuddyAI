import { z } from 'zod';
import { MonthSchema } from './assets.js';
import { IsoDateSchema, WonSchema } from './journal.js';
import { NonNegativeQuantitySchema, QuantitySchema } from './sales.js';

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

// ── 공정(P4-07) ──────────────────────────────────────────

export const PROCESS_KINDS = ['internal', 'outsourced'] as const;
export type ProcessKind = (typeof PROCESS_KINDS)[number];
export const PROCESS_KIND_LABELS: Record<ProcessKind, string> = {
  internal: '사내',
  outsourced: '외주',
};

export const STEP_STATUSES = ['pending', 'in_progress', 'done'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];
export const STEP_STATUS_LABELS: Record<StepStatus, string> = {
  pending: '대기',
  in_progress: '진행',
  done: '완료',
};

/** 기본값이 없는 공정 필드(수정은 보낸 필드만 바꾼다) */
const ProcessFields = z.object({
  /** 비우면 자동 부여(P01, P02 …) */
  code: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,20}$/, { error: '공정코드는 영문·숫자 20자 이내입니다.' })
      .nullish(),
  ),
  name: z.string().trim().min(1, { error: '공정명을 입력해 주세요.' }).max(50),
  kind: z.enum(PROCESS_KINDS),
  /** 외주 공정의 기본 외주처 */
  partnerId: optionalUuid,
  memo: optionalText(200),
  isActive: z.boolean(),
});

export const ProcessInputSchema = ProcessFields.extend({
  kind: ProcessFields.shape.kind.default('internal'),
  isActive: z.boolean().default(true),
});
export type ProcessInput = z.infer<typeof ProcessInputSchema>;
export const ProcessUpdateSchema = ProcessFields.partial();
export type ProcessUpdateInput = z.infer<typeof ProcessUpdateSchema>;

/** 품목 라우팅(공정 순서): 배열 순서가 공정 순서 */
export const RoutingInputSchema = z.object({
  steps: z
    .array(
      z.object({ processId: z.uuid({ error: '공정을 선택해 주세요.' }), memo: optionalText(200) }),
    )
    .max(30, { error: '공정은 30개까지 넣을 수 있습니다.' })
    .refine((steps) => new Set(steps.map((s) => s.processId)).size === steps.length, {
      error: '같은 공정을 두 번 넣을 수 없습니다.',
    }),
});
export type RoutingInput = z.infer<typeof RoutingInputSchema>;

/** 공정 실적 등록: 일자별 양품·불량 */
export const StepLogInputSchema = z
  .object({
    logDate: IsoDateSchema,
    goodQty: NonNegativeQuantitySchema.default(0),
    defectQty: NonNegativeQuantitySchema.default(0),
    worker: optionalText(50),
    memo: optionalText(200),
  })
  .refine((v) => v.goodQty + v.defectQty > 0, {
    error: '양품이나 불량 수량을 입력해 주세요.',
    path: ['goodQty'],
  });
export type StepLogInput = z.infer<typeof StepLogInputSchema>;

export const StepUpdateSchema = z.object({ status: z.enum(STEP_STATUSES) });
export type StepUpdateInput = z.infer<typeof StepUpdateSchema>;

// ── 제조원가 계산(P4-08) ─────────────────────────────────

export const COSTING_BASES = ['material', 'qty'] as const;
export type CostingBasis = (typeof COSTING_BASES)[number];
export const COSTING_BASIS_LABELS: Record<CostingBasis, string> = {
  material: '재료비 비율',
  qty: '생산 수량',
};

export const CostingRunSchema = z.object({
  month: MonthSchema,
  basis: z.enum(COSTING_BASES).default('material'),
});
export type CostingRunInput = z.infer<typeof CostingRunSchema>;
