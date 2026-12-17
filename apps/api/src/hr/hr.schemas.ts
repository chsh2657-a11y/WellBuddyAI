import {
  ATTENDANCE_RECORD_KINDS,
  DEPENDENT_RELATIONS,
  EMPLOYEE_STATUSES,
  EMPLOYMENT_TYPES,
  GENDERS,
  HR_ACTION_KINDS,
  PAY_TYPES,
  ROLES,
} from '@wellbuddy/shared';
import { z } from 'zod';

export const DepartmentBriefSchema = z.object({ id: z.uuid(), code: z.string(), name: z.string() });

/** 사원 요약(목록·조직도·결재선) */
export const EmployeeBriefSchema = z.object({
  id: z.uuid(),
  empNo: z.string(),
  name: z.string(),
  position: z.string().nullable(),
  title: z.string().nullable(),
});

/** 사원 목록 줄: 누구나(hr 조회) 볼 수 있는 연락처 수준 */
export const EmployeeListRowSchema = EmployeeBriefSchema.extend({
  department: DepartmentBriefSchema.nullable(),
  status: z.enum(EMPLOYEE_STATUSES),
  statusLabel: z.string(),
  hireDate: z.string(),
  resignDate: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  /** 로그인 사용자와 연결됐는지 */
  linked: z.boolean(),
});

export const DependentSchema = z.object({
  id: z.uuid(),
  relation: z.enum(DEPENDENT_RELATIONS),
  relationLabel: z.string(),
  name: z.string(),
  birthDate: z.string().nullable(),
  residentNoMasked: z.string().nullable(),
  disabled: z.boolean(),
  livesTogether: z.boolean(),
  memo: z.string().nullable(),
});

export const HrActionSchema = z.object({
  id: z.uuid(),
  employee: EmployeeBriefSchema,
  actionDate: z.string(),
  kind: z.enum(HR_ACTION_KINDS),
  kindLabel: z.string(),
  fromDepartment: DepartmentBriefSchema.nullable(),
  toDepartment: DepartmentBriefSchema.nullable(),
  fromPosition: z.string().nullable(),
  toPosition: z.string().nullable(),
  fromTitle: z.string().nullable(),
  toTitle: z.string().nullable(),
  fromStatus: z.enum(EMPLOYEE_STATUSES).nullable(),
  toStatus: z.enum(EMPLOYEE_STATUSES).nullable(),
  /** 발령일이 아직 오지 않았으면 false(그날 반영) */
  applied: z.boolean(),
  memo: z.string().nullable(),
  createdAt: z.string(),
});

/**
 * 인사카드. 개인정보·근로계약은 인사 관리 권한(hr 변경)이 있거나 본인일 때만 채운다(restricted=false).
 * 주민등록번호·계좌번호는 가린 값만 내려주고, 원문은 /sensitive 로 따로 본다(감사로그).
 */
export const EmployeeSchema = EmployeeListRowSchema.extend({
  restricted: z.boolean(),
  user: z.object({ id: z.uuid(), name: z.string(), email: z.string() }).nullable(),
  birthDate: z.string().nullable(),
  gender: z.enum(GENDERS).nullable(),
  residentNoMasked: z.string().nullable(),
  address: z.string().nullable(),
  bankName: z.string().nullable(),
  bankAccountMasked: z.string().nullable(),
  accountHolder: z.string().nullable(),
  employmentType: z.enum(EMPLOYMENT_TYPES).nullable(),
  contractStart: z.string().nullable(),
  contractEnd: z.string().nullable(),
  payType: z.enum(PAY_TYPES).nullable(),
  baseSalary: z.number().nullable(),
  weeklyHours: z.number().nullable(),
  memo: z.string().nullable(),
  dependents: z.array(DependentSchema),
  actions: z.array(HrActionSchema),
  /** 결재로 반영된 휴가·연장근무(P5-09, 본인·인사 관리만) */
  attendance: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(ATTENDANCE_RECORD_KINDS),
      subKind: z.string(),
      label: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      days: z.number().nullable(),
      hours: z.number().nullable(),
      memo: z.string().nullable(),
      sourceDocId: z.uuid().nullable(),
      sourceDocNo: z.string().nullable(),
    }),
  ),
});

export const EmployeeSensitiveSchema = z.object({
  residentNo: z.string().nullable(),
  bankAccount: z.string().nullable(),
  dependents: z.array(z.object({ id: z.uuid(), residentNo: z.string().nullable() })),
});

export const OrgDepartmentSchema = DepartmentBriefSchema.extend({
  parentId: z.uuid().nullable(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  head: EmployeeBriefSchema.nullable(),
  employees: z.array(EmployeeBriefSchema),
});

export const OrgChartSchema = z.object({
  departments: z.array(OrgDepartmentSchema),
  /** 부서가 없는 재직·휴직 사원 */
  unassigned: z.array(EmployeeBriefSchema),
});

export const HrMemberSchema = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  employee: EmployeeBriefSchema.nullable(),
});

export const EmployeeInviteResultSchema = z.object({
  /** 이미 구성원이라 바로 연결했으면 linked, 초대 메일을 보냈으면 invited */
  result: z.enum(['linked', 'invited']),
  email: z.string(),
});
