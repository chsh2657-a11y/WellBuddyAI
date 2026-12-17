import {
  APPROVAL_FORM_KINDS,
  APPROVAL_STEP_KINDS,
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
