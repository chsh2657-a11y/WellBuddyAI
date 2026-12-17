import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  accounts,
  approvalAttachments,
  type approvalDocs,
  approvalForms,
  attendanceRecords,
  cardTransactions,
  cashReceipts,
  employees,
  receipts,
  type Transaction,
} from '@wellbuddy/db';
import {
  type ApprovalFromEvidenceInput,
  type ExpenseContent,
  type ExpenseEvidenceKind,
  type LeaveContent,
  type OvertimeContent,
  hasPermission,
  type PurchaseRequestContent,
} from '@wellbuddy/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { JournalsService } from '../accounting/journals.service.js';
import { PartnersService } from '../accounting/partners.service.js';
import { AutoJournalService } from '../auto-journal/auto-journal.service.js';
import { todayKst } from '../common/dates.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { TradeDocsService } from '../sales/trade-docs.service.js';
import { ApprovalDocsService, type ApprovalProcessor } from './approval-docs.service.js';
import { ApprovalSettingsService } from './approval-settings.service.js';
import { evidenceDocsIn } from './evidence-refs.js';

type DocRow = typeof approvalDocs.$inferSelect;
type Evidence = {
  kind: ExpenseEvidenceKind;
  id: string;
  date: string;
  merchant: string;
  amount: number;
  status: string;
  fileIds: string[];
};
type FormRow = typeof approvalForms.$inferSelect;

/** 영수증·카드 승인을 검토함의 증빙으로 바꾼다(영수증은 짝지은 카드 승인으로) */
type ReviewRef = { evidenceKind: 'card' | 'cash_receipt'; evidenceId: string };

/** 개인 지출 기본 계정(계정을 정하지 않은 줄): 830 소모품비 */
const FALLBACK_EXPENSE = '830';
/** 직원에게 줄 돈: 253 미지급금(직원 거래처) */
const PAYABLE = '253';

/**
 * 결재 완료 후 자동 처리(P5-09).
 * - 지출결의: 카드·현금영수증 증빙이 있는 줄은 검토함에 계정·부서를 넘기고(이중 전기 없음),
 *   증빙이 없는 줄(개인 지출)은 작성중 전표 (차) 비용 / (대) 253 미지급금(직원)을 만든다.
 * - 구매요청: 거래처가 있으면 발주서를 만든다(단가는 거래처별 단가 → 품목 구매단가).
 * - 휴가·연장근무: 근태 기록(P6 근태가 이어 쓴다)에 남긴다.
 */
@Injectable()
export class ApprovalProcessorsService implements ApprovalProcessor, OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly docs: ApprovalDocsService,
    private readonly settings: ApprovalSettingsService,
    private readonly journals: JournalsService,
    private readonly partners: PartnersService,
    private readonly autoJournal: AutoJournalService,
    private readonly tradeDocs: TradeDocsService,
  ) {}

  onModuleInit() {
    this.docs.setProcessor(this);
  }

  async processIn(tx: Transaction, doc: DocRow, form: FormRow) {
    switch (form.kind) {
      case 'expense':
        return this.expenseIn(tx, doc);
      case 'purchase_request':
        return this.purchaseIn(tx, doc);
      case 'leave':
      case 'overtime':
        return this.attendanceIn(tx, doc, form.kind);
      default:
        return {};
    }
  }

  // ── 지출결의 ─────────────────────────────────────────

  private async expenseIn(tx: Transaction, doc: DocRow) {
    const c = doc.content as unknown as ExpenseContent;
    const reason = `지출결의 ${doc.docNo} 승인`;
    const review: { ref: ReviewRef; line: ExpenseContent['lines'][number] }[] = [];
    const personal: ExpenseContent['lines'] = [];
    for (const l of c.lines) {
      const ref = l.evidence ? await this.reviewRefIn(tx, l.evidence.kind, l.evidence.id) : null;
      if (ref) review.push({ ref, line: l });
      else personal.push(l);
    }
    // 증빙이 있는 줄: 검토함 추천(계정·부서·적요)
    for (const { ref, line } of review) {
      try {
        await this.autoJournal.updateSuggestionIn(
          tx,
          ref,
          {
            accountId: line.accountId ?? undefined,
            departmentId: doc.departmentId ?? undefined,
            memo: line.description.slice(0, 100),
          },
          reason,
        );
      } catch (e) {
        if (e instanceof AppException && e.getStatus() === HttpStatus.NOT_FOUND) {
          throw new AppException(
            'EVIDENCE_ALREADY_POSTED',
            `${line.description}: 증빙이 이미 전표로 처리됐거나 제외됐습니다. 회계 담당에게 확인해 주세요.`,
          );
        }
        throw e;
      }
    }
    // 증빙이 없는 줄: 작성중 전표
    let entryId: string | null = null;
    if (personal.length) entryId = await this.personalEntryIn(tx, doc, personal);
    const notes = [
      review.length
        ? `검토함에 카드·현금영수증 ${review.length}건을 계정과 함께 올렸습니다.`
        : null,
      entryId ? `개인 지출 ${personal.length}줄로 작성중 전표를 만들었습니다.` : null,
    ].filter(Boolean);
    return { entryId, note: notes.join(' ') || null };
  }

  /** 증빙 → 검토함 참조. 영수증은 짝지은 카드 승인으로, 짝이 없으면 개인 지출(null) */
  private async reviewRefIn(
    tx: Transaction,
    kind: ExpenseEvidenceKind,
    id: string,
  ): Promise<ReviewRef | null> {
    if (kind === 'card') return { evidenceKind: 'card', evidenceId: id };
    if (kind === 'cash_receipt') return { evidenceKind: 'cash_receipt', evidenceId: id };
    const [r] = await tx
      .select({ cardTransactionId: receipts.cardTransactionId })
      .from(receipts)
      .where(eq(receipts.id, id));
    return r?.cardTransactionId ? { evidenceKind: 'card', evidenceId: r.cardTransactionId } : null;
  }

  private async personalEntryIn(tx: Transaction, doc: DocRow, lines: ExpenseContent['lines']) {
    const [employee] = doc.drafterEmployeeId
      ? await tx
          .select({ name: employees.name, empNo: employees.empNo })
          .from(employees)
          .where(eq(employees.id, doc.drafterEmployeeId))
      : [];
    const payeeName = employee ? `${employee.name}(직원 ${employee.empNo})` : '직원(지출결의)';
    const partnerId = await this.partners.ensureIn(tx, { name: payeeName, kind: 'other' });
    const codes = await tx
      .select({ id: accounts.id, code: accounts.code })
      .from(accounts)
      .where(inArray(accounts.code, [FALLBACK_EXPENSE, PAYABLE]));
    const byCode = new Map(codes.map((a) => [a.code, a.id]));
    const missing = [
      PAYABLE,
      ...(lines.some((l) => !l.accountId) ? [FALLBACK_EXPENSE] : []),
    ].filter((code) => !byCode.has(code));
    if (missing.length) {
      throw new AppException(
        'ACCOUNT_NOT_FOUND',
        `계정과목 ${missing.join('·')}이(가) 없어 전표 초안을 만들지 못했습니다.`,
      );
    }
    const total = lines.reduce((s, l) => s + l.amount, 0);
    const files = await tx
      .select({ fileId: approvalAttachments.fileId })
      .from(approvalAttachments)
      .where(eq(approvalAttachments.docId, doc.id));
    return this.journals.createIn(
      tx,
      {
        entry: {
          entryDate: todayKst(),
          type: 'general',
          description: `[지출결의] ${doc.docNo} ${doc.title}`.slice(0, 200),
          lines: [
            ...lines.map((l) => ({
              accountId: l.accountId ?? byCode.get(FALLBACK_EXPENSE)!,
              debit: l.amount,
              credit: 0,
              departmentId: doc.departmentId,
              memo: `${l.date} ${l.description}`.slice(0, 200),
            })),
            {
              accountId: byCode.get(PAYABLE)!,
              debit: 0,
              credit: total,
              partnerId,
              memo: `${payeeName} 지출 정산`,
            },
          ],
          attachmentIds: files.map((f) => f.fileId),
        },
        status: 'draft',
      },
      { source: 'approval', sourceRef: doc.id },
    );
  }

  // ── 구매요청 ─────────────────────────────────────────

  private async purchaseIn(tx: Transaction, doc: DocRow) {
    const c = doc.content as unknown as PurchaseRequestContent;
    if (!c.partnerId) {
      return {
        note: '거래처를 정하지 않아 발주서는 만들지 않았습니다. [발주서 만들기]로 이어서 작성하세요.',
      };
    }
    const id = await this.tradeDocs.createIn(tx, {
      kind: 'purchase_order',
      docDate: todayKst(),
      partnerId: c.partnerId,
      dueDate: c.neededBy ?? null,
      memo: `[구매요청] ${doc.docNo} ${doc.title}`.slice(0, 500),
      lines: c.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, memo: l.memo ?? null })),
    });
    return { tradeDocId: id, note: '발주서를 만들었습니다.' };
  }

  // ── 휴가·연장근무 ────────────────────────────────────

  private async attendanceIn(tx: Transaction, doc: DocRow, kind: 'leave' | 'overtime') {
    const { companyId } = requireCompanyContext();
    if (!doc.drafterEmployeeId) {
      throw new AppException(
        'NO_EMPLOYEE',
        '기안자의 인사카드가 없어 근태에 반영하지 못했습니다. 인사카드를 로그인 사용자와 연결해 주세요.',
      );
    }
    const values =
      kind === 'leave'
        ? (() => {
            const c = doc.content as unknown as LeaveContent;
            return {
              subKind: c.leaveType,
              startDate: c.startDate,
              endDate: c.endDate,
              days: c.days,
              hours: null,
              memo: c.reason ?? null,
            };
          })()
        : (() => {
            const c = doc.content as unknown as OvertimeContent;
            return {
              subKind: c.kind,
              startDate: c.workDate,
              endDate: c.workDate,
              days: null,
              hours: c.hours,
              memo: c.reason ?? null,
            };
          })();
    await tx
      .insert(attendanceRecords)
      .values({
        companyId,
        employeeId: doc.drafterEmployeeId,
        kind,
        sourceDocId: doc.id,
        ...values,
      })
      .onConflictDoNothing();
    return {
      note:
        kind === 'leave'
          ? `근태에 휴가 ${values.days}일(${values.startDate}~${values.endDate})을 반영했습니다.`
          : `근태에 연장근무 ${values.hours}시간(${values.startDate})을 반영했습니다.`,
    };
  }

  // ── 증빙센터 원클릭 지출결의(P5-10) ───────────────────

  /** 증빙센터 표시용: 이 증빙들을 쓰는 지출결의 */
  async evidenceRefs(ids: string[]) {
    return this.db.tenant((tx) => evidenceDocsIn(tx, ids));
  }

  /**
   * 카드 승인·현금영수증·영수증에서 지출결의서 초안을 만든다(영수증 파일은 첨부).
   * 증빙센터를 볼 수 있어야 하고, 같은 증빙으로 진행 중인 지출결의가 있으면 막는다.
   */
  async draftFromEvidence(input: ApprovalFromEvidenceInput) {
    const { permissions } = requireCompanyContext();
    if (!hasPermission(permissions, 'evidence', 'read')) {
      throw new AppException(
        'FORBIDDEN',
        '증빙·자동분개를 볼 수 있어야 증빙으로 기안할 수 있습니다.',
        HttpStatus.FORBIDDEN,
      );
    }
    const { formId, ev } = await this.db.tenant(async (tx) => {
      const ev = await this.evidenceIn(tx, input.kind, input.id);
      const [used] = await evidenceDocsIn(tx, [input.id, ev.id]);
      if (used) {
        throw new AppException(
          'EVIDENCE_IN_APPROVAL',
          `이미 지출결의 ${used.docNo}(${used.statusLabel})에 쓴 증빙입니다.`,
          HttpStatus.CONFLICT,
          { docId: used.docId },
        );
      }
      if (ev.status !== 'pending' && ev.status !== 'review') {
        throw new AppException(
          'EVIDENCE_PROCESSED',
          '이미 전표로 처리했거나 제외한 증빙입니다.',
          HttpStatus.CONFLICT,
        );
      }
      await this.settings.ensureBuiltinFormsIn(tx);
      const [form] = await tx
        .select({ id: approvalForms.id })
        .from(approvalForms)
        .where(and(eq(approvalForms.kind, 'expense'), eq(approvalForms.isActive, true)))
        .limit(1);
      if (!form) {
        throw new AppException('FORM_INACTIVE', '지출결의서 양식을 사용하지 않고 있습니다.');
      }
      return { formId: form.id, ev };
    });
    return this.docs.create({
      formId,
      title: `${ev.merchant} ${ev.date}`.slice(0, 100),
      content: {
        lines: [
          {
            date: ev.date,
            description: ev.merchant.slice(0, 100),
            accountId: null,
            amount: ev.amount,
            evidence: { kind: ev.kind, id: ev.id },
          },
        ],
      },
      attachmentIds: ev.fileIds,
      submit: false,
      line: null,
    });
  }

  private async evidenceIn(
    tx: Transaction,
    kind: ExpenseEvidenceKind,
    id: string,
  ): Promise<Evidence> {
    const notFound = () =>
      new AppException('EVIDENCE_NOT_FOUND', '증빙을 찾을 수 없습니다.', HttpStatus.NOT_FOUND);
    if (kind === 'card') {
      const [t] = await tx.select().from(cardTransactions).where(eq(cardTransactions.id, id));
      if (!t) throw notFound();
      if (t.cancelled) {
        throw new AppException(
          'EVIDENCE_CANCELLED',
          '취소된 카드 승인입니다.',
          HttpStatus.CONFLICT,
        );
      }
      const files = await tx
        .select({ fileId: receipts.fileId })
        .from(receipts)
        .where(eq(receipts.cardTransactionId, id));
      return {
        kind,
        id,
        date: t.approvedDate,
        merchant: t.merchantName,
        amount: t.amount,
        status: t.status,
        fileIds: files.flatMap((f) => (f.fileId ? [f.fileId] : [])),
      };
    }
    if (kind === 'cash_receipt') {
      const [r] = await tx.select().from(cashReceipts).where(eq(cashReceipts.id, id));
      if (!r) throw notFound();
      if (r.direction !== 'purchase' || r.cancelled) {
        throw new AppException(
          'EVIDENCE_NOT_EXPENSE',
          '지출(매입) 현금영수증만 지출결의에 쓸 수 있습니다.',
          HttpStatus.CONFLICT,
        );
      }
      return {
        kind,
        id,
        date: r.txDate,
        merchant: r.name,
        amount: r.totalAmount,
        status: r.status,
        fileIds: [],
      };
    }
    const [r] = await tx.select().from(receipts).where(eq(receipts.id, id));
    if (!r) throw notFound();
    // 카드 승인과 짝지은 영수증은 카드 승인으로 올린다(검토함 증빙이 카드다)
    if (r.cardTransactionId) return this.evidenceIn(tx, 'card', r.cardTransactionId);
    if (!r.totalAmount) {
      throw new AppException('EVIDENCE_NO_AMOUNT', '영수증 금액을 먼저 확인해 주세요.');
    }
    return {
      kind,
      id,
      date: r.txDate ?? todayKst(),
      merchant: r.merchantName ?? '영수증',
      amount: r.totalAmount,
      status: r.status,
      fileIds: r.fileId ? [r.fileId] : [],
    };
  }
}
