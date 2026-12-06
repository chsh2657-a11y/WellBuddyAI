import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './_columns.js';
import { tenantIsolationPolicy } from './_rls.js';
import { users } from './auth.js';
import { companies } from './companies.js';
import { items, quantity, tradeDocLines } from './sales.js';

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
