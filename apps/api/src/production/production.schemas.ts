import {
  COSTING_BASES,
  ITEM_KINDS,
  MonthSchema,
  PROCESS_KINDS,
  PRODUCTION_PLAN_STATUSES,
  STEP_STATUSES,
  QuantitySchema,
  TRADE_DOC_KINDS,
  WORK_ORDER_STATUSES,
} from '@wellbuddy/shared';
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

// ── 생산계획(MPS)·MRP ────────────────────────────────────

const IsoDateQuery = z.iso.date({ error: '날짜 형식은 YYYY-MM-DD 입니다.' }).optional();

export const PlanListQuerySchema = z.object({
  from: IsoDateQuery,
  to: IsoDateQuery,
  status: z.enum(PRODUCTION_PLAN_STATUSES).optional(),
});

export const ProductionPlanSchema = z.object({
  id: z.uuid(),
  item: ProductionItemSchema,
  planDate: z.string(),
  qty: z.number(),
  status: z.enum(PRODUCTION_PLAN_STATUSES),
  statusLabel: z.string(),
  memo: z.string().nullable(),
  /** 가져온 주문서 */
  source: z
    .object({ docId: z.uuid(), docNo: z.string(), partnerName: z.string().nullable() })
    .nullable(),
});

export const PlanImportResultSchema = z.object({
  /** 새로 만든 계획 수 */
  created: z.number().int(),
});

export const MrpQuerySchema = z.object({ from: IsoDateQuery, to: IsoDateQuery });

export const MrpResultSchema = z.object({
  from: z.string().nullable(),
  to: z.string().nullable(),
  /** 들어간 생산계획 수 */
  plans: z.number().int(),
  rows: z.array(
    z.object({
      item: ProductionItemSchema,
      /** make: 생산 제안, buy: 구매 제안 */
      kind: z.enum(['make', 'buy']),
      /** 하위 단계 코드(최상위 0) */
      level: z.number().int(),
      /** 총소요 */
      gross: z.number(),
      onHand: z.number(),
      /** 입고 예정(발주 미입고) */
      incoming: z.number(),
      /** 할당(작업지시가 아직 쓰지 않은 자재) */
      allocated: z.number(),
      safety: z.number(),
      /** 제안 수량(순소요) */
      net: z.number(),
      needBy: z.string(),
      /** 구매 제안의 최근 매입처 */
      supplier: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    }),
  ),
});

// ── 작업지시·자재출고·생산입고 ────────────────────────────

export const WorkOrderListQuerySchema = z.object({
  status: z.enum(WORK_ORDER_STATUSES).optional(),
  from: IsoDateQuery,
  to: IsoDateQuery,
});

const WorkOrderHeader = {
  id: z.uuid(),
  woNo: z.string(),
  qty: z.number(),
  startDate: z.string(),
  dueDate: z.string().nullable(),
  status: z.enum(WORK_ORDER_STATUSES),
  statusLabel: z.string(),
  memo: z.string().nullable(),
  item: ProductionItemSchema,
  /** 생산입고 누계 */
  receivedQty: z.number(),
  /** 남은 재공품 금액 */
  wip: z.number(),
};

export const WorkOrderListRowSchema = z.object({
  ...WorkOrderHeader,
  partnerName: z.string().nullable(),
});

const StepSchema = z.object({
  id: z.uuid(),
  seq: z.number().int(),
  processId: z.uuid(),
  name: z.string(),
  partnerName: z.string().nullable(),
  status: z.enum(STEP_STATUSES),
  statusLabel: z.string(),
  goodQty: z.number(),
  defectQty: z.number(),
  /** 불량률(%) */
  defectRate: z.number(),
  startedOn: z.string().nullable(),
  finishedOn: z.string().nullable(),
});

export const WorkOrderSchema = z.object({
  ...WorkOrderHeader,
  /** 공정(품목 라우팅에서 복사)과 일자별 실적 */
  steps: z.array(
    StepSchema.extend({
      logs: z.array(
        z.object({
          id: z.uuid(),
          logDate: z.string(),
          goodQty: z.number(),
          defectQty: z.number(),
          worker: z.string().nullable(),
          memo: z.string().nullable(),
        }),
      ),
    }),
  ),
  warehouse: z.object({ id: z.uuid(), name: z.string() }),
  materialWarehouse: z.object({ id: z.uuid(), name: z.string() }),
  plan: z.object({ id: z.uuid(), planDate: z.string() }).nullable(),
  /** 외주처(외주 가공 지시) */
  partner: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  completedAt: z.string().nullable(),
  materials: z.array(
    z.object({
      item: ProductionItemSchema,
      /** LOT·시리얼 관리 자재(자재출고에서 LOT 을 지정해야 한다) */
      trackLot: z.boolean(),
      requiredQty: z.number(),
      /** 출고·소모 누계 */
      issuedQty: z.number(),
      remainingQty: z.number(),
      bomQty: z.number(),
      bomBaseQty: z.number(),
      lossRate: z.number(),
    }),
  ),
  docs: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(TRADE_DOC_KINDS),
      kindLabel: z.string(),
      docNo: z.string(),
      docDate: z.string(),
      status: z.string(),
      /** 생산입고 수량(자재출고는 null) */
      receiptQty: z.number().nullable(),
      costEntry: z.object({ id: z.uuid(), number: z.string(), status: z.string() }).nullable(),
    }),
  ),
});

export const WorkOrderDocResultSchema = z.object({
  doc: z.object({ id: z.uuid(), kind: z.enum(TRADE_DOC_KINDS), docNo: z.string() }),
  workOrder: WorkOrderSchema,
});

// ── 외주 현황 ────────────────────────────────────────────

export const OutsourcingQuerySchema = z.object({
  status: z.enum(WORK_ORDER_STATUSES).optional(),
});

export const OutsourcingRowSchema = z.object({
  partner: z.object({ id: z.uuid(), name: z.string() }),
  workOrder: z.object({
    id: z.uuid(),
    woNo: z.string(),
    qty: z.number(),
    startDate: z.string(),
    dueDate: z.string().nullable(),
    status: z.enum(WORK_ORDER_STATUSES),
    statusLabel: z.string(),
    memo: z.string().nullable(),
    item: ProductionItemSchema,
    receivedQty: z.number(),
    /** 외주처에 남은 사급 자재 금액(재공품) */
    wip: z.number(),
  }),
  /** 외주가공비 누계(공급가액) */
  fees: z.number(),
  materials: z.array(
    z.object({
      item: ProductionItemSchema,
      /** 외주처로 보낸 수량 */
      issuedQty: z.number(),
      /** 외주처에 남은 수량(보낸 양 − 입고분 소요량) */
      atPartnerQty: z.number(),
    }),
  ),
});

// ── 공정·라우팅·진행 보드 ─────────────────────────────────

export const ProcessSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(PROCESS_KINDS),
  kindLabel: z.string(),
  partner: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  memo: z.string().nullable(),
  isActive: z.boolean(),
});

export const RoutingSchema = z.object({
  item: ProductionItemSchema,
  steps: z.array(
    z.object({ seq: z.number().int(), process: ProcessSchema, memo: z.string().nullable() }),
  ),
});

export const BoardRowSchema = z.object({
  id: z.uuid(),
  woNo: z.string(),
  qty: z.number(),
  startDate: z.string(),
  dueDate: z.string().nullable(),
  status: z.enum(WORK_ORDER_STATUSES),
  statusLabel: z.string(),
  memo: z.string().nullable(),
  item: ProductionItemSchema,
  receivedQty: z.number(),
  steps: z.array(StepSchema),
});

// ── 제조원가 계산·명세서 ─────────────────────────────────

const CostingStatusSchema = z.object({
  month: z.string(),
  basis: z.enum(COSTING_BASES),
  basisLabel: z.string(),
  processingTotal: z.number(),
  receiptCount: z.number().int(),
  entry: z.object({ id: z.uuid(), number: z.string(), status: z.string() }).nullable(),
  calculatedAt: z.string(),
  calculatedByName: z.string().nullable(),
  /** 계산한 뒤 가공비나 생산입고가 바뀌어 다시 계산해야 한다 */
  stale: z.boolean(),
});

export const CostingListSchema = z.array(CostingStatusSchema);

export const CostingPreviewSchema = z.object({
  month: z.string(),
  /** 500번대 계정별 순발생액(원가 대체 전표 제외) */
  pool: z.array(
    z.object({
      accountId: z.uuid(),
      code: z.string(),
      name: z.string(),
      amount: z.number(),
      class: z.enum(['material', 'labor', 'overhead']),
      classLabel: z.string(),
    }),
  ),
  poolTotal: z.number(),
  /** 그달 생산입고와 원가 구성 */
  receipts: z.array(
    z.object({
      moveId: z.uuid(),
      docId: z.uuid(),
      docNo: z.string(),
      date: z.string(),
      item: ProductionItemSchema,
      qty: z.number(),
      material: z.number(),
      outsourcing: z.number(),
      allocated: z.number(),
      total: z.number(),
    }),
  ),
  costing: CostingStatusSchema.nullable(),
});

export const ProductCostSchema = z.array(
  z.object({
    item: ProductionItemSchema,
    qty: z.number(),
    material: z.number(),
    outsourcing: z.number(),
    allocated: z.number(),
    total: z.number(),
    unitCost: z.number(),
  }),
);

export const MonthParamSchema = MonthSchema;

export const CostStatementQuerySchema = z.object({ from: MonthSchema, to: MonthSchema });

const StatementLineSchema = z.object({ code: z.string(), name: z.string(), amount: z.number() });

export const CostStatementSchema = z.object({
  from: z.string(),
  to: z.string(),
  material: z.object({
    consumed: z.number(),
    accounts: z.array(StatementLineSchema),
    total: z.number(),
  }),
  labor: z.object({ accounts: z.array(StatementLineSchema), total: z.number() }),
  overhead: z.object({
    accounts: z.array(StatementLineSchema),
    outsourcing: z.number(),
    total: z.number(),
  }),
  totalManufacturing: z.number(),
  openingWip: z.number(),
  semiConsumed: z.number(),
  subtotal: z.number(),
  closingWip: z.number(),
  otherTransfer: z.number(),
  completed: z.number(),
  /** 아직 재공품으로 대체하지 않은 가공비 */
  unallocated: z.number(),
});
