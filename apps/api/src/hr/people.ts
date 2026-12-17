import { companyMembers, departments, employees, type Transaction, users } from '@wellbuddy/db';
import { and, eq, inArray } from 'drizzle-orm';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';

/** 사람 표시(로그인 사용자 + 인사카드의 이름·직급·직책·부서) */
export interface PersonBrief {
  id: string;
  name: string;
  email: string;
  position: string | null;
  title: string | null;
  department: string | null;
}

/** 사용자 id → 표시 정보. 인사카드가 있으면 인사카드 이름을 쓴다 */
export async function peopleIn(
  tx: Transaction,
  userIds: (string | null | undefined)[],
): Promise<Map<string, PersonBrief>> {
  const ids = [...new Set(userIds.filter((v): v is string => !!v))];
  if (!ids.length) return new Map();
  const rows = await tx
    .select({ u: users, e: employees, d: departments })
    .from(users)
    .leftJoin(employees, eq(employees.userId, users.id))
    .leftJoin(departments, eq(departments.id, employees.departmentId))
    .where(inArray(users.id, ids));
  return new Map(
    rows.map(({ u, e, d }) => [
      u.id,
      {
        id: u.id,
        name: e?.name ?? u.name,
        email: u.email,
        position: e?.position ?? null,
        title: e?.title ?? null,
        department: d?.name ?? null,
      },
    ]),
  );
}

/** 회사의 활성 구성원(이름순) */
export async function membersIn(tx: Transaction): Promise<PersonBrief[]> {
  const { companyId } = requireCompanyContext();
  const rows = await tx
    .select({ userId: companyMembers.userId })
    .from(companyMembers)
    .where(and(eq(companyMembers.companyId, companyId), eq(companyMembers.status, 'active')));
  const people = await peopleIn(
    tx,
    rows.map((r) => r.userId),
  );
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

/** 회사 구성원인지 확인(업무 담당자 등) */
export async function assertMemberIn(tx: Transaction, userId: string) {
  const { companyId } = requireCompanyContext();
  const [m] = await tx
    .select({ id: companyMembers.id })
    .from(companyMembers)
    .where(
      and(
        eq(companyMembers.companyId, companyId),
        eq(companyMembers.userId, userId),
        eq(companyMembers.status, 'active'),
      ),
    );
  if (!m) throw new AppException('USER_NOT_MEMBER', '회사 구성원이 아닙니다.');
}

/** 로그인 사용자의 인사카드 부서(퇴사자 제외) */
export async function myDepartmentIdIn(tx: Transaction, userId: string) {
  const [e] = await tx
    .select({ departmentId: employees.departmentId, status: employees.status })
    .from(employees)
    .where(eq(employees.userId, userId));
  return e && e.status !== 'resigned' ? e.departmentId : null;
}
