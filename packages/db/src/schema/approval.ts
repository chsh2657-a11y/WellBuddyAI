import type {
  ApprovalDocStatus,
  ApprovalFormKind,
  ApprovalStepKind,
  ApprovalStepStatus,
  LineAssigneeType,
  LineStep,
  ManualLine,
  SavedFormField,
} from '@wellbuddy/shared';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './_columns.js';
import { tenantIsolationPolicy } from './_rls.js';
import { departments } from './accounting-master.js';
import { users } from './auth.js';
import { companies } from './companies.js';
import { employees } from './hr.js';
import { journalEntries } from './journal.js';
import { tradeDocs } from './sales.js';
import { fileObjects } from './system.js';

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

// ── 결재 문서(P5-06~09) ──────────────────────────────────

/**
 * 결재 문서. 상신하면 결재선을 approval_steps 로 펼친다.
 * 최종 승인 뒤 자동 처리 결과(전표 초안·발주서)와 처리 오류를 남긴다.
 */
export const approvalDocs = pgTable(
  'approval_docs',
  {
    id: id(),
    companyId: companyRef(),
    /** AP-YYYYMMDD-NNN(상신일 기준, 작성중이면 작성일) */
    docNo: text().notNull(),
    formId: uuid()
      .notNull()
      .references(() => approvalForms.id, { onDelete: 'restrict' }),
    title: text().notNull(),
    drafterUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    drafterEmployeeId: uuid().references(() => employees.id, { onDelete: 'set null' }),
    departmentId: uuid().references(() => departments.id, { onDelete: 'set null' }),
    content: jsonb().$type<Record<string, unknown>>().notNull(),
    /** 전결 규정에 쓰는 금액 */
    amount: won().notNull().default(0),
    /** 기안자가 고친 결재선(없으면 상신 때 자동 지정) */
    manualLine: jsonb().$type<ManualLine>(),
    status: text().$type<ApprovalDocStatus>().notNull().default('draft'),
    currentStage: integer(),
    submittedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    resultEntryId: uuid().references(() => journalEntries.id, { onDelete: 'set null' }),
    resultTradeDocId: uuid().references(() => tradeDocs.id, { onDelete: 'set null' }),
    resultNote: text(),
    resultError: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('approval_docs_company_no_uq').on(t.companyId, t.docNo),
    index('approval_docs_company_status_idx').on(t.companyId, t.status),
    index('approval_docs_drafter_idx').on(t.drafterUserId, t.status),
    check(
      'approval_docs_status_ck',
      sql`status in ('draft', 'in_progress', 'approved', 'rejected', 'withdrawn')`,
    ),
    check('approval_docs_amount_ck', sql`amount >= 0`),
    tenantIsolationPolicy(),
  ],
);

/** 결재선 단계(사람마다 한 줄). 같은 stage 의 결재·합의는 병렬 */
export const approvalSteps = pgTable(
  'approval_steps',
  {
    id: id(),
    companyId: companyRef(),
    docId: uuid()
      .notNull()
      .references(() => approvalDocs.id, { onDelete: 'cascade' }),
    stage: integer().notNull(),
    kind: text().$type<ApprovalStepKind>().notNull(),
    approverUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** 어떻게 정해졌는지(부서장·대표·지정·직접) */
    assignee: text().$type<LineAssigneeType | 'manual'>().notNull(),
    status: text().$type<ApprovalStepStatus>().notNull().default('waiting'),
    /** 실제로 처리한 사람(대결이면 대결자) */
    actedByUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    actedAt: timestamp({ withTimezone: true }),
    comment: text(),
    /** 참조자가 읽은 때 */
    readAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('approval_steps_doc_idx').on(t.docId, t.stage),
    index('approval_steps_approver_idx').on(t.approverUserId, t.status),
    check('approval_steps_kind_ck', sql`kind in ('approve', 'agree', 'cc')`),
    check(
      'approval_steps_status_ck',
      sql`status in ('waiting', 'pending', 'approved', 'rejected', 'skipped', 'done')`,
    ),
    tenantIsolationPolicy(),
  ],
);

/** 부재 중 결재 위임(대결) */
export const approvalDelegations = pgTable(
  'approval_delegations',
  {
    id: id(),
    companyId: companyRef(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    delegateUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    startDate: date().notNull(),
    endDate: date().notNull(),
    memo: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index('approval_delegations_user_idx').on(t.userId, t.startDate),
    check('approval_delegations_range_ck', sql`start_date <= end_date`),
    check('approval_delegations_self_ck', sql`user_id <> delegate_user_id`),
    tenantIsolationPolicy(),
  ],
);

/** 결재 문서 첨부(P5-08) */
export const approvalAttachments = pgTable(
  'approval_attachments',
  {
    id: id(),
    companyId: companyRef(),
    docId: uuid()
      .notNull()
      .references(() => approvalDocs.id, { onDelete: 'cascade' }),
    fileId: uuid()
      .notNull()
      .references(() => fileObjects.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('approval_attachments_doc_file_uq').on(t.docId, t.fileId),
    tenantIsolationPolicy(),
  ],
);

// ── 알림(P5-07) ──────────────────────────────────────────

/** 앱 안 알림(상단 종). 이메일·푸시는 같은 내용으로 함께 보낸다 */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    companyId: companyRef(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text().notNull(),
    title: text().notNull(),
    body: text(),
    /** 누르면 갈 화면(/approval/docs/…) */
    link: text(),
    readAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.createdAt), tenantIsolationPolicy()],
);

/** 웹 푸시 구독(브라우저마다). 모바일 앱 토큰도 이 표를 쓴다(P6) */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: id(),
    companyId: companyRef(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text().notNull(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    userAgent: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint_uq').on(t.companyId, t.endpoint),
    index('push_subscriptions_user_idx').on(t.userId),
    tenantIsolationPolicy(),
  ],
);

// ── 근태 기록(P5-09, P6 근태가 이어 쓴다) ────────────────

/** 승인된 휴가·연장근무. 결재 문서 하나에 한 줄(같은 결재로 두 번 생기지 않는다) */
export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: id(),
    companyId: companyRef(),
    employeeId: uuid()
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    kind: text().$type<'leave' | 'overtime'>().notNull(),
    /** 휴가 종류(annual …) 또는 연장근무 구분(overtime …) */
    subKind: text().notNull(),
    startDate: date().notNull(),
    endDate: date().notNull(),
    days: numeric({ precision: 5, scale: 1, mode: 'number' }),
    hours: numeric({ precision: 5, scale: 1, mode: 'number' }),
    sourceDocId: uuid().references(() => approvalDocs.id, { onDelete: 'set null' }),
    memo: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('attendance_records_source_uq').on(t.sourceDocId),
    index('attendance_records_employee_idx').on(t.employeeId, t.startDate),
    check('attendance_records_kind_ck', sql`kind in ('leave', 'overtime')`),
    check('attendance_records_range_ck', sql`start_date <= end_date`),
    tenantIsolationPolicy(),
  ],
);
