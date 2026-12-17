import type { DependentRelation, EmployeeStatus, HrActionKind } from '@wellbuddy/shared';

export const EMPLOYEES_KEY = ['hr', 'employees'];
export const ORG_KEY = ['hr', 'org'];
export const HR_ACTIONS_KEY = ['hr', 'actions'];

export interface DepartmentBrief {
  id: string;
  code: string;
  name: string;
}

export interface EmployeeBrief {
  id: string;
  empNo: string;
  name: string;
  position: string | null;
  title: string | null;
}

export interface EmployeeRow extends EmployeeBrief {
  department: DepartmentBrief | null;
  status: EmployeeStatus;
  statusLabel: string;
  hireDate: string;
  resignDate: string | null;
  phone: string | null;
  email: string | null;
  linked: boolean;
}

export interface HrAction {
  id: string;
  employee: EmployeeBrief;
  actionDate: string;
  kind: HrActionKind;
  kindLabel: string;
  fromDepartment: DepartmentBrief | null;
  toDepartment: DepartmentBrief | null;
  fromPosition: string | null;
  toPosition: string | null;
  fromTitle: string | null;
  toTitle: string | null;
  fromStatus: EmployeeStatus | null;
  toStatus: EmployeeStatus | null;
  applied: boolean;
  memo: string | null;
  createdAt: string;
}

export interface Employee extends EmployeeRow {
  restricted: boolean;
  user: { id: string; name: string; email: string } | null;
  birthDate: string | null;
  gender: 'M' | 'F' | null;
  residentNoMasked: string | null;
  address: string | null;
  bankName: string | null;
  bankAccountMasked: string | null;
  accountHolder: string | null;
  employmentType: 'regular' | 'contract' | 'daily' | null;
  contractStart: string | null;
  contractEnd: string | null;
  payType: 'monthly' | 'hourly' | null;
  baseSalary: number | null;
  weeklyHours: number | null;
  memo: string | null;
  dependents: {
    id: string;
    relation: DependentRelation;
    relationLabel: string;
    name: string;
    birthDate: string | null;
    residentNoMasked: string | null;
    disabled: boolean;
    livesTogether: boolean;
    memo: string | null;
  }[];
  actions: HrAction[];
  /** 결재로 반영된 휴가·연장근무(P5-09) */
  attendance: {
    id: string;
    kind: 'leave' | 'overtime';
    subKind: string;
    label: string;
    startDate: string;
    endDate: string;
    days: number | null;
    hours: number | null;
    memo: string | null;
    sourceDocId: string | null;
    sourceDocNo: string | null;
  }[];
}

export interface OrgDepartment extends DepartmentBrief {
  parentId: string | null;
  sortOrder: number;
  isActive: boolean;
  head: EmployeeBrief | null;
  employees: EmployeeBrief[];
}

export interface OrgChart {
  departments: OrgDepartment[];
  unassigned: EmployeeBrief[];
}

/** 직급·직책을 한 줄로: "과장 · 팀장" */
export function rankLabel(e: Pick<EmployeeBrief, 'position' | 'title'>): string {
  return [e.position, e.title].filter(Boolean).join(' · ');
}

/** 부서를 계층 순서(상위 → 하위, 같은 단계는 순서·코드)로 펼치고 깊이를 붙인다 */
export function flattenDepartments<
  T extends { id: string; parentId: string | null; sortOrder: number; code: string },
>(list: T[]): (T & { depth: number })[] {
  const children = new Map<string | null, T[]>();
  for (const d of list) {
    const key = d.parentId && list.some((x) => x.id === d.parentId) ? d.parentId : null;
    children.set(key, [...(children.get(key) ?? []), d]);
  }
  const out: (T & { depth: number })[] = [];
  const walk = (parent: string | null, depth: number) => {
    const kids = [...(children.get(parent) ?? [])].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code),
    );
    for (const k of kids) {
      out.push({ ...k, depth });
      walk(k.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
