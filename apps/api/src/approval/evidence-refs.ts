import { approvalDocs, approvalForms, type Transaction } from '@wellbuddy/db';
import {
  APPROVAL_DOC_STATUS_LABELS,
  type ApprovalDocStatus,
  type ExpenseContent,
} from '@wellbuddy/shared';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

export interface EvidenceDocRef {
  evidenceId: string;
  docId: string;
  docNo: string;
  title: string;
  status: ApprovalDocStatus;
  statusLabel: string;
}

/** 진행 중인 지출결의가 붙잡고 있는 상태(작성중·회수 포함) */
export const HOLDING_STATUSES: ApprovalDocStatus[] = [
  'draft',
  'withdrawn',
  'in_progress',
  'approved',
];

/**
 * 지출결의 줄에 연결된 증빙 → 문서. 증빙 하나에 지출결의 하나만 둔다(P5-10 중복 기안 방지).
 * @param excludeDocId 자기 자신은 빼고 본다(상신 때)
 */
export async function evidenceDocsIn(
  tx: Transaction,
  ids: string[],
  statuses: ApprovalDocStatus[] = HOLDING_STATUSES,
  excludeDocId?: string,
): Promise<EvidenceDocRef[]> {
  const wanted = new Set(ids);
  if (!wanted.size) return [];
  const list = sql.join(
    [...wanted].map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = await tx
    .select({
      id: approvalDocs.id,
      docNo: approvalDocs.docNo,
      title: approvalDocs.title,
      status: approvalDocs.status,
      content: approvalDocs.content,
    })
    .from(approvalDocs)
    .innerJoin(approvalForms, eq(approvalForms.id, approvalDocs.formId))
    .where(
      and(
        eq(approvalForms.kind, 'expense'),
        inArray(approvalDocs.status, statuses),
        excludeDocId ? ne(approvalDocs.id, excludeDocId) : undefined,
        sql`exists (select 1 from jsonb_array_elements(${approvalDocs.content}->'lines') l
          where l->'evidence'->>'id' in (${list}))`,
      ),
    )
    .orderBy(approvalDocs.docNo);
  return rows.flatMap((d) => {
    const lines = (d.content as unknown as ExpenseContent).lines ?? [];
    const hit = [
      ...new Set(
        lines.flatMap((l) => (l.evidence && wanted.has(l.evidence.id) ? [l.evidence.id] : [])),
      ),
    ];
    return hit.map((evidenceId) => ({
      evidenceId,
      docId: d.id,
      docNo: d.docNo,
      title: d.title,
      status: d.status as ApprovalDocStatus,
      statusLabel: APPROVAL_DOC_STATUS_LABELS[d.status as ApprovalDocStatus],
    }));
  });
}
