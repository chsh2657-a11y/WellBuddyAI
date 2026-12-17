import { employees, type Transaction } from '@wellbuddy/db';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';

/** 초대를 수락한 사용자를 같은 이메일의 사원과 연결한다(연결된 사원이 없을 때만) */
export async function linkEmployeeByEmailIn(
  tx: Transaction,
  companyId: string,
  userId: string,
  email: string,
) {
  const [already] = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.companyId, companyId), eq(employees.userId, userId)));
  if (already) return;
  const [target] = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(
      and(
        eq(employees.companyId, companyId),
        isNull(employees.userId),
        ne(employees.status, 'resigned'),
        sql`lower(${employees.email}) = lower(${email})`,
      ),
    )
    .orderBy(asc(employees.createdAt))
    .limit(1);
  if (target) {
    await tx.update(employees).set({ userId }).where(eq(employees.id, target.id));
  }
}
