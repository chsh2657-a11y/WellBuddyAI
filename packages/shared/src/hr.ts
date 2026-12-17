import { z } from 'zod';
import { EmailSchema } from './auth.js';
import type { INVITABLE_ROLES } from './company.js';
import { IsoDateSchema, WonSchema } from './journal.js';

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullish());
const optionalUuid = z.preprocess(emptyToNull, z.uuid().nullish());
const optionalDate = z.preprocess(emptyToNull, IsoDateSchema.nullish());

// ── 사원(P5-01) ──────────────────────────────────────────

export const EMPLOYEE_STATUSES = ['active', 'on_leave', 'resigned'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];
export const EMPLOYEE_STATUS_LABELS: Record<EmployeeStatus, string> = {
  active: '재직',
  on_leave: '휴직',
  resigned: '퇴사',
};

export const EMPLOYMENT_TYPES = ['regular', 'contract', 'daily'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  regular: '정규직',
  contract: '계약직',
  daily: '일용직',
};

export const PAY_TYPES = ['monthly', 'hourly'] as const;
export type PayType = (typeof PAY_TYPES)[number];
export const PAY_TYPE_LABELS: Record<PayType, string> = { monthly: '월급', hourly: '시급' };

export const GENDERS = ['M', 'F'] as const;
export type Gender = (typeof GENDERS)[number];
export const GENDER_LABELS: Record<Gender, string> = { M: '남', F: '여' };

/** 주민등록번호에서 읽은 생년월일·성별 */
export interface ResidentNoInfo {
  /** 하이픈을 넣은 표준 형식 900101-1234567 */
  formatted: string;
  birthDate: string;
  gender: Gender;
  foreigner: boolean;
}

/**
 * 주민등록번호(외국인등록번호 포함)를 읽는다. 앞 6자리 생년월일, 뒷자리 첫 숫자로 세기·성별을 정한다.
 *  1·2: 1900년대 내국인, 3·4: 2000년대 내국인, 5·6: 1900년대 외국인, 7·8: 2000년대 외국인, 9·0: 1800년대
 * 2020년 10월 이후 번호는 검증 숫자 규칙이 없어 검증 숫자는 보지 않는다. 형식이 틀리면 null.
 */
export function parseResidentNo(value: string): ResidentNoInfo | null {
  const digits = value.replace(/[\s-]/g, '');
  if (!/^\d{13}$/.test(digits)) return null;
  const g = Number(digits[6]);
  const century = [1800, 1900, 1900, 2000, 2000, 1900, 1900, 2000, 2000, 1800][g]!;
  const year = century + Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const day = Number(digits.slice(4, 6));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    formatted: `${digits.slice(0, 6)}-${digits.slice(6)}`,
    birthDate: `${year}-${digits.slice(2, 4)}-${digits.slice(4, 6)}`,
    gender: g % 2 === 1 ? 'M' : 'F',
    foreigner: g >= 5 && g <= 8,
  };
}

/** 화면 표시: 생년월일 6자리와 뒷자리 첫 숫자만 보인다(900101-1******) */
export function maskResidentNo(formatted: string): string {
  return `${formatted.slice(0, 8)}******`;
}

export const ResidentNoSchema = z
  .string()
  .trim()
  .refine((v) => parseResidentNo(v) !== null, {
    error: '주민등록번호 13자리를 확인해 주세요(예: 900101-1234567).',
  })
  .transform((v) => parseResidentNo(v)!.formatted);

const BankAccountSchema = z
  .string()
  .trim()
  .regex(/^[0-9-]{6,30}$/, { error: '계좌번호는 숫자와 - 만 입력해 주세요.' });

/** 사원 필드(기본값 없음). 부서·직급·직책·상태는 인사발령으로 바꾼다(만들 때는 첫 값) */
const EmployeeFields = z.object({
  /** 비우면 자동 부여(E0001 …) */
  empNo: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,20}$/, { error: '사번은 영문·숫자 20자 이내입니다.' })
      .nullish(),
  ),
  name: z.string().trim().min(1, { error: '이름을 입력해 주세요.' }).max(50),
  /** 로그인 사용자(회사 구성원)와 연결 */
  userId: optionalUuid,
  hireDate: IsoDateSchema,
  phone: optionalText(30),
  email: z.preprocess(emptyToNull, EmailSchema.nullish()),
  address: optionalText(200),
  /** 입력하면 암호화해 저장하고, 응답에는 가린 값만 보인다 */
  residentNo: z.preprocess(emptyToNull, ResidentNoSchema.nullish()),
  bankName: optionalText(30),
  bankAccount: z.preprocess(emptyToNull, BankAccountSchema.nullish()),
  accountHolder: optionalText(50),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  contractStart: optionalDate,
  contractEnd: optionalDate,
  payType: z.enum(PAY_TYPES),
  /** 월급이면 월 기본급, 시급이면 시급 */
  baseSalary: z.preprocess(emptyToNull, WonSchema.nullish()),
  /** 주 소정근로시간 */
  weeklyHours: z.preprocess(
    emptyToNull,
    z
      .number({ error: '근로시간을 숫자로 입력해 주세요.' })
      .min(0)
      .max(80, { error: '주 소정근로시간은 80시간 이하입니다.' })
      .nullish(),
  ),
  memo: optionalText(500),
});

const contractOrder = (v: { contractStart?: string | null; contractEnd?: string | null }) =>
  !v.contractStart || !v.contractEnd || v.contractStart <= v.contractEnd;
const contractOrderError = {
  error: '계약 종료일이 시작일보다 빠릅니다.',
  path: ['contractEnd'],
};

export const EmployeeInputSchema = EmployeeFields.extend({
  employmentType: EmployeeFields.shape.employmentType.default('regular'),
  payType: EmployeeFields.shape.payType.default('monthly'),
  /** 첫 부서·직급·직책(입사 발령으로 남긴다) */
  departmentId: optionalUuid,
  position: optionalText(30),
  title: optionalText(30),
}).refine(contractOrder, contractOrderError);
export type EmployeeInput = z.infer<typeof EmployeeInputSchema>;

export const EmployeeUpdateSchema = EmployeeFields.partial().refine(
  contractOrder,
  contractOrderError,
);
export type EmployeeUpdateInput = z.infer<typeof EmployeeUpdateSchema>;

export const EmployeeListQuerySchema = z.object({
  status: z.enum([...EMPLOYEE_STATUSES, 'all']).optional(),
  departmentId: z.uuid().optional(),
  q: z.string().trim().max(50).optional(),
});
export type EmployeeListQuery = z.infer<typeof EmployeeListQuerySchema>;

// ── 부양가족 ─────────────────────────────────────────────

export const DEPENDENT_RELATIONS = [
  'spouse',
  'child',
  'parent',
  'grandparent',
  'sibling',
  'other',
] as const;
export type DependentRelation = (typeof DEPENDENT_RELATIONS)[number];
export const DEPENDENT_RELATION_LABELS: Record<DependentRelation, string> = {
  spouse: '배우자',
  child: '자녀',
  parent: '부모',
  grandparent: '조부모',
  sibling: '형제자매',
  other: '기타',
};

const DependentFields = z.object({
  relation: z.enum(DEPENDENT_RELATIONS, { error: '관계를 선택해 주세요.' }),
  name: z.string().trim().min(1, { error: '이름을 입력해 주세요.' }).max(50),
  residentNo: z.preprocess(emptyToNull, ResidentNoSchema.nullish()),
  /** 장애인 공제 */
  disabled: z.boolean(),
  /** 동거 여부 */
  livesTogether: z.boolean(),
  memo: optionalText(200),
});
export const DependentInputSchema = DependentFields.extend({
  disabled: z.boolean().default(false),
  livesTogether: z.boolean().default(true),
});
export type DependentInput = z.infer<typeof DependentInputSchema>;
export const DependentUpdateSchema = DependentFields.partial();
export type DependentUpdateInput = z.infer<typeof DependentUpdateSchema>;

// ── 인사발령(P5-02) ──────────────────────────────────────

export const HR_ACTION_KINDS = [
  'hire',
  'transfer',
  'promotion',
  'leave',
  'return',
  'resign',
] as const;
export type HrActionKind = (typeof HR_ACTION_KINDS)[number];
export const HR_ACTION_KIND_LABELS: Record<HrActionKind, string> = {
  hire: '입사',
  transfer: '부서이동',
  promotion: '승진·보직',
  leave: '휴직',
  return: '복직',
  resign: '퇴사',
};

/** 입사 발령은 사원을 만들 때 자동으로 남긴다 */
export const HR_ACTION_INPUT_KINDS = HR_ACTION_KINDS.filter((k) => k !== 'hire') as [
  Exclude<HrActionKind, 'hire'>,
  ...Exclude<HrActionKind, 'hire'>[],
];

export const HrActionInputSchema = z
  .object({
    actionDate: IsoDateSchema,
    kind: z.enum(HR_ACTION_INPUT_KINDS, { error: '발령 구분을 선택해 주세요.' }),
    /** 비우면 그대로 둔다 */
    toDepartmentId: optionalUuid,
    toPosition: optionalText(30),
    toTitle: optionalText(30),
    memo: optionalText(200),
  })
  .refine((v) => v.kind !== 'transfer' || !!v.toDepartmentId, {
    error: '부서이동은 옮길 부서를 선택해 주세요.',
    path: ['toDepartmentId'],
  })
  .refine((v) => v.kind !== 'promotion' || !!v.toPosition || !!v.toTitle, {
    error: '승진·보직은 새 직급이나 직책을 입력해 주세요.',
    path: ['toPosition'],
  });
export type HrActionInput = z.infer<typeof HrActionInputSchema>;

export const HrActionListQuerySchema = z.object({
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
});
export type HrActionListQuery = z.infer<typeof HrActionListQuerySchema>;

// ── 조직(부서 계층·부서장) ───────────────────────────────

const OrgDepartmentFields = z.object({
  /** 비우면 자동 부여(D01 …) */
  code: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,20}$/, { error: '코드는 영문·숫자 20자 이내입니다.' })
      .nullish(),
  ),
  name: z.string().trim().min(1, { error: '부서명을 입력해 주세요.' }).max(50),
  parentId: optionalUuid,
  headEmployeeId: optionalUuid,
  sortOrder: z.number().int().min(0).max(9999),
  isActive: z.boolean(),
});
export const OrgDepartmentInputSchema = OrgDepartmentFields.extend({
  sortOrder: z.number().int().min(0).max(9999).default(0),
  isActive: z.boolean().default(true),
});
export type OrgDepartmentInput = z.infer<typeof OrgDepartmentInputSchema>;
export const OrgDepartmentUpdateSchema = OrgDepartmentFields.partial();
export type OrgDepartmentUpdateInput = z.infer<typeof OrgDepartmentUpdateSchema>;

/** 인사 메뉴에서 초대할 수 있는 역할(관리자·회계 담당은 설정 > 사용자에서 초대) */
export const HR_INVITABLE_ROLES = [
  'employee',
  'approver',
] as const satisfies readonly (typeof INVITABLE_ROLES)[number][];

export const EmployeeInviteSchema = z.object({
  role: z.enum(HR_INVITABLE_ROLES).default('employee'),
});
export type EmployeeInviteInput = z.infer<typeof EmployeeInviteSchema>;
