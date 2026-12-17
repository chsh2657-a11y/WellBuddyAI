import {
  APPROVAL_DOC_STATUSES,
  APPROVAL_FORM_KINDS,
  APPROVAL_STEP_KINDS,
  APPROVAL_STEP_STATUSES,
  FORM_FIELD_TYPES,
  LINE_ASSIGNEE_TYPES,
} from '@wellbuddy/shared';
import { z } from 'zod';

export const PersonSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  position: z.string().nullable(),
  title: z.string().nullable(),
  department: z.string().nullable(),
});

export const SavedFormFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(FORM_FIELD_TYPES),
  required: z.boolean(),
  options: z.array(z.string()).optional(),
  isAmount: z.boolean(),
});

export const ApprovalFormSchema = z.object({
  id: z.uuid(),
  kind: z.enum(APPROVAL_FORM_KINDS),
  kindLabel: z.string(),
  builtin: z.boolean(),
  name: z.string(),
  description: z.string().nullable(),
  fields: z.array(SavedFormFieldSchema),
  defaultTemplate: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
});

export const LineTemplateSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  isActive: z.boolean(),
  steps: z.array(
    z.object({
      stage: z.number().int(),
      kind: z.enum(APPROVAL_STEP_KINDS),
      kindLabel: z.string(),
      assignee: z.enum(LINE_ASSIGNEE_TYPES),
      assigneeLabel: z.string(),
      user: PersonSchema.nullable(),
    }),
  ),
});

export const ApprovalRuleSchema = z.object({
  id: z.uuid(),
  form: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  minAmount: z.number().nullable(),
  maxAmount: z.number().nullable(),
  template: z.object({ id: z.uuid(), name: z.string() }),
  priority: z.number().int(),
  isActive: z.boolean(),
  memo: z.string().nullable(),
});

export const LinePreviewSchema = z.object({
  rule: z.object({ id: z.uuid(), memo: z.string().nullable() }).nullable(),
  template: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  steps: z.array(
    z.object({
      stage: z.number().int(),
      kind: z.enum(APPROVAL_STEP_KINDS),
      kindLabel: z.string(),
      assignee: z.enum(LINE_ASSIGNEE_TYPES),
      assigneeLabel: z.string(),
      user: PersonSchema,
    }),
  ),
  skipped: z.array(
    z.object({
      stage: z.number().int(),
      kind: z.enum(APPROVAL_STEP_KINDS),
      kindLabel: z.string(),
      assigneeLabel: z.string(),
      reason: z.string(),
    }),
  ),
});

// ── 결재 문서 ────────────────────────────────────────────

export const ApprovalDocSchema = z.object({
  id: z.uuid(),
  docNo: z.string(),
  title: z.string(),
  form: z.object({
    id: z.uuid(),
    kind: z.enum(APPROVAL_FORM_KINDS),
    kindLabel: z.string(),
    name: z.string(),
    fields: z.array(SavedFormFieldSchema),
  }),
  status: z.enum(APPROVAL_DOC_STATUSES),
  statusLabel: z.string(),
  amount: z.number(),
  content: z.record(z.string(), z.unknown()),
  drafter: PersonSchema,
  department: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  currentStage: z.number().int().nullable(),
  createdAt: z.string(),
  submittedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  manualLine: z
    .array(
      z.object({
        stage: z.number().int(),
        kind: z.enum(APPROVAL_STEP_KINDS),
        kindLabel: z.string(),
        user: PersonSchema,
      }),
    )
    .nullable(),
  steps: z.array(
    z.object({
      id: z.uuid(),
      stage: z.number().int(),
      kind: z.enum(APPROVAL_STEP_KINDS),
      kindLabel: z.string(),
      status: z.enum(APPROVAL_STEP_STATUSES),
      statusLabel: z.string(),
      approver: PersonSchema,
      actedBy: PersonSchema.nullable(),
      delegated: z.boolean(),
      actedAt: z.string().nullable(),
      comment: z.string().nullable(),
      read: z.boolean(),
    }),
  ),
  attachments: z.array(
    z.object({
      id: z.uuid(),
      filename: z.string(),
      mimeType: z.string(),
      sizeBytes: z.number(),
    }),
  ),
  result: z.object({
    entryId: z.uuid().nullable(),
    tradeDocId: z.uuid().nullable(),
    note: z.string().nullable(),
    error: z.string().nullable(),
  }),
  my: z.object({
    stepId: z.uuid().nullable(),
    delegatedFor: PersonSchema.nullable(),
    canEdit: z.boolean(),
    canWithdraw: z.boolean(),
    canRedraft: z.boolean(),
    canReprocess: z.boolean(),
  }),
});

export const InboxRowSchema = z.object({
  id: z.uuid(),
  docNo: z.string(),
  title: z.string(),
  form: z.object({ id: z.uuid(), name: z.string(), kind: z.enum(APPROVAL_FORM_KINDS) }),
  drafter: z.object({ id: z.uuid(), name: z.string() }),
  status: z.enum(APPROVAL_DOC_STATUSES),
  statusLabel: z.string(),
  amount: z.number(),
  submittedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  updatedAt: z.string(),
  waitingFor: z.array(z.string()),
  unread: z.boolean(),
});

export const InboxCountsSchema = z.object({
  pending: z.number().int(),
  ccUnread: z.number().int(),
});

export const DelegationSchema = z.object({
  id: z.uuid(),
  user: PersonSchema,
  delegate: PersonSchema,
  startDate: z.string(),
  endDate: z.string(),
  memo: z.string().nullable(),
  /** 내가 맡긴 것인지(아니면 내가 맡은 것) */
  mine: z.boolean(),
  active: z.boolean(),
});

export const LookupsSchema = z.object({
  accounts: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })),
  items: z.array(
    z.object({
      id: z.uuid(),
      code: z.string(),
      name: z.string(),
      unit: z.string(),
      purchasePrice: z.number().nullable(),
    }),
  ),
  partners: z.array(z.object({ id: z.uuid(), name: z.string() })),
});

export const EvidenceRefSchema = z.object({
  evidenceId: z.uuid(),
  docId: z.uuid(),
  docNo: z.string(),
  title: z.string(),
  status: z.enum(APPROVAL_DOC_STATUSES),
  statusLabel: z.string(),
});
