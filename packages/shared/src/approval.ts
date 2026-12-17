import { z } from 'zod';
import { WonSchema } from './journal.js';

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullish());
const optionalUuid = z.preprocess(emptyToNull, z.uuid().nullish());

// ── 결재 양식(P5-03) ─────────────────────────────────────

export const APPROVAL_FORM_KINDS = [
  'expense',
  'proposal',
  'leave',
  'purchase_request',
  'overtime',
  'custom',
] as const;
export type ApprovalFormKind = (typeof APPROVAL_FORM_KINDS)[number];
export const APPROVAL_FORM_KIND_LABELS: Record<ApprovalFormKind, string> = {
  expense: '지출결의서',
  proposal: '품의서',
  leave: '휴가신청서',
  purchase_request: '구매요청서',
  overtime: '연장근무신청서',
  custom: '사용자 정의',
};
/** 회사마다 기본으로 만들어 두는 양식(순서대로) */
export const BUILTIN_FORM_KINDS = APPROVAL_FORM_KINDS.filter((k) => k !== 'custom') as Exclude<
  ApprovalFormKind,
  'custom'
>[];
export const BUILTIN_FORM_DESCRIPTIONS: Record<Exclude<ApprovalFormKind, 'custom'>, string> = {
  expense: '비용을 쓰고 정산을 요청합니다. 승인되면 전표 초안이 생깁니다.',
  proposal: '업무 추진·계약 등을 미리 승인받습니다.',
  leave: '연차·반차·병가 등을 신청합니다. 승인되면 근태에 반영됩니다.',
  purchase_request: '필요한 품목 구매를 요청합니다. 승인되면 발주서가 생깁니다.',
  overtime: '연장·휴일 근무를 신청합니다. 승인되면 근태에 반영됩니다.',
};

export const FORM_FIELD_TYPES = ['text', 'textarea', 'number', 'money', 'date', 'select'] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];
export const FORM_FIELD_TYPE_LABELS: Record<FormFieldType, string> = {
  text: '글',
  textarea: '긴 글',
  number: '숫자',
  money: '금액',
  date: '날짜',
  select: '선택',
};

export const FormFieldSchema = z
  .object({
    /** 문서 내용에서 값을 찾는 키(비우면 f1, f2 …) */
    key: z.preprocess(
      emptyToNull,
      z
        .string()
        .trim()
        .regex(/^[a-z][a-z0-9_]{0,29}$/, { error: '필드 키는 영문 소문자로 시작합니다.' })
        .nullish(),
    ),
    label: z.string().trim().min(1, { error: '항목 이름을 입력해 주세요.' }).max(30),
    type: z.enum(FORM_FIELD_TYPES),
    required: z.boolean().default(false),
    /** 선택형의 보기 */
    options: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
    /** 금액 필드 하나는 전결 규정의 금액이 된다 */
    isAmount: z.boolean().default(false),
  })
  .refine((f) => f.type !== 'select' || (f.options?.length ?? 0) > 0, {
    error: '선택형 항목은 보기를 하나 이상 넣어 주세요.',
    path: ['options'],
  });
export type FormField = z.infer<typeof FormFieldSchema>;
/** 저장된 필드(키가 채워짐) */
export type SavedFormField = Omit<FormField, 'key'> & { key: string };

const FormFieldsSchema = z
  .array(FormFieldSchema)
  .max(30, { error: '항목은 30개까지 넣을 수 있습니다.' })
  .refine((fs) => fs.filter((f) => f.isAmount).length <= 1, {
    error: '금액 기준 항목은 하나만 정할 수 있습니다.',
  })
  .refine((fs) => fs.every((f) => !f.isAmount || f.type === 'money'), {
    error: '금액 기준 항목은 금액형이어야 합니다.',
  });

const ApprovalFormFields = z.object({
  name: z.string().trim().min(1, { error: '양식 이름을 입력해 주세요.' }).max(50),
  description: optionalText(300),
  /** 사용자 정의 양식의 항목(기본 양식은 정해진 항목을 쓴다) */
  fields: FormFieldsSchema,
  /** 전결 규정에 맞는 것이 없을 때 쓰는 결재선 */
  defaultTemplateId: optionalUuid,
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(999),
});
export const ApprovalFormInputSchema = ApprovalFormFields.extend({
  fields: FormFieldsSchema.min(1, { error: '항목을 하나 이상 넣어 주세요.' }),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(100),
});
export type ApprovalFormInput = z.infer<typeof ApprovalFormInputSchema>;
export const ApprovalFormUpdateSchema = ApprovalFormFields.partial();
export type ApprovalFormUpdateInput = z.infer<typeof ApprovalFormUpdateSchema>;

// ── 결재선(P5-04) ────────────────────────────────────────

export const APPROVAL_STEP_KINDS = ['approve', 'agree', 'cc'] as const;
export type ApprovalStepKind = (typeof APPROVAL_STEP_KINDS)[number];
export const APPROVAL_STEP_KIND_LABELS: Record<ApprovalStepKind, string> = {
  approve: '결재',
  agree: '합의',
  cc: '참조',
};

/**
 * 결재자 지정 방법
 *  - dept_head: 기안자 부서의 부서장(기안자가 부서장이면 상위 부서장)
 *  - parent_dept_head: 그 위 부서장
 *  - owner: 대표 관리자
 *  - user: 정한 사람
 */
export const LINE_ASSIGNEE_TYPES = ['dept_head', 'parent_dept_head', 'owner', 'user'] as const;
export type LineAssigneeType = (typeof LINE_ASSIGNEE_TYPES)[number];
export const LINE_ASSIGNEE_TYPE_LABELS: Record<LineAssigneeType, string> = {
  dept_head: '부서장',
  parent_dept_head: '상위 부서장',
  owner: '대표',
  user: '지정한 사람',
};

export const LineStepSchema = z
  .object({
    /** 같은 단계의 결재·합의는 동시에(병렬), 단계는 차례로 진행한다 */
    stage: z.number().int().min(1).max(20),
    kind: z.enum(APPROVAL_STEP_KINDS),
    assignee: z.enum(LINE_ASSIGNEE_TYPES),
    userId: optionalUuid,
  })
  .refine((s) => s.assignee !== 'user' || !!s.userId, {
    error: '결재자를 선택해 주세요.',
    path: ['userId'],
  });
export type LineStep = z.infer<typeof LineStepSchema>;

const LineStepsSchema = z
  .array(LineStepSchema)
  .min(1, { error: '결재 단계를 하나 이상 넣어 주세요.' })
  .max(20, { error: '결재 단계는 20개까지 넣을 수 있습니다.' })
  .refine((steps) => steps.some((s) => s.kind !== 'cc'), {
    error: '결재나 합의 단계가 하나 이상 있어야 합니다.',
  });

const LineTemplateFields = z.object({
  name: z.string().trim().min(1, { error: '결재선 이름을 입력해 주세요.' }).max(50),
  steps: LineStepsSchema,
  isActive: z.boolean(),
});
export const LineTemplateInputSchema = LineTemplateFields.extend({
  isActive: z.boolean().default(true),
});
export type LineTemplateInput = z.infer<typeof LineTemplateInputSchema>;
export const LineTemplateUpdateSchema = LineTemplateFields.partial();
export type LineTemplateUpdateInput = z.infer<typeof LineTemplateUpdateSchema>;

// ── 전결 규정(P5-05) ─────────────────────────────────────

const optionalWon = z.preprocess(emptyToNull, WonSchema.nullish());

const amountOrder = (v: { minAmount?: number | null; maxAmount?: number | null }) =>
  v.minAmount == null || v.maxAmount == null || v.minAmount < v.maxAmount;
const amountOrderError = {
  error: '금액 범위의 끝이 시작보다 커야 합니다.',
  path: ['maxAmount'],
};

const ApprovalRuleFields = z.object({
  /** 비우면 모든 양식 */
  formId: optionalUuid,
  /** 이 금액 이상(비우면 제한 없음) */
  minAmount: optionalWon,
  /** 이 금액 미만(비우면 제한 없음) */
  maxAmount: optionalWon,
  templateId: z.uuid({ error: '결재선을 선택해 주세요.' }),
  /** 작을수록 먼저 본다 */
  priority: z.number().int().min(0).max(999),
  isActive: z.boolean(),
  memo: optionalText(200),
});
export const ApprovalRuleInputSchema = ApprovalRuleFields.extend({
  priority: z.number().int().min(0).max(999).default(100),
  isActive: z.boolean().default(true),
}).refine(amountOrder, amountOrderError);
export type ApprovalRuleInput = z.infer<typeof ApprovalRuleInputSchema>;
export const ApprovalRuleUpdateSchema = ApprovalRuleFields.partial().refine(
  amountOrder,
  amountOrderError,
);
export type ApprovalRuleUpdateInput = z.infer<typeof ApprovalRuleUpdateSchema>;

export const LinePreviewQuerySchema = z.object({
  formId: z.uuid(),
  amount: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
});
export type LinePreviewQuery = z.infer<typeof LinePreviewQuerySchema>;
