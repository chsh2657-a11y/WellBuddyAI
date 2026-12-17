import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { departments, employees, type Transaction } from '@wellbuddy/db';
import type { OrgDepartmentInput, OrgDepartmentUpdateInput } from '@wellbuddy/shared';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { isForeignKeyViolation, isUniqueViolation } from '../common/db-errors.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { HrService } from './hr.service.js';

type DepartmentRow = typeof departments.$inferSelect;

/**
 * 조직도(P5-02): 부서 계층(상위 부서·순서)과 부서장. 부서는 회계 관리항목(부서별 손익)과 같은 표다.
 * 결재선의 "부서장·상위 부서장"이 이 구조를 따른다.
 */
@Injectable()
export class OrgService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly hr: HrService,
  ) {}

  async chart() {
    return this.db.tenant(async (tx) => {
      await this.hr.applyDueIn(tx);
      const depts = await tx
        .select()
        .from(departments)
        .orderBy(asc(departments.sortOrder), asc(departments.code));
      const people = await tx.select().from(employees).where(ne(employees.status, 'resigned'));
      const brief = (e: typeof employees.$inferSelect) => ({
        id: e.id,
        empNo: e.empNo,
        name: e.name,
        position: e.position,
        title: e.title,
      });
      const byId = new Map(people.map((e) => [e.id, e]));
      // 부서 안: 부서장 → 직책 있는 사람 → 이름 순
      const sortPeople = (list: typeof people, headId: string | null) =>
        [...list].sort(
          (a, b) =>
            Number(b.id === headId) - Number(a.id === headId) ||
            Number(!!b.title) - Number(!!a.title) ||
            a.name.localeCompare(b.name, 'ko'),
        );
      return {
        departments: depts.map((d) => {
          const head = d.headEmployeeId ? byId.get(d.headEmployeeId) : undefined;
          return {
            id: d.id,
            code: d.code,
            name: d.name,
            parentId: d.parentId,
            sortOrder: d.sortOrder,
            isActive: d.isActive,
            head: head ? brief(head) : null,
            employees: sortPeople(
              people.filter((e) => e.departmentId === d.id),
              d.headEmployeeId,
            ).map(brief),
          };
        }),
        unassigned: sortPeople(
          people.filter((e) => !e.departmentId),
          null,
        ).map(brief),
      };
    });
  }

  private async nextCode(tx: Transaction) {
    const [row] = await tx
      .select({
        n: sql<number>`coalesce(max(substring(${departments.code} from '^D([0-9]+)$')::int), 0)`,
      })
      .from(departments);
    return `D${String(Number(row?.n ?? 0) + 1).padStart(2, '0')}`;
  }

  /** 새 상위 부서가 자기 자신이나 하위 부서면 순환이 생긴다 */
  private async assertNoCycle(tx: Transaction, id: string, parentId: string | null | undefined) {
    if (!parentId) return;
    const all = await tx
      .select({ id: departments.id, parentId: departments.parentId })
      .from(departments);
    const parentOf = new Map(all.map((d) => [d.id, d.parentId]));
    let cur: string | null | undefined = parentId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (cur === id) {
        throw new AppException(
          'ORG_CYCLE',
          '자기 부서나 하위 부서를 상위 부서로 지정할 수 없습니다.',
          HttpStatus.CONFLICT,
        );
      }
      seen.add(cur);
      cur = parentOf.get(cur);
    }
  }

  async create(input: OrgDepartmentInput) {
    const { companyId } = requireCompanyContext();
    return this.write(async (tx) => {
      const [row] = await tx
        .insert(departments)
        .values({
          companyId,
          code: input.code ?? (await this.nextCode(tx)),
          name: input.name,
          parentId: input.parentId ?? null,
          headEmployeeId: input.headEmployeeId ?? null,
          sortOrder: input.sortOrder,
          isActive: input.isActive,
        })
        .returning();
      await this.audit.record(
        { action: 'department.create', entity: 'department', entityId: row!.id, after: row },
        tx,
      );
      return { id: row!.id };
    });
  }

  async update(id: string, input: OrgDepartmentUpdateInput) {
    return this.write(async (tx) => {
      const [before] = await tx
        .select()
        .from(departments)
        .where(eq(departments.id, id))
        .for('update');
      if (!before) throw new NotFoundException();
      if (input.parentId !== undefined) await this.assertNoCycle(tx, id, input.parentId);
      if (input.isActive === false && before.isActive) await this.assertEmpty(tx, before);
      const { code, ...rest } = input;
      const [after] = await tx
        .update(departments)
        .set({ ...rest, ...(code ? { code } : {}) })
        .where(eq(departments.id, id))
        .returning();
      await this.audit.record(
        { action: 'department.update', entity: 'department', entityId: id, before, after },
        tx,
      );
      return { id };
    });
  }

  private async assertEmpty(tx: Transaction, d: DepartmentRow) {
    const [busy] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.departmentId, d.id), ne(employees.status, 'resigned')))
      .limit(1);
    const [child] = await tx
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.parentId, d.id), eq(departments.isActive, true)))
      .limit(1);
    if (busy || child) {
      throw new AppException(
        'DEPARTMENT_NOT_EMPTY',
        `${d.name}에 재직 중인 사원이나 하위 부서가 있어 사용중지할 수 없습니다.`,
        HttpStatus.CONFLICT,
      );
    }
  }

  private async write<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    try {
      return await this.db.tenant(fn);
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new AppException(
          'DUPLICATE_CODE',
          '같은 코드의 부서가 이미 있습니다.',
          HttpStatus.CONFLICT,
        );
      }
      if (isForeignKeyViolation(e)) {
        throw new AppException('REFERENCE_NOT_FOUND', '상위 부서나 부서장을 찾을 수 없습니다.');
      }
      throw e;
    }
  }
}
