import type {
  ApprovalFormKind,
  ApprovalStepKind,
  FormFieldType,
  LineAssigneeType,
} from '@wellbuddy/shared';

export const APPROVAL_KEY = ['approval'];
export const FORMS_KEY = ['approval', 'forms'];
export const TEMPLATES_KEY = ['approval', 'line-templates'];
export const RULES_KEY = ['approval', 'rules'];

export interface Person {
  id: string;
  name: string;
  email: string;
  position: string | null;
  title: string | null;
  department: string | null;
}

export interface SavedField {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options?: string[];
  isAmount: boolean;
}

export interface ApprovalForm {
  id: string;
  kind: ApprovalFormKind;
  kindLabel: string;
  builtin: boolean;
  name: string;
  description: string | null;
  fields: SavedField[];
  defaultTemplate: { id: string; name: string } | null;
  isActive: boolean;
  sortOrder: number;
}

export interface LineTemplate {
  id: string;
  name: string;
  isActive: boolean;
  steps: {
    stage: number;
    kind: ApprovalStepKind;
    kindLabel: string;
    assignee: LineAssigneeType;
    assigneeLabel: string;
    user: Person | null;
  }[];
}

export interface ApprovalRule {
  id: string;
  form: { id: string; name: string } | null;
  minAmount: number | null;
  maxAmount: number | null;
  template: { id: string; name: string };
  priority: number;
  isActive: boolean;
  memo: string | null;
}

export interface LinePreview {
  rule: { id: string; memo: string | null } | null;
  template: { id: string; name: string } | null;
  steps: {
    stage: number;
    kind: ApprovalStepKind;
    kindLabel: string;
    assignee: LineAssigneeType;
    assigneeLabel: string;
    user: Person;
  }[];
  skipped: { stage: number; kindLabel: string; assigneeLabel: string; reason: string }[];
}

/** "김대표 대표" 처럼 이름 뒤에 직책(없으면 직급) */
export function personLabel(p: Pick<Person, 'name' | 'position' | 'title'>): string {
  const rank = p.title ?? p.position;
  return rank ? `${p.name} ${rank}` : p.name;
}

export const DOCS_KEY = ['approval', 'docs'];
export const INBOX_KEY = ['approval', 'inbox'];

export interface ApprovalDoc {
  id: string;
  docNo: string;
  title: string;
  form: {
    id: string;
    kind: import('@wellbuddy/shared').ApprovalFormKind;
    kindLabel: string;
    name: string;
    fields: SavedField[];
  };
  status: import('@wellbuddy/shared').ApprovalDocStatus;
  statusLabel: string;
  amount: number;
  content: Record<string, unknown>;
  drafter: Person;
  department: { id: string; name: string } | null;
  currentStage: number | null;
  createdAt: string;
  submittedAt: string | null;
  completedAt: string | null;
  manualLine: { stage: number; kind: ApprovalStepKind; kindLabel: string; user: Person }[] | null;
  steps: {
    id: string;
    stage: number;
    kind: ApprovalStepKind;
    kindLabel: string;
    status: import('@wellbuddy/shared').ApprovalStepStatus;
    statusLabel: string;
    approver: Person;
    actedBy: Person | null;
    delegated: boolean;
    actedAt: string | null;
    comment: string | null;
    read: boolean;
  }[];
  attachments: { id: string; filename: string; mimeType: string; sizeBytes: number }[];
  result: {
    entryId: string | null;
    tradeDocId: string | null;
    note: string | null;
    error: string | null;
  };
  my: {
    stepId: string | null;
    delegatedFor: Person | null;
    canEdit: boolean;
    canWithdraw: boolean;
    canRedraft: boolean;
    canReprocess: boolean;
  };
}

export interface InboxRow {
  id: string;
  docNo: string;
  title: string;
  form: { id: string; name: string; kind: import('@wellbuddy/shared').ApprovalFormKind };
  drafter: { id: string; name: string };
  status: import('@wellbuddy/shared').ApprovalDocStatus;
  statusLabel: string;
  amount: number;
  submittedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  waitingFor: string[];
  unread: boolean;
}

export interface Delegation {
  id: string;
  user: Person;
  delegate: Person;
  startDate: string;
  endDate: string;
  memo: string | null;
  mine: boolean;
  active: boolean;
}

export interface Lookups {
  accounts: { id: string; code: string; name: string }[];
  items: { id: string; code: string; name: string; unit: string; purchasePrice: number | null }[];
  partners: { id: string; name: string }[];
}

export const STATUS_BADGE: Record<
  import('@wellbuddy/shared').ApprovalDocStatus,
  'default' | 'success' | 'danger' | 'muted' | 'warning'
> = {
  draft: 'muted',
  in_progress: 'default',
  approved: 'success',
  rejected: 'danger',
  withdrawn: 'warning',
};

/** 2026-12-17T01:23:45Z → 2026-12-17 10:23(한국 시각) */
export function kstDateTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(Date.parse(iso) + 9 * 3_600_000).toISOString();
  return `${d.slice(0, 10)} ${d.slice(11, 16)}`;
}
