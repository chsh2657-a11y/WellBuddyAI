import type { ApprovalFormKind, LineStep, SavedFormField } from '@wellbuddy/shared';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './_columns.js';
import { tenantIsolationPolicy } from './_rls.js';
import { companies } from './companies.js';

const companyRef = () =>
  uuid()
    .notNull()
    .references(() => companies.id, { onDelete: 'cascade' });
const won = () => bigint({ mode: 'number' });

// ── 전자결재 설정(P5-03·04·05) ───────────────────────────

/** 결재선 템플릿: 단계(stage)·종류(결재·합의·참조)·결재자 지정 방법 */
export const approvalLineTemplates = pgTable(
  'approval_line_templates',
  {
    id: id(),
    companyId: companyRef(),
    name: text().notNull(),
    steps: jsonb().$type<LineStep[]>().notNull(),
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  () => [tenantIsolationPolicy()],
);

/** 결재 양식: 기본 양식 5종(회사마다 하나씩)과 사용자 정의 양식 */
export const approvalForms = pgTable(
  'approval_forms',
  {
    id: id(),
    companyId: companyRef(),
    kind: text().$type<ApprovalFormKind>().notNull(),
    name: text().notNull(),
    description: text(),
    /** 사용자 정의 양식의 항목 */
    fields: jsonb().$type<SavedFormField[]>().notNull().default([]),
    defaultTemplateId: uuid().references((): AnyPgColumn => approvalLineTemplates.id, {
      onDelete: 'set null',
    }),
    isActive: boolean().notNull().default(true),
    sortOrder: integer().notNull().default(100),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('approval_forms_builtin_uq')
      .on(t.companyId, t.kind)
      .where(sql`kind <> 'custom'`),
    check(
      'approval_forms_kind_ck',
      sql`kind in ('expense', 'proposal', 'leave', 'purchase_request', 'overtime', 'custom')`,
    ),
    tenantIsolationPolicy(),
  ],
);

/** 전결 규정: 양식(비면 전체)·금액 범위(이상·미만) → 결재선 템플릿 */
export const approvalRules = pgTable(
  'approval_rules',
  {
    id: id(),
    companyId: companyRef(),
    formId: uuid().references(() => approvalForms.id, { onDelete: 'cascade' }),
    minAmount: won(),
    maxAmount: won(),
    templateId: uuid()
      .notNull()
      .references(() => approvalLineTemplates.id, { onDelete: 'restrict' }),
    priority: integer().notNull().default(100),
    isActive: boolean().notNull().default(true),
    memo: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('approval_rules_company_idx').on(t.companyId, t.priority),
    check(
      'approval_rules_amount_ck',
      sql`(min_amount is null or min_amount >= 0) and (max_amount is null or max_amount >= 0)
        and (min_amount is null or max_amount is null or min_amount < max_amount)`,
    ),
    tenantIsolationPolicy(),
  ],
);
