import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  accounts,
  approvalForms,
  approvalLineTemplates,
  approvalRules,
  companyMembers,
  items,
  partners,
  departments,
  employees,
  rolePermissions,
  type Transaction,
  users,
} from '@wellbuddy/db';
import {
  APPROVAL_FORM_KIND_LABELS,
  APPROVAL_STEP_KIND_LABELS,
  type ApprovalFormInput,
  type ApprovalFormUpdateInput,
  type ApprovalRuleInput,
  type ApprovalRuleUpdateInput,
  BUILTIN_FORM_DESCRIPTIONS,
  BUILTIN_FORM_KINDS,
  type FormField,
  LINE_ASSIGNEE_TYPE_LABELS,
  type LineStep,
  type LineTemplateInput,
  type LineTemplateUpdateInput,
  resolvePermissions,
  type SavedFormField,
} from '@wellbuddy/shared';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { isForeignKeyViolation } from '../common/db-errors.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { type OrgSnapshot, pickRule, resolveLine } from './engine/line.js';

/** 전결 규정도 양식 기본 결재선도 없을 때: 부서장 결재 한 단계 */
const FALLBACK_LINE: LineStep[] = [
  { stage: 1, kind: 'approve', assignee: 'dept_head', userId: null },
];

/** 사람 요약(결재선·결재함 표시) */
export interface PersonBrief {
  id: string;
  name: string;
  email: string;
  position: string | null;
  title: string | null;
  department: string | null;
}

/**
 * 전자결재 설정(P5-03·04·05): 결재 양식, 결재선 템플릿, 전결 규정과 결재선 배정.
 * 기본 양식 5종은 회사마다 처음 볼 때 만든다.
 */
@Injectable()
export class ApprovalSettingsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  // ── 양식 ──────────────────────────────────────────────

  /** 빠진 기본 양식을 채운다 */
  async ensureBuiltinFormsIn(tx: Transaction) {
    const { companyId } = requireCompanyContext();
    const have = await tx
      .select({ kind: approvalForms.kind })
      .from(approvalForms)
      .where(ne(approvalForms.kind, 'custom'));
    const missing = BUILTIN_FORM_KINDS.filter((k) => !have.some((h) => h.kind === k));
    if (!missing.length) return;
    await tx
      .insert(approvalForms)
      .values(
        missing.map((kind) => ({
          companyId,
          kind,
          name: APPROVAL_FORM_KIND_LABELS[kind],
          description: BUILTIN_FORM_DESCRIPTIONS[kind],
          sortOrder: BUILTIN_FORM_KINDS.indexOf(kind) + 1,
        })),
      )
      .onConflictDoNothing();
  }

  async listForms() {
    return this.db.tenant(async (tx) => {
      await this.ensureBuiltinFormsIn(tx);
      return this.formsIn(tx);
    });
  }

  private async formsIn(tx: Transaction, id?: string) {
    const rows = await tx
      .select({ f: approvalForms, t: approvalLineTemplates })
      .from(approvalForms)
      .leftJoin(
        approvalLineTemplates,
        eq(approvalLineTemplates.id, approvalForms.defaultTemplateId),
      )
      .where(id ? eq(approvalForms.id, id) : undefined)
      .orderBy(asc(approvalForms.sortOrder), asc(approvalForms.createdAt));
    return rows.map(({ f, t }) => ({
      id: f.id,
      kind: f.kind,
      kindLabel: APPROVAL_FORM_KIND_LABELS[f.kind],
      builtin: f.kind !== 'custom',
      name: f.name,
      description: f.description,
      fields: f.fields,
      defaultTemplate: t ? { id: t.id, name: t.name } : null,
      isActive: f.isActive,
      sortOrder: f.sortOrder,
    }));
  }

  /** 항목 키를 채우고 중복을 막는다 */
  private saveFields(fields: FormField[]): SavedFormField[] {
    const used = new Set<string>();
    const out = fields.map((f, i) => {
      const key = f.key ?? `f${i + 1}`;
      if (used.has(key)) {
        throw new AppException('DUPLICATE_FIELD_KEY', `항목 키 "${key}"가 겹칩니다.`);
      }
      used.add(key);
      return { ...f, key };
    });
    return out;
  }

  async createForm(input: ApprovalFormInput) {
    const { companyId } = requireCompanyContext();
    return this.write(async (tx) => {
      const [row] = await tx
        .insert(approvalForms)
        .values({
          companyId,
          kind: 'custom',
          name: input.name,
          description: input.description ?? null,
          fields: this.saveFields(input.fields),
          defaultTemplateId: input.defaultTemplateId ?? null,
          isActive: input.isActive,
          sortOrder: input.sortOrder,
        })
        .returning();
      await this.audit.record(
        { action: 'approval.form.create', entity: 'approval_form', entityId: row!.id, after: row },
        tx,
      );
      return (await this.formsIn(tx, row!.id))[0]!;
    });
  }

  async updateForm(id: string, input: ApprovalFormUpdateInput) {
    return this.write(async (tx) => {
      const [before] = await tx.select().from(approvalForms).where(eq(approvalForms.id, id));
      if (!before) throw new NotFoundException();
      if (input.fields && before.kind !== 'custom') {
        throw new AppException(
          'BUILTIN_FORM',
          '기본 양식의 항목은 바꿀 수 없습니다. 사용자 정의 양식을 만들어 주세요.',
        );
      }
      if (input.fields && input.fields.length === 0) {
        throw new AppException('FIELDS_REQUIRED', '항목을 하나 이상 넣어 주세요.');
      }
      const { fields, description, defaultTemplateId, ...rest } = input;
      const [after] = await tx
        .update(approvalForms)
        .set({
          ...rest,
          ...(fields ? { fields: this.saveFields(fields) } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(defaultTemplateId !== undefined ? { defaultTemplateId } : {}),
        })
        .where(eq(approvalForms.id, id))
        .returning();
      await this.audit.record(
        { action: 'approval.form.update', entity: 'approval_form', entityId: id, before, after },
        tx,
      );
      return (await this.formsIn(tx, id))[0]!;
    });
  }

  // ── 결재선 템플릿 ─────────────────────────────────────

  async listTemplates() {
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select()
        .from(approvalLineTemplates)
        .orderBy(asc(approvalLineTemplates.name));
      const people = await this.peopleIn(
        tx,
        rows.flatMap((r) => r.steps.flatMap((s) => (s.userId ? [s.userId] : []))),
      );
      return rows
        .map((r) => this.templateRow(r, people))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    });
  }

  private templateRow(
    r: typeof approvalLineTemplates.$inferSelect,
    people: Map<string, PersonBrief>,
  ) {
    return {
      id: r.id,
      name: r.name,
      isActive: r.isActive,
      steps: [...r.steps]
        .sort((a, b) => a.stage - b.stage)
        .map((s) => ({
          stage: s.stage,
          kind: s.kind,
          kindLabel: APPROVAL_STEP_KIND_LABELS[s.kind],
          assignee: s.assignee,
          assigneeLabel: LINE_ASSIGNEE_TYPE_LABELS[s.assignee],
          user: s.userId ? (people.get(s.userId) ?? null) : null,
        })),
    };
  }

  /** 지정한 결재자는 회사 구성원이어야 한다 */
  private async assertMembers(tx: Transaction, steps: LineStep[]) {
    const ids = [
      ...new Set(steps.flatMap((s) => (s.assignee === 'user' && s.userId ? [s.userId] : []))),
    ];
    if (!ids.length) return;
    const found = await tx
      .select({ userId: companyMembers.userId })
      .from(companyMembers)
      .where(and(inArray(companyMembers.userId, ids), eq(companyMembers.status, 'active')));
    if (found.length !== ids.length) {
      throw new AppException('USER_NOT_MEMBER', '결재자 중 회사 구성원이 아닌 사람이 있습니다.');
    }
  }

  /** 단계는 1부터 빈 번호 없이 */
  private normalizeSteps(steps: LineStep[]): LineStep[] {
    const stages = [...new Set(steps.map((s) => s.stage))].sort((a, b) => a - b);
    const renumber = new Map(stages.map((s, i) => [s, i + 1]));
    return steps
      .map((s) => ({
        stage: renumber.get(s.stage)!,
        kind: s.kind,
        assignee: s.assignee,
        userId: s.assignee === 'user' ? (s.userId ?? null) : null,
      }))
      .sort((a, b) => a.stage - b.stage);
  }

  async createTemplate(input: LineTemplateInput) {
    const { companyId } = requireCompanyContext();
    return this.write(async (tx) => {
      await this.assertMembers(tx, input.steps);
      const [row] = await tx
        .insert(approvalLineTemplates)
        .values({
          companyId,
          name: input.name,
          steps: this.normalizeSteps(input.steps),
          isActive: input.isActive,
        })
        .returning();
      await this.audit.record(
        { action: 'approval.line.create', entity: 'approval_line', entityId: row!.id, after: row },
        tx,
      );
      return this.templateRow(row!, await this.peopleIn(tx, this.stepUsers(row!.steps)));
    });
  }

  async updateTemplate(id: string, input: LineTemplateUpdateInput) {
    return this.write(async (tx) => {
      const [before] = await tx
        .select()
        .from(approvalLineTemplates)
        .where(eq(approvalLineTemplates.id, id));
      if (!before) throw new NotFoundException();
      if (input.steps) await this.assertMembers(tx, input.steps);
      const [after] = await tx
        .update(approvalLineTemplates)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(input.steps ? { steps: this.normalizeSteps(input.steps) } : {}),
        })
        .where(eq(approvalLineTemplates.id, id))
        .returning();
      await this.audit.record(
        { action: 'approval.line.update', entity: 'approval_line', entityId: id, before, after },
        tx,
      );
      return this.templateRow(after!, await this.peopleIn(tx, this.stepUsers(after!.steps)));
    });
  }

  async removeTemplate(id: string) {
    await this.write(async (tx) => {
      const removed = await tx
        .delete(approvalLineTemplates)
        .where(eq(approvalLineTemplates.id, id))
        .returning();
      if (!removed.length) throw new NotFoundException();
      await this.audit.record(
        {
          action: 'approval.line.delete',
          entity: 'approval_line',
          entityId: id,
          before: removed[0],
        },
        tx,
      );
    });
  }

  private stepUsers(steps: LineStep[]) {
    return steps.flatMap((s) => (s.userId ? [s.userId] : []));
  }

  // ── 전결 규정 ─────────────────────────────────────────

  async listRules() {
    return this.db.tenant(async (tx) => this.rulesIn(tx));
  }

  private async rulesIn(tx: Transaction, id?: string) {
    const rows = await tx
      .select({ r: approvalRules, f: approvalForms, t: approvalLineTemplates })
      .from(approvalRules)
      .innerJoin(approvalLineTemplates, eq(approvalLineTemplates.id, approvalRules.templateId))
      .leftJoin(approvalForms, eq(approvalForms.id, approvalRules.formId))
      .where(id ? eq(approvalRules.id, id) : undefined)
      .orderBy(
        asc(approvalRules.priority),
        asc(approvalRules.minAmount),
        asc(approvalRules.createdAt),
      );
    return rows.map(({ r, f, t }) => ({
      id: r.id,
      form: f ? { id: f.id, name: f.name } : null,
      minAmount: r.minAmount,
      maxAmount: r.maxAmount,
      template: { id: t.id, name: t.name },
      priority: r.priority,
      isActive: r.isActive,
      memo: r.memo,
    }));
  }

  async createRule(input: ApprovalRuleInput) {
    const { companyId } = requireCompanyContext();
    return this.write(async (tx) => {
      const [row] = await tx
        .insert(approvalRules)
        .values({
          companyId,
          formId: input.formId ?? null,
          minAmount: input.minAmount ?? null,
          maxAmount: input.maxAmount ?? null,
          templateId: input.templateId,
          priority: input.priority,
          isActive: input.isActive,
          memo: input.memo ?? null,
        })
        .returning();
      await this.audit.record(
        { action: 'approval.rule.create', entity: 'approval_rule', entityId: row!.id, after: row },
        tx,
      );
      return (await this.rulesIn(tx, row!.id))[0]!;
    });
  }

  async updateRule(id: string, input: ApprovalRuleUpdateInput) {
    return this.write(async (tx) => {
      const [before] = await tx.select().from(approvalRules).where(eq(approvalRules.id, id));
      if (!before) throw new NotFoundException();
      const min = input.minAmount === undefined ? before.minAmount : input.minAmount;
      const max = input.maxAmount === undefined ? before.maxAmount : input.maxAmount;
      if (min != null && max != null && min >= max) {
        throw new AppException('AMOUNT_RANGE', '금액 범위의 끝이 시작보다 커야 합니다.');
      }
      const [after] = await tx
        .update(approvalRules)
        .set(input)
        .where(eq(approvalRules.id, id))
        .returning();
      await this.audit.record(
        { action: 'approval.rule.update', entity: 'approval_rule', entityId: id, before, after },
        tx,
      );
      return (await this.rulesIn(tx, id))[0]!;
    });
  }

  async removeRule(id: string) {
    await this.write(async (tx) => {
      const removed = await tx.delete(approvalRules).where(eq(approvalRules.id, id)).returning();
      if (!removed.length) throw new NotFoundException();
      await this.audit.record(
        {
          action: 'approval.rule.delete',
          entity: 'approval_rule',
          entityId: id,
          before: removed[0],
        },
        tx,
      );
    });
  }

  // ── 결재선 배정 ───────────────────────────────────────

  /** 사용자 요약(인사카드가 있으면 직급·직책·부서) */
  async peopleIn(tx: Transaction, userIds: string[]): Promise<Map<string, PersonBrief>> {
    const ids = [...new Set(userIds)];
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

  /** 조직 정보: 부서 상위·부서장(로그인 사용자), 대표 관리자, 결재할 수 있는 구성원 */
  async orgIn(tx: Transaction) {
    const depts = await tx
      .select({
        id: departments.id,
        parentId: departments.parentId,
        isActive: departments.isActive,
        headUserId: employees.userId,
        headStatus: employees.status,
      })
      .from(departments)
      .leftJoin(employees, eq(employees.id, departments.headEmployeeId));
    const members = await tx
      .select({
        userId: companyMembers.userId,
        role: companyMembers.role,
        createdAt: companyMembers.createdAt,
        overrides: rolePermissions.permissions,
      })
      .from(companyMembers)
      .leftJoin(
        rolePermissions,
        and(
          eq(rolePermissions.companyId, companyMembers.companyId),
          eq(rolePermissions.role, companyMembers.role),
        ),
      )
      .where(eq(companyMembers.status, 'active'))
      .orderBy(asc(companyMembers.createdAt));
    const snapshot: OrgSnapshot = {
      departments: new Map(
        depts.map((d) => [
          d.id,
          {
            parentId: d.parentId,
            headUserId: d.headStatus && d.headStatus !== 'resigned' ? d.headUserId : null,
          },
        ]),
      ),
      ownerUserId: members.find((m) => m.role === 'owner')?.userId ?? null,
    };
    const eligible = new Set(
      members
        .filter((m) => resolvePermissions(m.role, m.overrides).approval === 'write')
        .map((m) => m.userId),
    );
    return { snapshot, eligible };
  }

  /** 기안자의 부서(인사카드) */
  async drafterIn(tx: Transaction, userId: string) {
    const [e] = await tx
      .select({ id: employees.id, departmentId: employees.departmentId })
      .from(employees)
      .where(and(eq(employees.userId, userId), ne(employees.status, 'resigned')));
    return { userId, departmentId: e?.departmentId ?? null, employeeId: e?.id ?? null };
  }

  /**
   * 양식·금액으로 결재선을 정한다: 전결 규정 → 양식 기본 결재선 → 부서장 결재.
   * 돌려주는 steps 는 실제 사람으로 배정된 단계다.
   */
  async resolveIn(tx: Transaction, drafterUserId: string, formId: string, amount: number) {
    const [form] = await tx.select().from(approvalForms).where(eq(approvalForms.id, formId));
    if (!form) throw new NotFoundException();
    const rules = await tx.select().from(approvalRules);
    const rule = pickRule(rules, formId, amount);
    const templateId = rule?.templateId ?? form.defaultTemplateId;
    const [template] = templateId
      ? await tx
          .select()
          .from(approvalLineTemplates)
          .where(eq(approvalLineTemplates.id, templateId))
      : [];
    const steps = template?.steps ?? FALLBACK_LINE;
    const { snapshot, eligible } = await this.orgIn(tx);
    const drafter = await this.drafterIn(tx, drafterUserId);
    const resolution = resolveLine(steps, drafter, snapshot, eligible);
    return {
      form,
      rule,
      template: template ?? null,
      drafter,
      ...resolution,
    };
  }

  async preview(formId: string, amount = 0) {
    const { userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const r = await this.resolveIn(tx, userId, formId, amount);
      const people = await this.peopleIn(
        tx,
        r.steps.map((s) => s.userId),
      );
      return {
        rule: r.rule ? { id: r.rule.id, memo: r.rule.memo } : null,
        template: r.template ? { id: r.template.id, name: r.template.name } : null,
        steps: r.steps.map((s) => ({
          stage: s.stage,
          kind: s.kind,
          kindLabel: APPROVAL_STEP_KIND_LABELS[s.kind],
          assignee: s.assignee,
          assigneeLabel: LINE_ASSIGNEE_TYPE_LABELS[s.assignee],
          user: people.get(s.userId)!,
        })),
        skipped: r.skipped.map((s) => ({
          stage: s.stage,
          kind: s.kind,
          kindLabel: APPROVAL_STEP_KIND_LABELS[s.kind],
          assigneeLabel: LINE_ASSIGNEE_TYPE_LABELS[s.assignee],
          reason: s.reason,
        })),
      };
    });
  }

  /** 결재선에 고를 수 있는 사람(결재 권한이 있는 구성원) */
  async approvers() {
    return this.db.tenant(async (tx) => {
      const { eligible } = await this.orgIn(tx);
      const people = await this.peopleIn(tx, [...eligible]);
      return [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    });
  }

  /**
   * 기안에 쓰는 목록(직원은 회계·영업 메뉴 권한이 없어도 고를 수 있게):
   * 지출 계정(판관비·제조원가·영업외비용), 품목, 매입 거래처
   */
  async lookups() {
    return this.db.tenant(async (tx) => {
      const accs = await tx
        .select({ id: accounts.id, code: accounts.code, name: accounts.name })
        .from(accounts)
        .where(
          and(
            eq(accounts.isActive, true),
            inArray(accounts.group, ['sga', 'manufacturing_cost', 'non_operating_expense']),
          ),
        )
        .orderBy(asc(accounts.code));
      const its = await tx
        .select({
          id: items.id,
          code: items.code,
          name: items.name,
          unit: items.unit,
          purchasePrice: items.purchasePrice,
        })
        .from(items)
        .where(and(eq(items.isActive, true), ne(items.kind, 'service')))
        .orderBy(asc(items.code));
      const ps = await tx
        .select({ id: partners.id, name: partners.name })
        .from(partners)
        .where(and(eq(partners.isActive, true), ne(partners.kind, 'customer')));
      return {
        accounts: accs,
        items: its,
        partners: ps.sort((a, b) => a.name.localeCompare(b.name, 'ko')),
      };
    });
  }

  private async write<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    try {
      return await this.db.tenant(fn);
    } catch (e) {
      if (isForeignKeyViolation(e)) {
        const message = String((e as { cause?: { message?: string } }).cause?.message ?? '');
        if (message.startsWith('REFERENCE_NOT_FOUND')) {
          throw new AppException('REFERENCE_NOT_FOUND', '양식이나 결재선을 찾을 수 없습니다.');
        }
        throw new AppException(
          'TEMPLATE_IN_USE',
          '전결 규정이 쓰는 결재선은 삭제할 수 없습니다. 규정을 먼저 바꿔 주세요.',
          HttpStatus.CONFLICT,
        );
      }
      throw e;
    }
  }
}
