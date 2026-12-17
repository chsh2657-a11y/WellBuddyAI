import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  approvalDocs,
  attendanceRecords,
  companyMembers,
  departments,
  employeeDependents,
  employees,
  hrActions,
  type Transaction,
  users,
} from '@wellbuddy/db';
import {
  DEPENDENT_RELATION_LABELS,
  type DependentInput,
  type DependentUpdateInput,
  EMPLOYEE_STATUS_LABELS,
  type EmployeeInput,
  type EmployeeInviteInput,
  type EmployeeListQuery,
  type EmployeeStatus,
  type EmployeeUpdateInput,
  HR_ACTION_KIND_LABELS,
  type HrActionInput,
  type HrActionListQuery,
  hasPermission,
  LEAVE_TYPE_LABELS,
  type LeaveType,
  maskResidentNo,
  OVERTIME_KIND_LABELS,
  type OvertimeKind,
  parseResidentNo,
} from '@wellbuddy/shared';
import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AuditService } from '../audit/audit.service.js';
import { FieldCrypto } from '../common/crypto/field-crypto.js';
import { todayKst } from '../common/dates.js';
import {
  isForeignKeyViolation,
  isUniqueViolation,
  violatedConstraint,
} from '../common/db-errors.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { InvitationsService } from '../companies/invitations.service.js';
import { DbService } from '../db/db.service.js';

type EmployeeRow = typeof employees.$inferSelect;
type ActionRow = typeof hrActions.$inferSelect;

const brief = (e: Pick<EmployeeRow, 'id' | 'empNo' | 'name' | 'position' | 'title'>) => ({
  id: e.id,
  empNo: e.empNo,
  name: e.name,
  position: e.position,
  title: e.title,
});

/** 발령 구분이 정하는 상태 */
const STATUS_BY_KIND: Partial<Record<ActionRow['kind'], EmployeeStatus>> = {
  hire: 'active',
  leave: 'on_leave',
  return: 'active',
  resign: 'resigned',
};

/**
 * 인사(P5-01·02): 사원 인사카드(개인정보 암호화), 부양가족, 인사발령.
 * - 주민등록번호·계좌번호는 회사별 purpose 로 암호화하고, 응답에는 가린 값만 보낸다.
 * - 부서·직급·직책·상태는 인사발령으로만 바뀐다. 발령은 이전 값(from)을 남겨 마지막 발령을 되돌릴 수 있다.
 * - 발령일이 오늘 이후인 발령은 그날 처음 조회할 때 반영한다(applyDueIn).
 */
@Injectable()
export class HrService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
    private readonly invitations: InvitationsService,
  ) {}

  private purpose(kind: 'rrn' | 'bank' | 'dependent-rrn', companyId: string) {
    return `employee-${kind}:${companyId}`;
  }

  /** 인사 관리 권한(개인정보·근로계약을 보고 바꾼다) */
  private canManage() {
    return hasPermission(requireCompanyContext().permissions, 'hr', 'write');
  }

  // ── 발령 반영 ─────────────────────────────────────────

  /** 발령일이 지난(오늘 포함) 미반영 발령을 날짜 순으로 사원에 반영한다 */
  async applyDueIn(tx: Transaction, today = todayKst()) {
    const due = await tx
      .select()
      .from(hrActions)
      .where(and(eq(hrActions.applied, false), lte(hrActions.actionDate, today)))
      .orderBy(asc(hrActions.actionDate), asc(hrActions.createdAt));
    for (const a of due) {
      await this.applyIn(tx, a);
      await tx.update(hrActions).set({ applied: true }).where(eq(hrActions.id, a.id));
    }
  }

  private async applyIn(tx: Transaction, a: ActionRow) {
    await tx
      .update(employees)
      .set({
        departmentId: a.toDepartmentId,
        position: a.toPosition,
        title: a.toTitle,
        status: a.toStatus ?? undefined,
        resignDate: a.kind === 'resign' ? a.actionDate : a.kind === 'hire' ? null : undefined,
      })
      .where(eq(employees.id, a.employeeId));
    // 퇴사하면 부서장 자리를 비운다
    if (a.kind === 'resign') {
      await tx
        .update(departments)
        .set({ headEmployeeId: null })
        .where(eq(departments.headEmployeeId, a.employeeId));
    }
  }

  // ── 조회 ──────────────────────────────────────────────

  async list(query: EmployeeListQuery = {}) {
    return this.db.tenant(async (tx) => {
      await this.applyDueIn(tx);
      const status = query.status ?? 'all';
      const q = query.q?.trim();
      const rows = await tx
        .select({ e: employees, d: departments })
        .from(employees)
        .leftJoin(departments, eq(departments.id, employees.departmentId))
        .where(
          and(
            status === 'all' ? undefined : eq(employees.status, status),
            query.departmentId ? eq(employees.departmentId, query.departmentId) : undefined,
            q
              ? sql`(${employees.name} ilike ${`%${q}%`} or ${employees.empNo} ilike ${`%${q}%`})`
              : undefined,
          ),
        );
      return rows
        .map(({ e, d }) => this.listRow(e, d))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.empNo.localeCompare(b.empNo));
    });
  }

  private listRow(e: EmployeeRow, d: typeof departments.$inferSelect | null) {
    return {
      ...brief(e),
      department: d ? { id: d.id, code: d.code, name: d.name } : null,
      status: e.status,
      statusLabel: EMPLOYEE_STATUS_LABELS[e.status],
      hireDate: e.hireDate,
      resignDate: e.resignDate,
      phone: e.phone,
      email: e.email,
      linked: !!e.userId,
    };
  }

  async get(id: string) {
    return this.db.tenant(async (tx) => {
      await this.applyDueIn(tx);
      return this.getIn(tx, id);
    });
  }

  private async getIn(tx: Transaction, id: string) {
    const { userId } = requireCompanyContext();
    const [row] = await tx
      .select({ e: employees, d: departments, u: users })
      .from(employees)
      .leftJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(users, eq(users.id, employees.userId))
      .where(eq(employees.id, id));
    if (!row) throw new NotFoundException();
    const { e, d, u } = row;
    const open = this.canManage() || (!!e.userId && e.userId === userId);
    const dependents = open
      ? await tx
          .select()
          .from(employeeDependents)
          .where(eq(employeeDependents.employeeId, id))
          .orderBy(asc(employeeDependents.createdAt))
      : [];
    return {
      ...this.listRow(e, d),
      restricted: !open,
      user: u ? { id: u.id, name: u.name, email: u.email } : null,
      birthDate: open ? e.birthDate : null,
      gender: open ? e.gender : null,
      residentNoMasked: open ? e.residentNoMasked : null,
      address: open ? e.address : null,
      bankName: open ? e.bankName : null,
      bankAccountMasked: open && e.bankAccountLast4 ? `****${e.bankAccountLast4}` : null,
      accountHolder: open ? e.accountHolder : null,
      employmentType: open ? e.employmentType : null,
      contractStart: open ? e.contractStart : null,
      contractEnd: open ? e.contractEnd : null,
      payType: open ? e.payType : null,
      baseSalary: open ? e.baseSalary : null,
      weeklyHours: open ? e.weeklyHours : null,
      memo: open ? e.memo : null,
      dependents: dependents.map((x) => ({
        id: x.id,
        relation: x.relation,
        relationLabel: DEPENDENT_RELATION_LABELS[x.relation],
        name: x.name,
        birthDate: x.birthDate,
        residentNoMasked: x.residentNoMasked,
        disabled: x.disabled,
        livesTogether: x.livesTogether,
        memo: x.memo,
      })),
      actions: await this.actionsIn(tx, { employeeId: id }),
      attendance: open ? await this.attendanceIn(tx, id) : [],
    };
  }

  /** 결재로 반영된 휴가·연장근무(P5-09). 최근 것부터 */
  private async attendanceIn(tx: Transaction, employeeId: string) {
    const rows = await tx
      .select({ r: attendanceRecords, docNo: approvalDocs.docNo })
      .from(attendanceRecords)
      .leftJoin(approvalDocs, eq(approvalDocs.id, attendanceRecords.sourceDocId))
      .where(eq(attendanceRecords.employeeId, employeeId))
      .orderBy(desc(attendanceRecords.startDate), desc(attendanceRecords.createdAt));
    return rows.map(({ r, docNo }) => ({
      id: r.id,
      kind: r.kind,
      subKind: r.subKind,
      label:
        r.kind === 'leave'
          ? (LEAVE_TYPE_LABELS[r.subKind as LeaveType] ?? r.subKind)
          : (OVERTIME_KIND_LABELS[r.subKind as OvertimeKind] ?? r.subKind),
      startDate: r.startDate,
      endDate: r.endDate,
      days: r.days,
      hours: r.hours,
      memo: r.memo,
      sourceDocId: r.sourceDocId,
      sourceDocNo: docNo,
    }));
  }

  /** 주민등록번호·계좌번호 원문(인사 관리 권한, 감사로그를 남긴다) */
  async sensitive(id: string) {
    const { companyId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const [e] = await tx.select().from(employees).where(eq(employees.id, id));
      if (!e) throw new NotFoundException();
      const deps = await tx
        .select({ id: employeeDependents.id, enc: employeeDependents.residentNoEnc })
        .from(employeeDependents)
        .where(eq(employeeDependents.employeeId, id))
        .orderBy(asc(employeeDependents.createdAt));
      await this.audit.record(
        { action: 'employee.reveal', entity: 'employee', entityId: id, after: { name: e.name } },
        tx,
      );
      return {
        residentNo: e.residentNoEnc
          ? this.crypto.decrypt(e.residentNoEnc, this.purpose('rrn', companyId))
          : null,
        bankAccount: e.bankAccountEnc
          ? this.crypto.decrypt(e.bankAccountEnc, this.purpose('bank', companyId))
          : null,
        dependents: deps.map((d) => ({
          id: d.id,
          residentNo: d.enc
            ? this.crypto.decrypt(d.enc, this.purpose('dependent-rrn', companyId))
            : null,
        })),
      };
    });
  }

  // ── 등록·수정·삭제 ────────────────────────────────────

  /** 개인정보 필드를 암호문·가린 값·블라인드 인덱스로 바꾼다 */
  private secretColumns(
    companyId: string,
    input: Pick<EmployeeUpdateInput, 'residentNo' | 'bankAccount'>,
  ): Partial<EmployeeRow> {
    const values: Partial<EmployeeRow> = {};
    if (input.residentNo !== undefined) {
      const info = input.residentNo ? parseResidentNo(input.residentNo) : null;
      values.residentNoEnc = info
        ? this.crypto.encrypt(info.formatted, this.purpose('rrn', companyId))
        : null;
      values.residentNoHash = info
        ? this.crypto.blindIndex(info.formatted, `employee-rrn-index:${companyId}`)
        : null;
      values.residentNoMasked = info ? maskResidentNo(info.formatted) : null;
      values.birthDate = info?.birthDate ?? null;
      values.gender = info?.gender ?? null;
    }
    if (input.bankAccount !== undefined) {
      const digits = input.bankAccount?.replace(/\D/g, '') ?? '';
      values.bankAccountEnc = input.bankAccount
        ? this.crypto.encrypt(input.bankAccount, this.purpose('bank', companyId))
        : null;
      values.bankAccountLast4 = digits ? digits.slice(-4) : null;
    }
    return values;
  }

  /** 감사로그에 남길 값(암호문·블라인드 인덱스는 뺀다) */
  private snapshot(e: EmployeeRow) {
    const {
      residentNoEnc: _r,
      residentNoHash: _h,
      bankAccountEnc: _b,
      createdAt: _c,
      updatedAt: _u,
      ...rest
    } = e;
    return rest;
  }

  private async assertMember(tx: Transaction, userId: string | null | undefined) {
    if (!userId) return;
    const [m] = await tx
      .select({ id: companyMembers.id })
      .from(companyMembers)
      .where(and(eq(companyMembers.userId, userId), eq(companyMembers.status, 'active')));
    if (!m) {
      throw new AppException('USER_NOT_MEMBER', '이 회사 구성원이 아닌 사용자입니다.');
    }
  }

  private async nextEmpNo(tx: Transaction) {
    const [row] = await tx
      .select({
        n: sql<number>`coalesce(max(substring(${employees.empNo} from '^E([0-9]+)$')::int), 0)`,
      })
      .from(employees);
    return `E${String(Number(row?.n ?? 0) + 1).padStart(4, '0')}`;
  }

  async create(input: EmployeeInput) {
    const { companyId, userId } = requireCompanyContext();
    const id = await this.write(async (tx) => {
      await this.assertMember(tx, input.userId);
      const {
        residentNo,
        bankAccount,
        departmentId,
        position,
        title,
        empNo: wantedNo,
        ...rest
      } = input;
      const empNo = wantedNo ?? (await this.nextEmpNo(tx));
      const [row] = await tx
        .insert(employees)
        .values({
          ...rest,
          companyId,
          empNo,
          departmentId: departmentId ?? null,
          position: position ?? null,
          title: title ?? null,
          ...this.secretColumns(companyId, { residentNo, bankAccount }),
        })
        .returning();
      // 입사 발령(첫 부서·직급·직책)
      await tx.insert(hrActions).values({
        companyId,
        employeeId: row!.id,
        actionDate: input.hireDate,
        kind: 'hire',
        toDepartmentId: row!.departmentId,
        toPosition: row!.position,
        toTitle: row!.title,
        toStatus: 'active',
        applied: true,
        createdBy: userId,
      });
      await this.audit.record(
        {
          action: 'employee.create',
          entity: 'employee',
          entityId: row!.id,
          after: this.snapshot(row!),
        },
        tx,
      );
      return row!.id;
    });
    return this.get(id);
  }

  async update(id: string, input: EmployeeUpdateInput) {
    const { companyId } = requireCompanyContext();
    await this.write(async (tx) => {
      const [before] = await tx.select().from(employees).where(eq(employees.id, id)).for('update');
      if (!before) throw new NotFoundException();
      await this.assertMember(tx, input.userId);
      const { residentNo, bankAccount, empNo, ...rest } = input;
      const [after] = await tx
        .update(employees)
        .set({
          ...rest,
          ...(empNo ? { empNo } : {}),
          ...this.secretColumns(companyId, { residentNo, bankAccount }),
        })
        .where(eq(employees.id, id))
        .returning();
      // 입사일을 고치면 입사 발령 일자도 따라간다
      if (input.hireDate && input.hireDate !== before.hireDate) {
        await tx
          .update(hrActions)
          .set({ actionDate: input.hireDate })
          .where(and(eq(hrActions.employeeId, id), eq(hrActions.kind, 'hire')));
      }
      await this.audit.record(
        {
          action: 'employee.update',
          entity: 'employee',
          entityId: id,
          before: this.snapshot(before),
          after: this.snapshot(after!),
        },
        tx,
      );
    });
    return this.get(id);
  }

  async remove(id: string) {
    await this.write(async (tx) => {
      const [row] = await tx.select().from(employees).where(eq(employees.id, id));
      if (!row) throw new NotFoundException();
      await tx.delete(employees).where(eq(employees.id, id));
      await this.audit.record(
        { action: 'employee.delete', entity: 'employee', entityId: id, before: this.snapshot(row) },
        tx,
      );
    });
  }

  /** 오류 번역을 붙인 쓰기 트랜잭션 */
  private async write<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    try {
      return await this.db.tenant(fn);
    } catch (e) {
      throw this.mapError(e);
    }
  }

  private mapError(e: unknown) {
    if (isUniqueViolation(e)) {
      const c = violatedConstraint(e);
      if (c === 'employees_company_resident_uq') {
        return new AppException(
          'DUPLICATE_RESIDENT_NO',
          '같은 주민등록번호의 사원이 이미 있습니다.',
          HttpStatus.CONFLICT,
        );
      }
      if (c === 'employees_company_user_uq') {
        return new AppException(
          'USER_ALREADY_LINKED',
          '이 사용자는 이미 다른 사원과 연결돼 있습니다.',
          HttpStatus.CONFLICT,
        );
      }
      return new AppException(
        'DUPLICATE_EMP_NO',
        '같은 사번이 이미 있습니다.',
        HttpStatus.CONFLICT,
      );
    }
    if (isForeignKeyViolation(e)) {
      const message = String((e as { cause?: { message?: string } }).cause?.message ?? '');
      if (message.startsWith('REFERENCE_NOT_FOUND')) {
        return new AppException('REFERENCE_NOT_FOUND', '부서나 사원을 찾을 수 없습니다.');
      }
      return new AppException(
        'EMPLOYEE_IN_USE',
        '다른 문서가 참조하는 사원은 삭제할 수 없습니다. 퇴사 발령으로 처리해 주세요.',
        HttpStatus.CONFLICT,
      );
    }
    return e;
  }

  // ── 부양가족 ──────────────────────────────────────────

  private dependentSecret(companyId: string, residentNo: string | null | undefined) {
    if (residentNo === undefined) return {};
    const info = residentNo ? parseResidentNo(residentNo) : null;
    return {
      residentNoEnc: info
        ? this.crypto.encrypt(info.formatted, this.purpose('dependent-rrn', companyId))
        : null,
      residentNoMasked: info ? maskResidentNo(info.formatted) : null,
      birthDate: info?.birthDate ?? null,
    };
  }

  async addDependent(employeeId: string, input: DependentInput) {
    const { companyId } = requireCompanyContext();
    await this.write(async (tx) => {
      const { residentNo, ...rest } = input;
      const [row] = await tx
        .insert(employeeDependents)
        .values({ ...rest, companyId, employeeId, ...this.dependentSecret(companyId, residentNo) })
        .returning({ id: employeeDependents.id });
      await this.audit.record(
        {
          action: 'employee.dependent.create',
          entity: 'employee',
          entityId: employeeId,
          after: { dependentId: row!.id, relation: input.relation, name: input.name },
        },
        tx,
      );
    });
    return this.get(employeeId);
  }

  async updateDependent(employeeId: string, dependentId: string, input: DependentUpdateInput) {
    const { companyId } = requireCompanyContext();
    await this.write(async (tx) => {
      const { residentNo, ...rest } = input;
      const updated = await tx
        .update(employeeDependents)
        .set({ ...rest, ...this.dependentSecret(companyId, residentNo) })
        .where(
          and(
            eq(employeeDependents.id, dependentId),
            eq(employeeDependents.employeeId, employeeId),
          ),
        )
        .returning({ id: employeeDependents.id });
      if (!updated.length) throw new NotFoundException();
    });
    return this.get(employeeId);
  }

  async removeDependent(employeeId: string, dependentId: string) {
    await this.write(async (tx) => {
      const removed = await tx
        .delete(employeeDependents)
        .where(
          and(
            eq(employeeDependents.id, dependentId),
            eq(employeeDependents.employeeId, employeeId),
          ),
        )
        .returning({ id: employeeDependents.id, name: employeeDependents.name });
      if (!removed.length) throw new NotFoundException();
      await this.audit.record(
        {
          action: 'employee.dependent.delete',
          entity: 'employee',
          entityId: employeeId,
          before: removed[0],
        },
        tx,
      );
    });
    return this.get(employeeId);
  }

  // ── 인사발령 ──────────────────────────────────────────

  async listActions(query: HrActionListQuery = {}) {
    return this.db.tenant(async (tx) => {
      await this.applyDueIn(tx);
      return this.actionsIn(tx, query);
    });
  }

  private async actionsIn(tx: Transaction, filter: HrActionListQuery & { employeeId?: string }) {
    const fromDept = alias(departments, 'from_dept');
    const toDept = alias(departments, 'to_dept');
    const rows = await tx
      .select({ a: hrActions, e: employees, f: fromDept, t: toDept })
      .from(hrActions)
      .innerJoin(employees, eq(employees.id, hrActions.employeeId))
      .leftJoin(fromDept, eq(fromDept.id, hrActions.fromDepartmentId))
      .leftJoin(toDept, eq(toDept.id, hrActions.toDepartmentId))
      .where(
        and(
          filter.employeeId ? eq(hrActions.employeeId, filter.employeeId) : undefined,
          filter.from ? gte(hrActions.actionDate, filter.from) : undefined,
          filter.to ? lte(hrActions.actionDate, filter.to) : undefined,
        ),
      )
      .orderBy(desc(hrActions.actionDate), desc(hrActions.createdAt));
    const dept = (d: typeof departments.$inferSelect | null) =>
      d ? { id: d.id, code: d.code, name: d.name } : null;
    return rows.map(({ a, e, f, t }) => ({
      id: a.id,
      employee: brief(e),
      actionDate: a.actionDate,
      kind: a.kind,
      kindLabel: HR_ACTION_KIND_LABELS[a.kind],
      fromDepartment: dept(f),
      toDepartment: dept(t),
      fromPosition: a.fromPosition,
      toPosition: a.toPosition,
      fromTitle: a.fromTitle,
      toTitle: a.toTitle,
      fromStatus: a.fromStatus,
      toStatus: a.toStatus,
      applied: a.applied,
      memo: a.memo,
      createdAt: a.createdAt.toISOString(),
    }));
  }

  /** 사원의 마지막 발령(날짜·등록 순). 다음 발령의 이전 값이 된다 */
  private async lastActionIn(tx: Transaction, employeeId: string) {
    const [last] = await tx
      .select()
      .from(hrActions)
      .where(eq(hrActions.employeeId, employeeId))
      .orderBy(desc(hrActions.actionDate), desc(hrActions.createdAt))
      .limit(1);
    return last ?? null;
  }

  async addAction(employeeId: string, input: HrActionInput) {
    const { companyId, userId } = requireCompanyContext();
    await this.write(async (tx) => {
      await this.applyDueIn(tx);
      const [e] = await tx
        .select()
        .from(employees)
        .where(eq(employees.id, employeeId))
        .for('update');
      if (!e) throw new NotFoundException();
      const last = await this.lastActionIn(tx, employeeId);
      // 발령은 날짜 순으로 쌓는다(이전 값이 이어지도록)
      if (last && input.actionDate < last.actionDate) {
        throw new AppException(
          'ACTION_DATE_ORDER',
          `마지막 발령일(${last.actionDate})보다 앞선 발령은 넣을 수 없습니다.`,
        );
      }
      const current = {
        departmentId: last ? last.toDepartmentId : e.departmentId,
        position: last ? last.toPosition : e.position,
        title: last ? last.toTitle : e.title,
        status: (last?.toStatus ?? e.status) as EmployeeStatus,
      };
      const allowed: Record<HrActionInput['kind'], EmployeeStatus[]> = {
        transfer: ['active', 'on_leave'],
        promotion: ['active', 'on_leave'],
        leave: ['active'],
        return: ['on_leave'],
        resign: ['active', 'on_leave'],
      };
      if (!allowed[input.kind].includes(current.status)) {
        throw new AppException(
          'ACTION_NOT_ALLOWED',
          `${EMPLOYEE_STATUS_LABELS[current.status]} 상태의 사원에게는 ${HR_ACTION_KIND_LABELS[input.kind]} 발령을 낼 수 없습니다.`,
          HttpStatus.CONFLICT,
        );
      }
      const today = todayKst();
      const [action] = await tx
        .insert(hrActions)
        .values({
          companyId,
          employeeId,
          actionDate: input.actionDate,
          kind: input.kind,
          fromDepartmentId: current.departmentId,
          toDepartmentId: input.toDepartmentId ?? current.departmentId,
          fromPosition: current.position,
          toPosition: input.toPosition ?? current.position,
          fromTitle: current.title,
          toTitle: input.toTitle ?? current.title,
          fromStatus: current.status,
          toStatus: STATUS_BY_KIND[input.kind] ?? current.status,
          applied: input.actionDate <= today,
          memo: input.memo ?? null,
          createdBy: userId,
        })
        .returning();
      if (action!.applied) await this.applyIn(tx, action!);
      await this.audit.record(
        { action: 'employee.hr_action', entity: 'employee', entityId: employeeId, after: action },
        tx,
      );
    });
    return this.get(employeeId);
  }

  /** 마지막 발령만 취소한다(반영했으면 이전 값으로 되돌린다). 입사 발령은 취소하지 않는다 */
  async cancelAction(employeeId: string, actionId: string) {
    await this.write(async (tx) => {
      const last = await this.lastActionIn(tx, employeeId);
      if (!last) throw new NotFoundException();
      if (last.id !== actionId) {
        throw new AppException(
          'NOT_LAST_ACTION',
          '마지막 발령부터 차례로 취소할 수 있습니다.',
          HttpStatus.CONFLICT,
        );
      }
      if (last.kind === 'hire') {
        throw new AppException(
          'HIRE_ACTION',
          '입사 발령은 취소할 수 없습니다. 입사일은 인사카드에서 고쳐 주세요.',
          HttpStatus.CONFLICT,
        );
      }
      if (last.applied) {
        await tx
          .update(employees)
          .set({
            departmentId: last.fromDepartmentId,
            position: last.fromPosition,
            title: last.fromTitle,
            status: last.fromStatus ?? undefined,
            resignDate: last.kind === 'resign' ? null : undefined,
          })
          .where(eq(employees.id, employeeId));
      }
      await tx.delete(hrActions).where(eq(hrActions.id, actionId));
      await this.audit.record(
        {
          action: 'employee.hr_action.cancel',
          entity: 'employee',
          entityId: employeeId,
          before: last,
        },
        tx,
      );
    });
    return this.get(employeeId);
  }

  // ── 로그인 연결 ───────────────────────────────────────

  /** 연결할 수 있는 회사 구성원(이미 연결된 사원 표시) */
  async members() {
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select({ m: companyMembers, u: users, e: employees })
        .from(companyMembers)
        .innerJoin(users, eq(users.id, companyMembers.userId))
        .leftJoin(employees, eq(employees.userId, companyMembers.userId))
        .where(eq(companyMembers.status, 'active'));
      return rows
        .map(({ m, u, e }) => ({
          userId: u.id,
          name: u.name,
          email: u.email,
          role: m.role,
          employee: e ? brief(e) : null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    });
  }

  /**
   * 사원 이메일로 로그인을 준다. 이미 회사 구성원이면 바로 연결하고, 아니면 초대 메일을 보낸다
   * (초대를 수락하면 같은 이메일의 사원과 자동으로 연결된다).
   */
  async invite(id: string, input: EmployeeInviteInput) {
    const found = await this.write(async (tx) => {
      const [e] = await tx.select().from(employees).where(eq(employees.id, id));
      if (!e) throw new NotFoundException();
      if (e.userId) {
        throw new AppException(
          'ALREADY_LINKED',
          '이미 로그인 사용자와 연결된 사원입니다.',
          HttpStatus.CONFLICT,
        );
      }
      if (!e.email) {
        throw new AppException('EMAIL_REQUIRED', '사원 이메일을 먼저 입력해 주세요.');
      }
      const [member] = await tx
        .select({ userId: companyMembers.userId })
        .from(companyMembers)
        .innerJoin(users, eq(users.id, companyMembers.userId))
        .where(
          and(eq(companyMembers.status, 'active'), sql`lower(${users.email}) = lower(${e.email})`),
        );
      if (member) {
        await tx.update(employees).set({ userId: member.userId }).where(eq(employees.id, id));
        await this.audit.record(
          {
            action: 'employee.link',
            entity: 'employee',
            entityId: id,
            after: { userId: member.userId },
          },
          tx,
        );
      }
      return { email: e.email, linked: !!member };
    });
    if (found.linked) return { result: 'linked' as const, email: found.email };
    await this.invitations.create(found.email, input.role);
    return { result: 'invited' as const, email: found.email };
  }
}
