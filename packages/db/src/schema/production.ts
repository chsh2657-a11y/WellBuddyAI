import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, quantity, updatedAt } from './_columns.js';
import { tenantIsolationPolicy } from './_rls.js';
import { users } from './auth.js';
import { companies } from './companies.js';
import { journalEntries } from './journal.js';
import { partners } from './accounting-master.js';
import { items, tradeDocLines, warehouses } from './sales.js';

const companyRef = () =>
  uuid()
    .notNull()
    .references(() => companies.id, { onDelete: 'cascade' });

// ── 생산(P4) ─────────────────────────────────────────────

/** BOM(자재명세서) 머리: 품목마다 하나. 부품에도 BOM 이 있으면 다단계로 전개한다 */
export const boms = pgTable(
  'boms',
  {
    id: id(),
    companyId: companyRef(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    /** 생산 기준 수량: 이만큼 만들 때 줄의 부품 수량이 든다 */
    baseQty: quantity().notNull().default(1),
    memo: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('boms_company_item_uq').on(t.companyId, t.itemId),
    check('boms_base_qty_ck', sql`base_qty > 0`),
    tenantIsolationPolicy(),
  ],
);

/** BOM 줄(부품) */
export const bomLines = pgTable(
  'bom_lines',
  {
    id: id(),
    companyId: companyRef(),
    bomId: uuid()
      .notNull()
      .references(() => boms.id, { onDelete: 'cascade' }),
    lineNo: integer().notNull(),
    componentItemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    qty: quantity().notNull(),
    /** 로스율(%) */
    lossRate: numeric({ precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
    memo: text(),
  },
  (t) => [
    uniqueIndex('bom_lines_component_uq').on(t.bomId, t.componentItemId),
    index('bom_lines_component_idx').on(t.companyId, t.componentItemId),
    check('bom_lines_qty_ck', sql`qty > 0`),
    check('bom_lines_loss_rate_ck', sql`loss_rate >= 0 and loss_rate < 100`),
    tenantIsolationPolicy(),
  ],
);

/** 생산계획(MPS, P4-02): 품목·납기·수량. 주문서 줄에서 가져오면 그 줄을 기억한다 */
export const productionPlans = pgTable(
  'production_plans',
  {
    id: id(),
    companyId: companyRef(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    /** 납기(완성해야 하는 날) */
    planDate: date().notNull(),
    qty: quantity().notNull(),
    /** open: 진행 중(MRP 에 들어간다), closed: 완료 */
    status: text().$type<'open' | 'closed'>().notNull().default('open'),
    /** 가져온 주문서 줄 */
    sourceLineId: uuid().references(() => tradeDocLines.id, { onDelete: 'set null' }),
    memo: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('production_plans_date_idx').on(t.companyId, t.planDate),
    index('production_plans_source_idx').on(t.sourceLineId),
    check('production_plans_qty_ck', sql`qty > 0`),
    check('production_plans_status_ck', sql`status in ('open', 'closed')`),
    tenantIsolationPolicy(),
  ],
);

/**
 * 작업지시(P4-04): 품목·수량·기간, 완성품 창고·자재 창고. 만들 때 BOM 1단계를 자재 목록으로 남긴다.
 * 자재출고·생산입고 문서(trade_docs.work_order_id)와 재고 이동(stock_moves.group_id)이 이 지시에 묶인다.
 */
export const workOrders = pgTable(
  'work_orders',
  {
    id: id(),
    companyId: companyRef(),
    /** WO-일자-순번 */
    woNo: text().notNull(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    qty: quantity().notNull(),
    startDate: date().notNull(),
    dueDate: date(),
    warehouseId: uuid()
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    materialWarehouseId: uuid()
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    planId: uuid().references(() => productionPlans.id, { onDelete: 'set null' }),
    /** 외주처(P4-06): 있으면 외주 가공 지시 */
    partnerId: uuid().references(() => partners.id, { onDelete: 'restrict' }),
    /** open: 진행 중, completed: 완료(마지막 생산입고가 남은 재공품을 모두 가져간다), cancelled: 취소 */
    status: text().$type<'open' | 'completed' | 'cancelled'>().notNull().default('open'),
    completedAt: timestamp({ withTimezone: true }),
    memo: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('work_orders_company_no_uq').on(t.companyId, t.woNo),
    index('work_orders_company_date_idx').on(t.companyId, t.startDate),
    index('work_orders_plan_idx').on(t.planId),
    check('work_orders_qty_ck', sql`qty > 0`),
    check('work_orders_status_ck', sql`status in ('open', 'completed', 'cancelled')`),
    tenantIsolationPolicy(),
  ],
);

/** 작업지시 자재(BOM 1단계 스냅샷): 지시 수량에 대한 소요량(로스율 포함) */
export const workOrderMaterials = pgTable(
  'work_order_materials',
  {
    id: id(),
    companyId: companyRef(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrders.id, { onDelete: 'cascade' }),
    lineNo: integer().notNull(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    requiredQty: quantity().notNull(),
    /** BOM 에 적힌 부품 수량·기준 수량·로스율(전개 근거) */
    bomQty: quantity().notNull(),
    bomBaseQty: quantity().notNull(),
    lossRate: numeric({ precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
  },
  (t) => [
    uniqueIndex('work_order_materials_uq').on(t.workOrderId, t.itemId),
    check('work_order_materials_qty_ck', sql`required_qty > 0`),
    tenantIsolationPolicy(),
  ],
);

// ── 공정(P4-07) ──────────────────────────────────────────

/** 공정 마스터: 재단·조립·도장 … 사내 공정이거나 외주 공정(기본 외주처) */
export const processes = pgTable(
  'processes',
  {
    id: id(),
    companyId: companyRef(),
    code: text().notNull(),
    name: text().notNull(),
    kind: text().$type<'internal' | 'outsourced'>().notNull().default('internal'),
    partnerId: uuid().references(() => partners.id, { onDelete: 'restrict' }),
    memo: text(),
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('processes_company_code_uq').on(t.companyId, t.code),
    check('processes_kind_ck', sql`kind in ('internal', 'outsourced')`),
    tenantIsolationPolicy(),
  ],
);

/** 품목 라우팅: 품목을 만드는 공정 순서 */
export const itemRoutings = pgTable(
  'item_routings',
  {
    id: id(),
    companyId: companyRef(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    seq: integer().notNull(),
    processId: uuid()
      .notNull()
      .references(() => processes.id, { onDelete: 'restrict' }),
    memo: text(),
  },
  (t) => [
    uniqueIndex('item_routings_seq_uq').on(t.itemId, t.seq),
    uniqueIndex('item_routings_process_uq').on(t.itemId, t.processId),
    tenantIsolationPolicy(),
  ],
);

/** 작업지시 공정: 만들 때 품목 라우팅을 복사한다. 양품·불량 누계와 상태 */
export const workOrderSteps = pgTable(
  'work_order_steps',
  {
    id: id(),
    companyId: companyRef(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrders.id, { onDelete: 'cascade' }),
    seq: integer().notNull(),
    processId: uuid()
      .notNull()
      .references(() => processes.id, { onDelete: 'restrict' }),
    name: text().notNull(),
    /** 외주 공정의 외주처 */
    partnerId: uuid().references(() => partners.id, { onDelete: 'restrict' }),
    /** pending: 대기, in_progress: 진행, done: 완료 */
    status: text().$type<'pending' | 'in_progress' | 'done'>().notNull().default('pending'),
    goodQty: quantity().notNull().default(0),
    defectQty: quantity().notNull().default(0),
    startedOn: date(),
    finishedOn: date(),
  },
  (t) => [
    uniqueIndex('work_order_steps_seq_uq').on(t.workOrderId, t.seq),
    check('work_order_steps_status_ck', sql`status in ('pending', 'in_progress', 'done')`),
    check('work_order_steps_qty_ck', sql`good_qty >= 0 and defect_qty >= 0`),
    tenantIsolationPolicy(),
  ],
);

/** 공정 실적: 일자별 양품·불량 */
export const workOrderStepLogs = pgTable(
  'work_order_step_logs',
  {
    id: id(),
    companyId: companyRef(),
    stepId: uuid()
      .notNull()
      .references(() => workOrderSteps.id, { onDelete: 'cascade' }),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrders.id, { onDelete: 'cascade' }),
    logDate: date().notNull(),
    goodQty: quantity().notNull().default(0),
    defectQty: quantity().notNull().default(0),
    worker: text(),
    memo: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('work_order_step_logs_step_idx').on(t.stepId, t.logDate),
    index('work_order_step_logs_wo_idx').on(t.workOrderId),
    check(
      'work_order_step_logs_qty_ck',
      sql`good_qty >= 0 and defect_qty >= 0 and good_qty + defect_qty > 0`,
    ),
    tenantIsolationPolicy(),
  ],
);

// ── 제조원가 계산(P4-08) ─────────────────────────────────

/**
 * 월별 제조원가 계산: 그달 500번대 가공비를 생산입고에 배부하고(stock_moves.allocated_cost)
 * 원가 대체 전표((차) 재공품 / (대) 500번대)를 남긴다. 다시 계산하면 이전 전표를 역분개하고 바꿔 쓴다.
 */
export const productionCostings = pgTable(
  'production_costings',
  {
    id: id(),
    companyId: companyRef(),
    /** YYYY-MM */
    month: text().notNull(),
    /** material: 재료비 비율, qty: 생산 수량 */
    basis: text().$type<'material' | 'qty'>().notNull(),
    processingTotal: bigint({ mode: 'number' }).notNull().default(0),
    receiptCount: integer().notNull().default(0),
    entryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
    /** 계산할 때의 가공비·배부 대상 요약(바뀌면 "다시 계산 필요") */
    signature: text().notNull(),
    calculatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    calculatedAt: createdAt(),
  },
  (t) => [
    uniqueIndex('production_costings_month_uq').on(t.companyId, t.month),
    check('production_costings_basis_ck', sql`basis in ('material', 'qty')`),
    check('production_costings_month_ck', sql`month ~ '^[0-9]{4}-[0-9]{2}$'`),
    tenantIsolationPolicy(),
  ],
);
