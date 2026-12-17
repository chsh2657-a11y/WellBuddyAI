import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  accounts,
  approvalAttachments,
  approvalDelegations,
  approvalDocs,
  approvalForms,
  approvalSteps,
  cardTransactions,
  cashReceipts,
  departments,
  fileObjects,
  items,
  partners,
  receipts,
  type Transaction,
} from '@wellbuddy/db';
import {
  APPROVAL_CONTENT_SCHEMAS,
  APPROVAL_DOC_STATUS_LABELS,
  APPROVAL_FORM_KIND_LABELS,
  APPROVAL_STEP_KIND_LABELS,
  APPROVAL_STEP_STATUS_LABELS,
  type ApprovalBox,
  type ApprovalDocInput,
  type ApprovalDocUpdateInput,
  type ApprovalStepStatus,
  type CustomContent,
  type DelegationInput,
  type ExpenseContent,
  hasPermission,
  type ManualLine,
  type ProposalContent,
  type PurchaseRequestContent,
  type SavedFormField,
} from '@wellbuddy/shared';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { todayKst } from '../common/dates.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import {
  NotificationsService,
  type PendingNotice,
} from '../notifications/notifications.service.js';
import { ApprovalSettingsService, type PersonBrief } from './approval-settings.service.js';
import { approveStep, type FlowResult, rejectStep, startFlow } from './engine/flow.js';
import { evidenceDocsIn } from './evidence-refs.js';

type DocRow = typeof approvalDocs.$inferSelect;
type StepRow = typeof approvalSteps.$inferSelect;
type FormRow = typeof approvalForms.$inferSelect;

/** 최종 승인 뒤 양식별 자동 처리(P5-09). 결과를 문서에 남긴다 */
export interface ApprovalProcessor {
  processIn(
    tx: Transaction,
    doc: DocRow,
    form: FormRow,
  ): Promise<{
    entryId?: string | null;
    tradeDocId?: string | null;
    note?: string | null;
  }>;
}

const docLink = (id: string) => `/approval/docs/${id}`;

/**
 * 결재 문서(P5-06·07): 기안·상신·승인·반려·회수·대결, 결재함.
 * - 상신할 때 결재선(기안자가 고친 것, 없으면 전결 규정)을 사람마다 한 단계로 펼친다.
 * - 같은 단계의 결재·합의는 병렬, 단계는 차례. 반려하면 끝나고, 아무도 처리하기 전이면 회수할 수 있다.
 * - 부재 위임(대결)이 걸린 날에는 대결자가 원결재자 대신 처리한다.
 * - 알림은 업무 트랜잭션 안에서 넣고, 커밋 뒤 메일·푸시를 보낸다.
 */
@Injectable()
export class ApprovalDocsService {
  private processor: ApprovalProcessor | null = null;

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly settings: ApprovalSettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** 자동 처리기를 붙인다(P5-09) */
  setProcessor(processor: ApprovalProcessor) {
    this.processor = processor;
  }

  /** 업무 트랜잭션 + 커밋 뒤 알림 발송 */
  private async run<T>(fn: (tx: Transaction, notices: PendingNotice[]) => Promise<T>): Promise<T> {
    const notices: PendingNotice[] = [];
    const result = await this.db.tenant((tx) => fn(tx, notices));
    await this.notifications.dispatch(notices);
    return result;
  }

  // ── 내용 검사·금액 ────────────────────────────────────

  private invalid(message: string): never {
    throw new AppException('CONTENT_INVALID', message);
  }

  /** 양식 종류에 맞게 내용을 검사하고, 전결 규정에 쓸 금액을 정한다 */
  private async contentIn(tx: Transaction, form: FormRow, raw: unknown) {
    const parsed = APPROVAL_CONTENT_SCHEMAS[form.kind].safeParse(raw ?? {});
    if (!parsed.success) this.invalid(parsed.error.issues[0]?.message ?? '내용을 확인해 주세요.');
    const content = parsed.data as Record<string, unknown>;
    let amount = 0;
    switch (form.kind) {
      case 'expense': {
        const c = content as ExpenseContent;
        amount = c.lines.reduce((s, l) => s + l.amount, 0);
        const accountIds = [...new Set(c.lines.flatMap((l) => (l.accountId ? [l.accountId] : [])))];
        if (accountIds.length) {
          const found = await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(inArray(accounts.id, accountIds));
          if (found.length !== accountIds.length) this.invalid('계정과목을 찾을 수 없습니다.');
        }
        for (const l of c.lines) {
          if (!l.evidence) continue;
          const table =
            l.evidence.kind === 'card'
              ? cardTransactions
              : l.evidence.kind === 'cash_receipt'
                ? cashReceipts
                : receipts;
          const [hit] = await tx
            .select({ id: table.id })
            .from(table)
            .where(eq(table.id, l.evidence.id));
          if (!hit) this.invalid('연결한 증빙을 찾을 수 없습니다.');
        }
        break;
      }
      case 'proposal':
        amount = (content as ProposalContent).amount ?? 0;
        break;
      case 'purchase_request': {
        const c = content as PurchaseRequestContent;
        const ids = [...new Set(c.lines.map((l) => l.itemId))];
        const rows = await tx
          .select({ id: items.id, price: items.purchasePrice })
          .from(items)
          .where(inArray(items.id, ids));
        if (rows.length !== ids.length) this.invalid('품목을 찾을 수 없습니다.');
        if (c.partnerId) {
          const [p] = await tx
            .select({ id: partners.id })
            .from(partners)
            .where(eq(partners.id, c.partnerId));
          if (!p) this.invalid('거래처를 찾을 수 없습니다.');
        }
        // 예상 금액 = 수량 × 품목 구매단가
        const price = new Map(rows.map((r) => [r.id, r.price ?? 0]));
        amount = c.lines.reduce((s, l) => s + Math.round(l.qty * (price.get(l.itemId) ?? 0)), 0);
        break;
      }
      case 'custom': {
        const c = content as CustomContent;
        const values: Record<string, string | number | null> = {};
        for (const f of form.fields) {
          const v = this.customValue(f, c.values[f.key]);
          values[f.key] = v;
          if (f.isAmount && typeof v === 'number') amount = v;
        }
        return { content: { values }, amount };
      }
      default:
        break;
    }
    return { content, amount };
  }

  private customValue(f: SavedFormField, v: string | number | null | undefined) {
    const empty = v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    if (empty) {
      if (f.required) this.invalid(`${f.label}을(를) 입력해 주세요.`);
      return null;
    }
    switch (f.type) {
      case 'number':
      case 'money': {
        const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
        if (!Number.isFinite(n) || (f.type === 'money' && (!Number.isInteger(n) || n < 0))) {
          this.invalid(
            `${f.label}은(는) ${f.type === 'money' ? '0 이상의 원 단위 금액' : '숫자'}입니다.`,
          );
        }
        return n;
      }
      case 'date':
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
          this.invalid(`${f.label}은(는) 날짜(YYYY-MM-DD)입니다.`);
        }
        return v;
      case 'select':
        if (!f.options?.includes(String(v))) this.invalid(`${f.label}의 보기에서 골라 주세요.`);
        return String(v);
      default:
        return String(v).slice(0, f.type === 'textarea' ? 5000 : 200);
    }
  }

  private async nextDocNo(tx: Transaction, date: string) {
    const prefix = `AP-${date.replace(/-/g, '')}-`;
    const [row] = await tx
      .select({
        n: sql<number>`coalesce(max(substring(${approvalDocs.docNo} from ${`^${prefix}([0-9]+)$`})::int), 0)`,
      })
      .from(approvalDocs);
    return `${prefix}${String(Number(row?.n ?? 0) + 1).padStart(3, '0')}`;
  }

  private async formIn(tx: Transaction, formId: string) {
    const [form] = await tx.select().from(approvalForms).where(eq(approvalForms.id, formId));
    if (!form) throw new NotFoundException();
    return form;
  }

  // ── 작성·수정·삭제 ────────────────────────────────────

  async create(input: ApprovalDocInput) {
    const { companyId, userId } = requireCompanyContext();
    const id = await this.run(async (tx, notices) => {
      await this.settings.ensureBuiltinFormsIn(tx);
      const form = await this.formIn(tx, input.formId);
      if (!form.isActive) {
        throw new AppException('FORM_INACTIVE', '사용하지 않는 양식입니다.');
      }
      const { content, amount } = await this.contentIn(tx, form, input.content);
      const drafter = await this.settings.drafterIn(tx, userId);
      if (input.line) await this.assertManualLine(tx, input.line, userId);
      const [doc] = await tx
        .insert(approvalDocs)
        .values({
          companyId,
          docNo: await this.nextDocNo(tx, todayKst()),
          formId: form.id,
          title: input.title,
          drafterUserId: userId,
          drafterEmployeeId: drafter.employeeId,
          departmentId: drafter.departmentId,
          content,
          amount,
          manualLine: input.line ?? null,
        })
        .returning();
      if (input.attachmentIds?.length) await this.attachIn(tx, doc!.id, input.attachmentIds);
      await this.audit.record(
        { action: 'approval.doc.create', entity: 'approval_doc', entityId: doc!.id, after: doc },
        tx,
      );
      if (input.submit) await this.submitIn(tx, doc!, notices);
      return doc!.id;
    });
    return this.get(id);
  }

  /** 기안자 본인 문서를 잠그고 가져온다 */
  private async ownDocIn(tx: Transaction, id: string) {
    const { userId } = requireCompanyContext();
    const [doc] = await tx.select().from(approvalDocs).where(eq(approvalDocs.id, id)).for('update');
    if (!doc) throw new NotFoundException();
    if (doc.drafterUserId !== userId) {
      throw new AppException('NOT_DRAFTER', '기안자만 할 수 있습니다.', HttpStatus.FORBIDDEN);
    }
    return doc;
  }

  private assertEditable(doc: DocRow) {
    if (doc.status !== 'draft' && doc.status !== 'withdrawn') {
      throw new AppException(
        'DOC_NOT_EDITABLE',
        `${APPROVAL_DOC_STATUS_LABELS[doc.status]} 문서는 고칠 수 없습니다.`,
        HttpStatus.CONFLICT,
      );
    }
  }

  async update(id: string, input: ApprovalDocUpdateInput) {
    const { userId } = requireCompanyContext();
    await this.run(async (tx) => {
      const doc = await this.ownDocIn(tx, id);
      this.assertEditable(doc);
      const patch: Partial<DocRow> = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.content !== undefined) {
        const form = await this.formIn(tx, doc.formId);
        Object.assign(patch, await this.contentIn(tx, form, input.content));
      }
      if (input.line !== undefined) {
        if (input.line) await this.assertManualLine(tx, input.line, userId);
        patch.manualLine = input.line ?? null;
      }
      if (Object.keys(patch).length) {
        await tx.update(approvalDocs).set(patch).where(eq(approvalDocs.id, id));
      }
      if (input.attachmentIds) {
        await tx.delete(approvalAttachments).where(eq(approvalAttachments.docId, id));
        await this.attachIn(tx, id, input.attachmentIds);
      }
    });
    return this.get(id);
  }

  /** 첨부(같은 회사 파일만, 트리거가 막는다) */
  async attachIn(tx: Transaction, docId: string, fileIds: string[]) {
    const { companyId } = requireCompanyContext();
    const ids = [...new Set(fileIds)];
    if (!ids.length) return;
    try {
      await tx.transaction((sp) =>
        sp
          .insert(approvalAttachments)
          .values(ids.map((fileId) => ({ companyId, docId, fileId })))
          .onConflictDoNothing(),
      );
    } catch {
      throw new AppException('FILE_NOT_FOUND', '첨부 파일을 찾을 수 없습니다.');
    }
  }

  async remove(id: string) {
    await this.run(async (tx) => {
      const doc = await this.ownDocIn(tx, id);
      this.assertEditable(doc);
      await tx.delete(approvalDocs).where(eq(approvalDocs.id, id));
      await this.audit.record(
        { action: 'approval.doc.delete', entity: 'approval_doc', entityId: id, before: doc },
        tx,
      );
    });
  }

  /** 기안자가 고친 결재선: 결재 권한이 있는 구성원, 기안자 본인은 안 된다 */
  private async assertManualLine(tx: Transaction, line: ManualLine, drafterUserId: string) {
    const { eligible } = await this.settings.orgIn(tx);
    for (const s of line) {
      if (s.userId === drafterUserId) {
        throw new AppException('SELF_APPROVAL', '기안자 본인은 결재선에 넣을 수 없습니다.');
      }
      if (!eligible.has(s.userId)) {
        throw new AppException('USER_NOT_APPROVER', '결재할 수 없는 사람이 결재선에 있습니다.');
      }
    }
  }

  // ── 상신 ──────────────────────────────────────────────

  async submit(id: string) {
    await this.run(async (tx, notices) => {
      const doc = await this.ownDocIn(tx, id);
      this.assertEditable(doc);
      await this.submitIn(tx, doc, notices);
    });
    return this.get(id);
  }

  /** 증빙 하나에 진행 중인 지출결의 하나(P5-10). 상신할 때 다른 문서가 이미 쓰고 있으면 막는다 */
  private async assertEvidenceFreeIn(tx: Transaction, doc: DocRow) {
    const lines = (doc.content as unknown as Partial<ExpenseContent>).lines;
    const ids = lines?.flatMap((l) => (l.evidence ? [l.evidence.id] : [])) ?? [];
    if (!ids.length) return;
    const [used] = await evidenceDocsIn(tx, ids, ['in_progress', 'approved'], doc.id);
    if (used) {
      throw new AppException(
        'EVIDENCE_IN_APPROVAL',
        `연결한 증빙을 이미 지출결의 ${used.docNo}(${used.statusLabel})에서 쓰고 있습니다.`,
        HttpStatus.CONFLICT,
        { docId: used.docId },
      );
    }
  }

  private async submitIn(tx: Transaction, doc: DocRow, notices: PendingNotice[]) {
    const { companyId } = requireCompanyContext();
    await this.assertEvidenceFreeIn(tx, doc);
    let line: {
      stage: number;
      kind: StepRow['kind'];
      userId: string;
      assignee: StepRow['assignee'];
    }[];
    if (doc.manualLine) {
      await this.assertManualLine(tx, doc.manualLine, doc.drafterUserId);
      // 같은 사람은 한 번만(마지막 단계), 결재·합의가 참조보다 앞선다. 단계 번호는 1부터
      const seen = new Map<string, (typeof doc.manualLine)[number]>();
      for (const s of [...doc.manualLine].sort((a, b) => a.stage - b.stage)) {
        const prev = seen.get(s.userId);
        if (prev && prev.kind !== 'cc' && s.kind === 'cc') continue;
        seen.set(s.userId, s);
      }
      const stages = [...new Set([...seen.values()].map((s) => s.stage))].sort((a, b) => a - b);
      line = [...seen.values()].map((s) => ({
        stage: stages.indexOf(s.stage) + 1,
        kind: s.kind,
        userId: s.userId,
        assignee: 'manual' as const,
      }));
    } else {
      const resolved = await this.settings.resolveIn(tx, doc.drafterUserId, doc.formId, doc.amount);
      line = resolved.steps;
    }
    if (!line.some((s) => s.kind !== 'cc')) {
      throw new AppException(
        'NO_APPROVER',
        '결재할 사람이 없습니다. 결재선을 직접 정하거나 조직도의 부서장을 확인해 주세요.',
      );
    }
    const steps = await tx
      .insert(approvalSteps)
      .values(
        line.map((s) => ({
          companyId,
          docId: doc.id,
          stage: s.stage,
          kind: s.kind,
          approverUserId: s.userId,
          assignee: s.assignee,
        })),
      )
      .returning();
    const flow = startFlow(steps);
    await this.applyFlowIn(tx, steps, flow);
    await tx
      .update(approvalDocs)
      .set({
        status: 'in_progress',
        currentStage: flow.currentStage,
        submittedAt: new Date(),
        completedAt: null,
      })
      .where(eq(approvalDocs.id, doc.id));
    await this.audit.record(
      { action: 'approval.doc.submit', entity: 'approval_doc', entityId: doc.id, after: { line } },
      tx,
    );
    notices.push(...(await this.flowNoticesIn(tx, doc, steps, flow)));
  }

  private async applyFlowIn(
    tx: Transaction,
    steps: StepRow[],
    flow: FlowResult,
    acted?: { stepId: string; userId: string; comment: string | null },
  ) {
    for (const s of steps) {
      const status = flow.changes.get(s.id);
      if (!status || (status === s.status && s.id !== acted?.stepId)) continue;
      await tx
        .update(approvalSteps)
        .set({
          status,
          ...(acted && s.id === acted.stepId
            ? { actedByUserId: acted.userId, actedAt: new Date(), comment: acted.comment }
            : {}),
        })
        .where(eq(approvalSteps.id, s.id));
    }
  }

  /** 진행에 따른 알림: 새 결재 차례·참조·최종 결과 */
  private async flowNoticesIn(
    tx: Transaction,
    doc: DocRow,
    steps: StepRow[],
    flow: FlowResult,
    comment?: string | null,
  ) {
    const byId = new Map(steps.map((s) => [s.id, s]));
    const people = await this.settings.peopleIn(tx, [doc.drafterUserId]);
    const drafter = people.get(doc.drafterUserId)?.name ?? '';
    const link = docLink(doc.id);
    const inputs = [
      {
        userIds: flow.nowPending.map((id) => byId.get(id)!.approverUserId),
        kind: 'approval.request',
        title: `결재 요청: ${doc.title}`,
        body: `${drafter}님이 올린 ${doc.docNo} 문서를 결재해 주세요.`,
        link,
      },
      {
        userIds: flow.nowCc.map((id) => byId.get(id)!.approverUserId),
        kind: 'approval.cc',
        title: `참조: ${doc.title}`,
        body: `${drafter}님이 올린 ${doc.docNo} 문서에 참조로 지정됐습니다.`,
        link,
      },
    ];
    if (flow.outcome === 'approved') {
      inputs.push({
        userIds: [doc.drafterUserId],
        kind: 'approval.approved',
        title: `승인 완료: ${doc.title}`,
        body: `${doc.docNo} 문서가 최종 승인됐습니다.`,
        link,
      });
    }
    if (flow.outcome === 'rejected') {
      inputs.push({
        userIds: [doc.drafterUserId],
        kind: 'approval.rejected',
        title: `반려: ${doc.title}`,
        body: `${doc.docNo} 문서가 반려됐습니다.${comment ? ` 사유: ${comment}` : ''}`,
        link,
      });
    }
    return this.notifications.notifyIn(tx, inputs);
  }

  // ── 승인·반려 ─────────────────────────────────────────

  /** 오늘 나에게 결재를 맡긴 사람들 */
  private async delegatorsIn(tx: Transaction, userId: string) {
    const today = todayKst();
    const rows = await tx
      .select({ userId: approvalDelegations.userId })
      .from(approvalDelegations)
      .where(
        and(
          eq(approvalDelegations.delegateUserId, userId),
          lte(approvalDelegations.startDate, today),
          gte(approvalDelegations.endDate, today),
        ),
      );
    return rows.map((r) => r.userId);
  }

  /** 내가(또는 대결로) 처리할 차례인 단계: 내 것이 먼저 */
  private async myPendingStepIn(tx: Transaction, steps: StepRow[], userId: string) {
    const pending = steps.filter((s) => s.status === 'pending' && s.kind !== 'cc');
    const mine = pending.find((s) => s.approverUserId === userId);
    if (mine) return mine;
    const delegators = await this.delegatorsIn(tx, userId);
    return pending.find((s) => delegators.includes(s.approverUserId)) ?? null;
  }

  async act(id: string, action: 'approve' | 'reject', comment: string | null) {
    const { userId } = requireCompanyContext();
    await this.run(async (tx, notices) => {
      const [doc] = await tx
        .select()
        .from(approvalDocs)
        .where(eq(approvalDocs.id, id))
        .for('update');
      if (!doc) throw new NotFoundException();
      if (doc.status !== 'in_progress') {
        throw new AppException(
          'DOC_NOT_IN_PROGRESS',
          `${APPROVAL_DOC_STATUS_LABELS[doc.status]} 문서입니다.`,
          HttpStatus.CONFLICT,
        );
      }
      const steps = await tx
        .select()
        .from(approvalSteps)
        .where(eq(approvalSteps.docId, id))
        .orderBy(asc(approvalSteps.stage), asc(approvalSteps.createdAt));
      const step = await this.myPendingStepIn(tx, steps, userId);
      if (!step) {
        throw new AppException('NOT_YOUR_TURN', '결재할 차례가 아닙니다.', HttpStatus.CONFLICT);
      }
      const flow = action === 'approve' ? approveStep(steps, step.id) : rejectStep(steps, step.id);
      await this.applyFlowIn(tx, steps, flow, { stepId: step.id, userId, comment });
      const status = flow.outcome;
      await tx
        .update(approvalDocs)
        .set({
          status,
          currentStage: flow.currentStage,
          completedAt: status === 'in_progress' ? null : new Date(),
        })
        .where(eq(approvalDocs.id, id));
      await this.audit.record(
        {
          action: `approval.doc.${action}`,
          entity: 'approval_doc',
          entityId: id,
          after: {
            stepId: step.id,
            delegatedFor: step.approverUserId !== userId ? step.approverUserId : null,
            comment,
          },
        },
        tx,
      );
      notices.push(...(await this.flowNoticesIn(tx, doc, steps, flow, comment)));
      if (status === 'approved') await this.processIn(tx, { ...doc, status });
    });
    return this.get(id);
  }

  /** 자동 처리. 실패해도 승인은 그대로 두고 오류만 남긴다(다시 처리 가능) */
  private async processIn(tx: Transaction, doc: DocRow) {
    if (!this.processor) return;
    const form = await this.formIn(tx, doc.formId);
    try {
      const result = await tx.transaction(async (sp) => this.processor!.processIn(sp, doc, form));
      await tx
        .update(approvalDocs)
        .set({
          resultEntryId: result.entryId ?? null,
          resultTradeDocId: result.tradeDocId ?? null,
          resultNote: result.note ?? null,
          resultError: null,
        })
        .where(eq(approvalDocs.id, doc.id));
    } catch (e) {
      const message =
        e instanceof AppException
          ? String((e.getResponse() as { message?: string }).message ?? e.message)
          : e instanceof Error
            ? e.message
            : String(e);
      await tx
        .update(approvalDocs)
        .set({ resultError: message.slice(0, 500) })
        .where(eq(approvalDocs.id, doc.id));
    }
  }

  /** 자동 처리 다시 하기(기안자·전자결재 설정 권한) */
  async reprocess(id: string) {
    const ctx = requireCompanyContext();
    await this.run(async (tx) => {
      const [doc] = await tx
        .select()
        .from(approvalDocs)
        .where(eq(approvalDocs.id, id))
        .for('update');
      if (!doc) throw new NotFoundException();
      const admin = hasPermission(ctx.permissions, 'approval.settings', 'write');
      if (doc.drafterUserId !== ctx.userId && !admin) {
        throw new AppException('NOT_DRAFTER', '기안자만 할 수 있습니다.', HttpStatus.FORBIDDEN);
      }
      if (doc.status !== 'approved' || !doc.resultError) {
        throw new AppException(
          'NOTHING_TO_PROCESS',
          '다시 처리할 일이 없습니다.',
          HttpStatus.CONFLICT,
        );
      }
      await this.processIn(tx, doc);
    });
    return this.get(id);
  }

  // ── 회수·다시 기안 ────────────────────────────────────

  /** 아무도 처리하기 전에만 회수한다. 결재선을 지우고 고칠 수 있게 된다 */
  async withdraw(id: string) {
    await this.run(async (tx) => {
      const doc = await this.ownDocIn(tx, id);
      if (doc.status !== 'in_progress') {
        throw new AppException(
          'DOC_NOT_IN_PROGRESS',
          `${APPROVAL_DOC_STATUS_LABELS[doc.status]} 문서는 회수할 수 없습니다.`,
          HttpStatus.CONFLICT,
        );
      }
      const steps = await tx.select().from(approvalSteps).where(eq(approvalSteps.docId, id));
      if (steps.some((s) => s.status === 'approved' || s.status === 'rejected')) {
        throw new AppException(
          'ALREADY_ACTED',
          '이미 결재한 사람이 있어 회수할 수 없습니다.',
          HttpStatus.CONFLICT,
        );
      }
      await tx.delete(approvalSteps).where(eq(approvalSteps.docId, id));
      await tx
        .update(approvalDocs)
        .set({ status: 'withdrawn', currentStage: null, submittedAt: null })
        .where(eq(approvalDocs.id, id));
      await this.audit.record(
        { action: 'approval.doc.withdraw', entity: 'approval_doc', entityId: id },
        tx,
      );
    });
    return this.get(id);
  }

  /** 반려·완료된 문서의 내용을 새 기안으로 복사한다 */
  async redraft(id: string) {
    const { companyId, userId } = requireCompanyContext();
    const newId = await this.run(async (tx) => {
      const [doc] = await tx.select().from(approvalDocs).where(eq(approvalDocs.id, id));
      if (!doc) throw new NotFoundException();
      if (doc.drafterUserId !== userId) {
        throw new AppException('NOT_DRAFTER', '기안자만 할 수 있습니다.', HttpStatus.FORBIDDEN);
      }
      const drafter = await this.settings.drafterIn(tx, userId);
      const [copy] = await tx
        .insert(approvalDocs)
        .values({
          companyId,
          docNo: await this.nextDocNo(tx, todayKst()),
          formId: doc.formId,
          title: doc.title,
          drafterUserId: userId,
          drafterEmployeeId: drafter.employeeId,
          departmentId: drafter.departmentId,
          content: doc.content,
          amount: doc.amount,
          manualLine: doc.manualLine,
        })
        .returning({ id: approvalDocs.id });
      const files = await tx
        .select({ fileId: approvalAttachments.fileId })
        .from(approvalAttachments)
        .where(eq(approvalAttachments.docId, id));
      await this.attachIn(
        tx,
        copy!.id,
        files.map((f) => f.fileId),
      );
      return copy!.id;
    });
    return this.get(newId);
  }

  // ── 조회 ──────────────────────────────────────────────

  async get(id: string) {
    const ctx = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const [row] = await tx
        .select({ d: approvalDocs, f: approvalForms, dept: departments })
        .from(approvalDocs)
        .innerJoin(approvalForms, eq(approvalForms.id, approvalDocs.formId))
        .leftJoin(departments, eq(departments.id, approvalDocs.departmentId))
        .where(eq(approvalDocs.id, id));
      if (!row) throw new NotFoundException();
      const { d, f, dept } = row;
      const steps = await tx
        .select()
        .from(approvalSteps)
        .where(eq(approvalSteps.docId, id))
        .orderBy(asc(approvalSteps.stage), asc(approvalSteps.createdAt));
      const delegators = await this.delegatorsIn(tx, ctx.userId);
      const admin = hasPermission(ctx.permissions, 'approval.settings', 'write');
      const involved =
        d.drafterUserId === ctx.userId ||
        steps.some(
          (s) =>
            s.approverUserId === ctx.userId ||
            s.actedByUserId === ctx.userId ||
            (s.status === 'pending' && delegators.includes(s.approverUserId)),
        );
      if (!involved && !admin) throw new NotFoundException();

      // 참조자가 열면 읽음, 이 문서 알림도 읽음
      const myCc = steps.find(
        (s) =>
          s.kind === 'cc' && s.approverUserId === ctx.userId && s.status === 'done' && !s.readAt,
      );
      if (myCc) {
        await tx
          .update(approvalSteps)
          .set({ readAt: new Date() })
          .where(eq(approvalSteps.id, myCc.id));
      }
      await this.notifications.markLinkReadIn(tx, docLink(id));

      const people = await this.settings.peopleIn(tx, [
        d.drafterUserId,
        ...steps.map((s) => s.approverUserId),
        ...steps.flatMap((s) => (s.actedByUserId ? [s.actedByUserId] : [])),
        ...(d.manualLine ?? []).map((s) => s.userId),
      ]);
      const person = (uid: string): PersonBrief =>
        people.get(uid) ?? {
          id: uid,
          name: '(알 수 없음)',
          email: '',
          position: null,
          title: null,
          department: null,
        };
      const files = await tx
        .select({
          id: fileObjects.id,
          filename: fileObjects.filename,
          mimeType: fileObjects.mimeType,
          sizeBytes: fileObjects.sizeBytes,
        })
        .from(approvalAttachments)
        .innerJoin(fileObjects, eq(fileObjects.id, approvalAttachments.fileId))
        .where(eq(approvalAttachments.docId, id))
        .orderBy(asc(approvalAttachments.createdAt));
      const myStep =
        d.status === 'in_progress' ? await this.myPendingStepIn(tx, steps, ctx.userId) : null;
      const editable = d.status === 'draft' || d.status === 'withdrawn';
      const mineDoc = d.drafterUserId === ctx.userId;
      return {
        id: d.id,
        docNo: d.docNo,
        title: d.title,
        form: {
          id: f.id,
          kind: f.kind,
          kindLabel: APPROVAL_FORM_KIND_LABELS[f.kind],
          name: f.name,
          fields: f.fields,
        },
        status: d.status,
        statusLabel: APPROVAL_DOC_STATUS_LABELS[d.status],
        amount: d.amount,
        content: d.content,
        drafter: person(d.drafterUserId),
        department: dept ? { id: dept.id, name: dept.name } : null,
        currentStage: d.currentStage,
        createdAt: d.createdAt.toISOString(),
        submittedAt: d.submittedAt?.toISOString() ?? null,
        completedAt: d.completedAt?.toISOString() ?? null,
        manualLine:
          d.manualLine?.map((s) => ({
            stage: s.stage,
            kind: s.kind,
            kindLabel: APPROVAL_STEP_KIND_LABELS[s.kind],
            user: person(s.userId),
          })) ?? null,
        steps: steps.map((s) => ({
          id: s.id,
          stage: s.stage,
          kind: s.kind,
          kindLabel: APPROVAL_STEP_KIND_LABELS[s.kind],
          status: s.status,
          statusLabel: APPROVAL_STEP_STATUS_LABELS[s.status],
          approver: person(s.approverUserId),
          actedBy: s.actedByUserId ? person(s.actedByUserId) : null,
          delegated: !!s.actedByUserId && s.actedByUserId !== s.approverUserId,
          actedAt: s.actedAt?.toISOString() ?? null,
          comment: s.comment,
          read: !!s.readAt,
        })),
        attachments: files,
        result: {
          entryId: d.resultEntryId,
          tradeDocId: d.resultTradeDocId,
          note: d.resultNote,
          error: d.resultError,
        },
        my: {
          /** 내가(또는 대결로) 결재할 단계 */
          stepId: myStep?.id ?? null,
          delegatedFor:
            myStep && myStep.approverUserId !== ctx.userId ? person(myStep.approverUserId) : null,
          canEdit: mineDoc && editable,
          canWithdraw:
            mineDoc &&
            d.status === 'in_progress' &&
            !steps.some((s) => s.status === 'approved' || s.status === 'rejected'),
          canRedraft: mineDoc && (d.status === 'rejected' || d.status === 'approved'),
          canReprocess: (mineDoc || admin) && d.status === 'approved' && !!d.resultError,
        },
      };
    });
  }

  /** 결재함 */
  async inbox(box: ApprovalBox, q?: string) {
    const { userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const delegators = await this.delegatorsIn(tx, userId);
      const deciders = [userId, ...delegators];
      const stepOf = (statuses: ApprovalStepStatus[], who: string[] = [userId], kinds?: string[]) =>
        sql`exists (select 1 from ${approvalSteps} s where s.doc_id = ${approvalDocs.id}
          and s.status in ${statuses} and s.approver_user_id in ${who}
          ${kinds ? sql`and s.kind in ${kinds}` : sql``})`;
      const actedByMe = sql`exists (select 1 from ${approvalSteps} s where s.doc_id = ${approvalDocs.id}
        and (s.acted_by_user_id = ${userId} or (s.approver_user_id = ${userId} and s.status in ('approved', 'rejected', 'done'))))`;
      const mine = eq(approvalDocs.drafterUserId, userId);
      const where = {
        pending: and(
          eq(approvalDocs.status, 'in_progress'),
          stepOf(['pending'], deciders, ['approve', 'agree']),
        ),
        in_progress: and(eq(approvalDocs.status, 'in_progress'), or(mine, actedByMe)),
        done: and(eq(approvalDocs.status, 'approved'), or(mine, actedByMe)),
        cc: and(
          inArray(approvalDocs.status, ['in_progress', 'approved']),
          stepOf(['done'], [userId], ['cc']),
        ),
        rejected: and(eq(approvalDocs.status, 'rejected'), or(mine, actedByMe)),
        drafts: and(inArray(approvalDocs.status, ['draft', 'withdrawn']), mine),
      }[box];
      const rows = await tx
        .select({ d: approvalDocs, f: approvalForms })
        .from(approvalDocs)
        .innerJoin(approvalForms, eq(approvalForms.id, approvalDocs.formId))
        .where(
          and(
            where,
            q
              ? or(ilike(approvalDocs.title, `%${q}%`), ilike(approvalDocs.docNo, `%${q}%`))
              : undefined,
          ),
        )
        .orderBy(desc(approvalDocs.submittedAt), desc(approvalDocs.updatedAt))
        .limit(200);
      const ids = rows.map((r) => r.d.id);
      const steps = ids.length
        ? await tx.select().from(approvalSteps).where(inArray(approvalSteps.docId, ids))
        : [];
      const people = await this.settings.peopleIn(tx, [
        ...rows.map((r) => r.d.drafterUserId),
        ...steps.filter((s) => s.status === 'pending').map((s) => s.approverUserId),
      ]);
      return rows.map(({ d, f }) => {
        const own = steps.filter((s) => s.docId === d.id);
        return {
          id: d.id,
          docNo: d.docNo,
          title: d.title,
          form: { id: f.id, name: f.name, kind: f.kind },
          drafter: { id: d.drafterUserId, name: people.get(d.drafterUserId)?.name ?? '' },
          status: d.status,
          statusLabel: APPROVAL_DOC_STATUS_LABELS[d.status],
          amount: d.amount,
          submittedAt: d.submittedAt?.toISOString() ?? null,
          completedAt: d.completedAt?.toISOString() ?? null,
          updatedAt: d.updatedAt.toISOString(),
          waitingFor: own
            .filter((s) => s.status === 'pending')
            .map((s) => people.get(s.approverUserId)?.name ?? ''),
          unread:
            box === 'cc' &&
            own.some((s) => s.kind === 'cc' && s.approverUserId === userId && !s.readAt),
        };
      });
    });
  }

  async counts() {
    const { userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const delegators = await this.delegatorsIn(tx, userId);
      const [pending] = await tx
        .select({ n: sql<number>`count(distinct ${approvalSteps.docId})::int` })
        .from(approvalSteps)
        .innerJoin(approvalDocs, eq(approvalDocs.id, approvalSteps.docId))
        .where(
          and(
            eq(approvalDocs.status, 'in_progress'),
            eq(approvalSteps.status, 'pending'),
            inArray(approvalSteps.kind, ['approve', 'agree']),
            inArray(approvalSteps.approverUserId, [userId, ...delegators]),
          ),
        );
      const [cc] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(approvalSteps)
        .where(
          and(
            eq(approvalSteps.kind, 'cc'),
            eq(approvalSteps.status, 'done'),
            eq(approvalSteps.approverUserId, userId),
            isNull(approvalSteps.readAt),
          ),
        );
      return { pending: pending?.n ?? 0, ccUnread: cc?.n ?? 0 };
    });
  }

  // ── 부재 위임(대결) ───────────────────────────────────

  async delegations() {
    const { userId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const rows = await tx
        .select()
        .from(approvalDelegations)
        .where(
          or(
            eq(approvalDelegations.userId, userId),
            eq(approvalDelegations.delegateUserId, userId),
          ),
        )
        .orderBy(desc(approvalDelegations.startDate));
      const people = await this.settings.peopleIn(
        tx,
        rows.flatMap((r) => [r.userId, r.delegateUserId]),
      );
      const today = todayKst();
      return rows.map((r) => ({
        id: r.id,
        user: people.get(r.userId)!,
        delegate: people.get(r.delegateUserId)!,
        startDate: r.startDate,
        endDate: r.endDate,
        memo: r.memo,
        mine: r.userId === userId,
        active: r.startDate <= today && today <= r.endDate,
      }));
    });
  }

  async createDelegation(input: DelegationInput) {
    const { companyId, userId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      if (input.delegateUserId === userId) {
        throw new AppException('SELF_DELEGATION', '자기 자신에게 맡길 수 없습니다.');
      }
      const { eligible } = await this.settings.orgIn(tx);
      if (!eligible.has(input.delegateUserId)) {
        throw new AppException('USER_NOT_APPROVER', '결재할 수 없는 사람에게 맡길 수 없습니다.');
      }
      await tx.insert(approvalDelegations).values({
        companyId,
        userId,
        delegateUserId: input.delegateUserId,
        startDate: input.startDate,
        endDate: input.endDate,
        memo: input.memo ?? null,
      });
    });
    return this.delegations();
  }

  async removeDelegation(id: string) {
    const { userId } = requireCompanyContext();
    await this.db.tenant(async (tx) => {
      const removed = await tx
        .delete(approvalDelegations)
        .where(and(eq(approvalDelegations.id, id), eq(approvalDelegations.userId, userId)))
        .returning({ id: approvalDelegations.id });
      if (!removed.length) throw new NotFoundException();
    });
    return this.delegations();
  }
}
