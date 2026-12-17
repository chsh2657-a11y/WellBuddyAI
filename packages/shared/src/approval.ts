import { z } from 'zod';
import { IsoDateSchema, WonSchema } from './journal.js';
import { QuantitySchema } from './sales.js';

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullish());
const optionalUuid = z.preprocess(emptyToNull, z.uuid().nullish());
const optionalWon = z.preprocess(emptyToNull, WonSchema.nullish());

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

// ── 결재 문서(P5-06·07) ──────────────────────────────────

export const APPROVAL_DOC_STATUSES = [
  'draft',
  'in_progress',
  'approved',
  'rejected',
  'withdrawn',
] as const;
export type ApprovalDocStatus = (typeof APPROVAL_DOC_STATUSES)[number];
export const APPROVAL_DOC_STATUS_LABELS: Record<ApprovalDocStatus, string> = {
  draft: '작성중',
  in_progress: '진행 중',
  approved: '승인',
  rejected: '반려',
  withdrawn: '회수',
};

/**
 * 결재 단계 상태
 *  - waiting: 아직 차례가 아님, pending: 결재할 차례, approved·rejected: 처리함,
 *  - skipped: 반려·회수로 처리하지 않고 끝남, done: 참조(그 단계에 이르러 알림을 받음)
 */
export const APPROVAL_STEP_STATUSES = [
  'waiting',
  'pending',
  'approved',
  'rejected',
  'skipped',
  'done',
] as const;
export type ApprovalStepStatus = (typeof APPROVAL_STEP_STATUSES)[number];
export const APPROVAL_STEP_STATUS_LABELS: Record<ApprovalStepStatus, string> = {
  waiting: '대기',
  pending: '결재 차례',
  approved: '승인',
  rejected: '반려',
  skipped: '건너뜀',
  done: '참조',
};

export const LEAVE_TYPES = ['annual', 'half_am', 'half_pm', 'sick', 'family', 'other'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];
export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  annual: '연차',
  half_am: '오전 반차',
  half_pm: '오후 반차',
  sick: '병가',
  family: '경조사',
  other: '기타',
};

export const OVERTIME_KINDS = ['overtime', 'night', 'holiday'] as const;
export type OvertimeKind = (typeof OVERTIME_KINDS)[number];
export const OVERTIME_KIND_LABELS: Record<OvertimeKind, string> = {
  overtime: '연장',
  night: '야간',
  holiday: '휴일',
};

/** 지출결의 줄에 붙이는 증빙(카드 승인·현금영수증·영수증) */
export const EXPENSE_EVIDENCE_KINDS = ['card', 'cash_receipt', 'receipt'] as const;
export type ExpenseEvidenceKind = (typeof EXPENSE_EVIDENCE_KINDS)[number];

const halfStep = (v: number) => Math.abs(v * 2 - Math.round(v * 2)) < 1e-9;

export const ExpenseContentSchema = z.object({
  lines: z
    .array(
      z.object({
        date: IsoDateSchema,
        description: z.string().trim().min(1, { error: '내용을 입력해 주세요.' }).max(100),
        /** 비용 계정(비우면 전표 초안을 만들 때 고른다) */
        accountId: optionalUuid,
        amount: WonSchema.min(1, { error: '금액을 입력해 주세요.' }),
        evidence: z.object({ kind: z.enum(EXPENSE_EVIDENCE_KINDS), id: z.uuid() }).nullish(),
      }),
    )
    .min(1, { error: '지출 내역을 한 줄 이상 넣어 주세요.' })
    .max(50),
  memo: optionalText(500),
});
export type ExpenseContent = z.infer<typeof ExpenseContentSchema>;

export const ProposalContentSchema = z.object({
  body: z.string().trim().min(1, { error: '품의 내용을 입력해 주세요.' }).max(5000),
  amount: optionalWon,
});
export type ProposalContent = z.infer<typeof ProposalContentSchema>;

export const LeaveContentSchema = z
  .object({
    leaveType: z.enum(LEAVE_TYPES),
    startDate: IsoDateSchema,
    endDate: IsoDateSchema,
    days: z
      .number({ error: '일수를 숫자로 입력해 주세요.' })
      .gt(0, { error: '일수는 0보다 커야 합니다.' })
      .max(365)
      .refine(halfStep, { error: '일수는 0.5일 단위입니다.' }),
    reason: optionalText(500),
  })
  .refine((v) => v.startDate <= v.endDate, {
    error: '휴가 종료일이 시작일보다 빠릅니다.',
    path: ['endDate'],
  })
  .refine((v) => !v.leaveType.startsWith('half') || (v.startDate === v.endDate && v.days === 0.5), {
    error: '반차는 하루, 0.5일입니다.',
    path: ['days'],
  });
export type LeaveContent = z.infer<typeof LeaveContentSchema>;

export const PurchaseRequestContentSchema = z.object({
  /** 거래처를 정하면 승인 때 발주서를 바로 만든다 */
  partnerId: optionalUuid,
  neededBy: z.preprocess(emptyToNull, IsoDateSchema.nullish()),
  lines: z
    .array(
      z.object({
        itemId: z.uuid({ error: '품목을 선택해 주세요.' }),
        qty: QuantitySchema,
        memo: optionalText(200),
      }),
    )
    .min(1, { error: '품목을 한 줄 이상 넣어 주세요.' })
    .max(100),
  reason: optionalText(500),
});
export type PurchaseRequestContent = z.infer<typeof PurchaseRequestContentSchema>;

export const OvertimeContentSchema = z.object({
  workDate: IsoDateSchema,
  kind: z.enum(OVERTIME_KINDS),
  hours: z
    .number({ error: '시간을 숫자로 입력해 주세요.' })
    .gt(0, { error: '시간은 0보다 커야 합니다.' })
    .max(24)
    .refine(halfStep, { error: '시간은 0.5시간 단위입니다.' }),
  reason: optionalText(500),
});
export type OvertimeContent = z.infer<typeof OvertimeContentSchema>;

export const CustomContentSchema = z.object({
  values: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
});
export type CustomContent = z.infer<typeof CustomContentSchema>;

/** 양식 종류별 내용 검사 */
export const APPROVAL_CONTENT_SCHEMAS: Record<ApprovalFormKind, z.ZodType> = {
  expense: ExpenseContentSchema,
  proposal: ProposalContentSchema,
  leave: LeaveContentSchema,
  purchase_request: PurchaseRequestContentSchema,
  overtime: OvertimeContentSchema,
  custom: CustomContentSchema,
};

/** 기안자가 고친 결재선(사람을 직접 고른다) */
export const ManualLineSchema = z
  .array(
    z.object({
      stage: z.number().int().min(1).max(20),
      kind: z.enum(APPROVAL_STEP_KINDS),
      userId: z.uuid({ error: '결재자를 선택해 주세요.' }),
    }),
  )
  .min(1)
  .max(30)
  .refine((steps) => steps.some((s) => s.kind !== 'cc'), {
    error: '결재나 합의 단계가 하나 이상 있어야 합니다.',
  });
export type ManualLine = z.infer<typeof ManualLineSchema>;

export const ApprovalDocInputSchema = z.object({
  formId: z.uuid({ error: '양식을 선택해 주세요.' }),
  title: z.string().trim().min(1, { error: '제목을 입력해 주세요.' }).max(100),
  /** 양식 종류에 맞는 내용(서버가 양식에 맞춰 검사) */
  content: z.unknown(),
  /** 비우면 전결 규정으로 자동 지정 */
  line: ManualLineSchema.nullish(),
  /** 첨부 파일(POST /files 로 올린 id) */
  attachmentIds: z.array(z.uuid()).max(20, { error: '첨부는 20개까지입니다.' }).optional(),
  /** 저장과 함께 상신 */
  submit: z.boolean().default(false),
});
export type ApprovalDocInput = z.infer<typeof ApprovalDocInputSchema>;

export const ApprovalDocUpdateSchema = z.object({
  title: z.string().trim().min(1, { error: '제목을 입력해 주세요.' }).max(100).optional(),
  content: z.unknown().optional(),
  /** null 이면 다시 자동 지정 */
  line: ManualLineSchema.nullish(),
  /** 보내면 첨부를 이 목록으로 바꾼다 */
  attachmentIds: z.array(z.uuid()).max(20, { error: '첨부는 20개까지입니다.' }).optional(),
});
export type ApprovalDocUpdateInput = z.infer<typeof ApprovalDocUpdateSchema>;

export const ApprovalActionSchema = z.object({ comment: optionalText(500) });
export type ApprovalActionInput = z.infer<typeof ApprovalActionSchema>;

export const ApprovalRejectSchema = z.object({
  comment: z.string().trim().min(1, { error: '반려 사유를 입력해 주세요.' }).max(500),
});
export type ApprovalRejectInput = z.infer<typeof ApprovalRejectSchema>;

export const APPROVAL_BOXES = [
  'pending',
  'in_progress',
  'done',
  'cc',
  'rejected',
  'drafts',
] as const;
export type ApprovalBox = (typeof APPROVAL_BOXES)[number];
export const APPROVAL_BOX_LABELS: Record<ApprovalBox, string> = {
  pending: '결재 대기',
  in_progress: '진행 중',
  done: '완료',
  cc: '참조',
  rejected: '반려',
  drafts: '임시 저장',
};

export const ApprovalInboxQuerySchema = z.object({
  box: z.enum(APPROVAL_BOXES).default('pending'),
  q: z.string().trim().max(50).optional(),
});
export type ApprovalInboxQuery = z.infer<typeof ApprovalInboxQuerySchema>;

export const DelegationInputSchema = z
  .object({
    delegateUserId: z.uuid({ error: '대결자를 선택해 주세요.' }),
    startDate: IsoDateSchema,
    endDate: IsoDateSchema,
    memo: optionalText(200),
  })
  .refine((v) => v.startDate <= v.endDate, {
    error: '부재 종료일이 시작일보다 빠릅니다.',
    path: ['endDate'],
  });
export type DelegationInput = z.infer<typeof DelegationInputSchema>;

/** 증빙센터 원클릭 지출결의(P5-10): 카드 승인·현금영수증·영수증 하나로 지출결의서 초안 */
export const ApprovalFromEvidenceSchema = z.object({
  kind: z.enum(EXPENSE_EVIDENCE_KINDS),
  id: z.uuid(),
});
export type ApprovalFromEvidenceInput = z.infer<typeof ApprovalFromEvidenceSchema>;

/** 증빙센터 표시용: 이 증빙들을 쓰는 지출결의(쉼표로 구분한 id, 최대 500개) */
export const ApprovalEvidenceRefsQuerySchema = z.object({
  ids: z
    .string()
    .max(20_000)
    .transform((v) => [
      ...new Set(
        v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ])
    .pipe(z.array(z.uuid()).max(500)),
});
export type ApprovalEvidenceRefsQuery = z.infer<typeof ApprovalEvidenceRefsQuerySchema>;

/** 결재가 끝난 휴가·연장근무 기록(P5-09, P6 근태가 이어 쓴다) */
export const ATTENDANCE_RECORD_KINDS = ['leave', 'overtime'] as const;
export type AttendanceRecordKind = (typeof ATTENDANCE_RECORD_KINDS)[number];
