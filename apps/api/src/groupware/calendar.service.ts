import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  attendanceRecords,
  calendarEvents,
  departments,
  employees,
  partners,
  salesActivities,
  type Transaction,
} from '@wellbuddy/db';
import {
  type CalendarEventInput,
  type CalendarQuery,
  hasPermission,
  LEAVE_TYPE_LABELS,
  type LeaveType,
} from '@wellbuddy/shared';
import { and, eq, gte, isNotNull, lte, or } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { myDepartmentIdIn, peopleIn } from '../hr/people.js';

type EventRow = typeof calendarEvents.$inferSelect;

/**
 * 일정(P5-12): 회사·부서·개인 일정 + 승인된 휴가(전자결재) + 영업 일정(선택).
 * - 회사 일정은 인사 관리 권한자가, 부서 일정은 그 부서 사람(과 인사 관리 권한자)이, 개인 일정은 본인이 쓴다.
 * - 개인 일정은 본인에게만 보인다. 회사·부서 일정과 휴가는 구성원 모두가 본다.
 */
@Injectable()
export class CalendarService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private manager() {
    return hasPermission(requireCompanyContext().permissions, 'hr', 'write');
  }

  async list(query: CalendarQuery) {
    const { userId, permissions } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      // 기간이 겹치는 것(시작 ≤ 끝날, 끝 ≥ 첫날)
      const overlap = (start: AnyPgColumn, end: AnyPgColumn) =>
        and(lte(start, query.to), gte(end, query.from));
      const myDept = await myDepartmentIdIn(tx, userId);
      const manager = this.manager();
      const events = await tx
        .select({ e: calendarEvents, departmentName: departments.name })
        .from(calendarEvents)
        .leftJoin(departments, eq(departments.id, calendarEvents.departmentId))
        .where(
          and(
            overlap(calendarEvents.startDate, calendarEvents.endDate),
            or(
              eq(calendarEvents.scope, 'company'),
              eq(calendarEvents.scope, 'department'),
              eq(calendarEvents.ownerUserId, userId),
            ),
          ),
        );
      const people = await peopleIn(
        tx,
        events.map((r) => r.e.ownerUserId),
      );
      const items = events.map(({ e, departmentName }) => ({
        id: e.id,
        source: 'event' as const,
        title: e.title,
        startDate: e.startDate,
        endDate: e.endDate,
        startTime: e.startTime,
        endTime: e.endTime,
        scope: e.scope,
        departmentId: e.departmentId,
        departmentName,
        location: e.location,
        memo: e.memo,
        owner: e.ownerUserId ? (people.get(e.ownerUserId)?.name ?? null) : null,
        link: null as string | null,
        canEdit: this.canEdit(e, userId, myDept, manager),
      }));

      // 승인된 휴가(근태 기록)
      const leaves = await tx
        .select({ r: attendanceRecords, name: employees.name })
        .from(attendanceRecords)
        .innerJoin(employees, eq(employees.id, attendanceRecords.employeeId))
        .where(
          and(
            eq(attendanceRecords.kind, 'leave'),
            overlap(attendanceRecords.startDate, attendanceRecords.endDate),
          ),
        );
      const leaveItems = leaves.map(({ r, name }) => ({
        id: r.id,
        source: 'leave' as const,
        title: `${name} ${LEAVE_TYPE_LABELS[r.subKind as LeaveType] ?? '휴가'}`,
        startDate: r.startDate,
        endDate: r.endDate,
        startTime: null,
        endTime: null,
        scope: 'company' as const,
        departmentId: null,
        departmentName: null,
        location: null,
        memo: null,
        owner: name,
        link: r.sourceDocId ? `/approval/docs/${r.sourceDocId}` : null,
        canEdit: false,
      }));

      // 영업 일정(다음 할 일, 영업 권한)
      const salesItems =
        query.sales && hasPermission(permissions, 'sales', 'read')
          ? (
              await tx
                .select({ a: salesActivities, partnerName: partners.name })
                .from(salesActivities)
                .innerJoin(partners, eq(partners.id, salesActivities.partnerId))
                .where(
                  and(
                    isNotNull(salesActivities.nextActionDate),
                    eq(salesActivities.done, false),
                    gte(salesActivities.nextActionDate, query.from),
                    lte(salesActivities.nextActionDate, query.to),
                  ),
                )
            ).map(({ a, partnerName }) => ({
              id: a.id,
              source: 'sales' as const,
              title: `${partnerName} ${a.nextAction ?? a.subject}`,
              startDate: a.nextActionDate!,
              endDate: a.nextActionDate!,
              startTime: null,
              endTime: null,
              scope: 'company' as const,
              departmentId: null,
              departmentName: null,
              location: null,
              memo: null,
              owner: null,
              link: `/sales/customers/${a.partnerId}`,
              canEdit: false,
            }))
          : [];

      return [...items, ...leaveItems, ...salesItems].sort(
        (a, b) =>
          a.startDate.localeCompare(b.startDate) ||
          (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
          a.title.localeCompare(b.title, 'ko'),
      );
    });
  }

  async create(input: CalendarEventInput) {
    const { companyId, userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      await this.assertScopeIn(tx, input);
      const [row] = await tx
        .insert(calendarEvents)
        .values({ companyId, ...this.values(input), ownerUserId: userId })
        .returning();
      await this.audit.record(
        { action: 'calendar.create', entity: 'calendar_event', entityId: row!.id, after: row },
        tx,
      );
      return { id: row!.id };
    });
  }

  async update(id: string, input: CalendarEventInput) {
    await this.db.tenant(async (tx) => {
      const before = await this.editableIn(tx, id);
      await this.assertScopeIn(tx, input);
      const [after] = await tx
        .update(calendarEvents)
        .set(this.values(input))
        .where(eq(calendarEvents.id, id))
        .returning();
      await this.audit.record(
        { action: 'calendar.update', entity: 'calendar_event', entityId: id, before, after },
        tx,
      );
    });
    return { id };
  }

  async remove(id: string) {
    await this.db.tenant(async (tx) => {
      const before = await this.editableIn(tx, id);
      await tx.delete(calendarEvents).where(eq(calendarEvents.id, id));
      await this.audit.record(
        { action: 'calendar.delete', entity: 'calendar_event', entityId: id, before },
        tx,
      );
    });
  }

  // ── 내부 ─────────────────────────────────────────────

  private values(input: CalendarEventInput) {
    return {
      title: input.title,
      startDate: input.startDate,
      endDate: input.endDate,
      startTime: input.startTime ?? null,
      endTime: input.endTime ?? null,
      scope: input.scope,
      departmentId: input.scope === 'department' ? (input.departmentId ?? null) : null,
      location: input.location ?? null,
      memo: input.memo ?? null,
    };
  }

  private canEdit(e: EventRow, userId: string, myDept: string | null, manager: boolean) {
    if (e.scope === 'personal') return e.ownerUserId === userId;
    if (manager) return true;
    return e.scope === 'department' && !!myDept && e.departmentId === myDept;
  }

  /** 회사 일정은 인사 관리 권한, 부서 일정은 그 부서 사람(또는 인사 관리) */
  private async assertScopeIn(tx: Transaction, input: CalendarEventInput) {
    const { userId } = requireCompanyContext();
    if (input.scope === 'personal') return;
    if (input.scope === 'company') {
      if (!this.manager()) this.forbidden('회사 일정은 인사 관리 권한자만 등록합니다.');
      return;
    }
    const [dept] = await tx
      .select({ id: departments.id })
      .from(departments)
      .where(eq(departments.id, input.departmentId!));
    if (!dept) throw new AppException('DEPARTMENT_NOT_FOUND', '부서를 찾을 수 없습니다.');
    if (!this.manager() && (await myDepartmentIdIn(tx, userId)) !== dept.id) {
      this.forbidden('내 부서 일정만 등록할 수 있습니다.');
    }
  }

  private async editableIn(tx: Transaction, id: string) {
    const { userId } = requireCompanyContext();
    const [e] = await tx.select().from(calendarEvents).where(eq(calendarEvents.id, id));
    // 남의 개인 일정은 없는 것으로
    if (!e || (e.scope === 'personal' && e.ownerUserId !== userId)) throw new NotFoundException();
    if (!this.canEdit(e, userId, await myDepartmentIdIn(tx, userId), this.manager())) {
      this.forbidden('이 일정을 고칠 권한이 없습니다.');
    }
    return e;
  }

  private forbidden(message: string): never {
    throw new AppException('CALENDAR_FORBIDDEN', message, HttpStatus.FORBIDDEN);
  }
}
