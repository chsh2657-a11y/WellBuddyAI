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
