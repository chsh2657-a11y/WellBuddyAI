import type {
  DependentRelation,
  EmployeeStatus,
  EmploymentType,
  Gender,
  HrActionKind,
  PayType,
} from '@wellbuddy/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './_columns.js';
import { tenantIsolationPolicy } from './_rls.js';
import { departments } from './accounting-master.js';
import { users } from './auth.js';
import { companies } from './companies.js';

const companyRef = () =>
  uuid()
    .notNull()
    .references(() => companies.id, { onDelete: 'cascade' });
const won = () => bigint({ mode: 'number' });

// ── 인사(P5-01·02) ───────────────────────────────────────

/**
 * 사원 인사카드. 주민등록번호·계좌번호는 암호문만 저장한다(표시는 가린 값).
 * 주민등록번호는 같은 회사 안 중복을 막으려고 블라인드 인덱스(HMAC)를 함께 둔다.
 * 부서·직급·직책·상태는 인사발령(hr_actions)으로 바뀌고, 이 행에는 현재 값이 있다.
 */
export const employees = pgTable(
  'employees',
  {
    id: id(),
    companyId: companyRef(),
    empNo: text().notNull(),
    name: text().notNull(),
    /** 로그인 사용자(회사 구성원) */
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    departmentId: uuid().references(() => departments.id, { onDelete: 'restrict' }),
    /** 직급(사원·대리·과장 …) */
    position: text(),
    /** 직책(팀장·본부장 …) */
    title: text(),
    status: text().$type<EmployeeStatus>().notNull().default('active'),
    hireDate: date().notNull(),
    resignDate: date(),
    birthDate: date(),
    gender: text().$type<Gender>(),
    residentNoEnc: text(),
    residentNoHash: text(),
    /** 가린 표시용(900101-1******) */
    residentNoMasked: text(),
    phone: text(),
    email: text(),
    address: text(),
    bankName: text(),
    bankAccountEnc: text(),
    bankAccountLast4: text(),
    accountHolder: text(),
    employmentType: text().$type<EmploymentType>().notNull().default('regular'),
    contractStart: date(),
    contractEnd: date(),
    payType: text().$type<PayType>().notNull().default('monthly'),
    baseSalary: won(),
    weeklyHours: numeric({ precision: 4, scale: 1, mode: 'number' }),
    memo: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('employees_company_no_uq').on(t.companyId, t.empNo),
    uniqueIndex('employees_company_user_uq').on(t.companyId, t.userId),
    uniqueIndex('employees_company_resident_uq').on(t.companyId, t.residentNoHash),
    index('employees_company_dept_idx').on(t.companyId, t.departmentId),
    check('employees_status_ck', sql`status in ('active', 'on_leave', 'resigned')`),
    check('employees_employment_ck', sql`employment_type in ('regular', 'contract', 'daily')`),
    check('employees_pay_type_ck', sql`pay_type in ('monthly', 'hourly')`),
    check('employees_gender_ck', sql`gender is null or gender in ('M', 'F')`),
    check('employees_salary_ck', sql`base_salary is null or base_salary >= 0`),
    tenantIsolationPolicy(),
  ],
);

/** 부양가족(P7 급여의 가족공제에 쓴다) */
export const employeeDependents = pgTable(
  'employee_dependents',
  {
    id: id(),
    companyId: companyRef(),
    employeeId: uuid()
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    relation: text().$type<DependentRelation>().notNull(),
    name: text().notNull(),
    birthDate: date(),
    residentNoEnc: text(),
    residentNoMasked: text(),
    disabled: boolean().notNull().default(false),
    livesTogether: boolean().notNull().default(true),
    memo: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('employee_dependents_employee_idx').on(t.employeeId),
    check(
      'employee_dependents_relation_ck',
      sql`relation in ('spouse', 'child', 'parent', 'grandparent', 'sibling', 'other')`,
    ),
    tenantIsolationPolicy(),
  ],
);

/**
 * 인사발령: 입사·부서이동·승진·휴직·복직·퇴사. 발령 전 값(from)을 남겨 최근 발령을 되돌릴 수 있다.
 * 발령일이 오늘 이후면 applied=false 로 두었다가 그날이 되면 사원에 반영한다.
 */
export const hrActions = pgTable(
  'hr_actions',
  {
    id: id(),
    companyId: companyRef(),
    employeeId: uuid()
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    actionDate: date().notNull(),
    kind: text().$type<HrActionKind>().notNull(),
    fromDepartmentId: uuid().references(() => departments.id, { onDelete: 'restrict' }),
    toDepartmentId: uuid().references(() => departments.id, { onDelete: 'restrict' }),
    fromPosition: text(),
    toPosition: text(),
    fromTitle: text(),
    toTitle: text(),
    fromStatus: text().$type<EmployeeStatus>(),
    toStatus: text().$type<EmployeeStatus>(),
    applied: boolean().notNull().default(false),
    memo: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('hr_actions_employee_idx').on(t.employeeId, t.actionDate),
    index('hr_actions_company_date_idx').on(t.companyId, t.actionDate),
    check(
      'hr_actions_kind_ck',
      sql`kind in ('hire', 'transfer', 'promotion', 'leave', 'return', 'resign')`,
    ),
    tenantIsolationPolicy(),
  ],
);
