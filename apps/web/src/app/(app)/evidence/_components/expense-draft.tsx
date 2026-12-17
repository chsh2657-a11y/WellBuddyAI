'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import type { ApprovalDocStatus } from '@wellbuddy/shared';
import { FilePen } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';

export interface EvidenceDocRef {
  evidenceId: string;
  docId: string;
  docNo: string;
  title: string;
  status: ApprovalDocStatus;
  statusLabel: string;
}

const VARIANT: Record<ApprovalDocStatus, 'default' | 'muted' | 'success' | 'warning' | 'danger'> = {
  draft: 'muted',
  withdrawn: 'muted',
  in_progress: 'warning',
  approved: 'success',
  rejected: 'danger',
};

/** 증빙 id → 그 증빙을 쓰는 지출결의(P5-10) */
export function useEvidenceRefs(ids: string[]) {
  const key = [...ids].sort().join(',');
  const refs = useQuery({
    queryKey: ['approval', 'evidence-refs', key],
    queryFn: () =>
      apiFetch<EvidenceDocRef[]>(`/approval/evidence-refs?ids=${encodeURIComponent(key)}`),
    enabled: ids.length > 0,
  });
  const map = new Map<string, EvidenceDocRef[]>();
  for (const r of refs.data ?? []) map.set(r.evidenceId, [...(map.get(r.evidenceId) ?? []), r]);
  return map;
}

/**
 * 증빙센터 원클릭 지출결의: 이미 쓰는 지출결의가 있으면 문서 배지, 없으면 [지출결의] 버튼.
 * 누르면 일자·가맹점·금액·증빙(영수증 파일)을 채운 지출결의서 초안을 만들고 기안 화면으로 간다.
 */
export function ExpenseDraftAction({
  kind,
  id,
  label,
  refs,
  allowed = true,
}: {
  kind: 'card' | 'cash_receipt' | 'receipt';
  id: string;
  label: string;
  refs: EvidenceDocRef[] | undefined;
  /** 취소·매출·처리 끝난 증빙이면 false */
  allowed?: boolean;
}) {
  const { data: session } = useSession();
  const router = useRouter();
  const draft = useMutation({
    mutationFn: () =>
      apiFetch<{ id: string }>('/approval/docs/from-evidence', {
        method: 'POST',
        json: { kind, id },
      }),
    onSuccess: (doc) => {
      toast.success('지출결의서 초안을 만들었습니다. 계정을 고르고 상신하세요.');
      router.push(`/approval/new?docId=${doc.id}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '초안을 만들지 못했습니다.'),
  });

  if (refs?.length) {
    return (
      <span className="flex flex-col items-start gap-0.5">
        {refs.map((r) => (
          <Link key={r.docId} href={`/approval/docs/${r.docId}`} aria-label={`지출결의 ${r.docNo}`}>
            <Badge variant={VARIANT[r.status]}>
              {r.docNo} {r.statusLabel}
            </Badge>
          </Link>
        ))}
      </span>
    );
  }
  if (!allowed || !can(session, 'approval', 'write')) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={`${label} 지출결의`}
      disabled={draft.isPending}
      onClick={() => draft.mutate()}
    >
      <FilePen />
      지출결의
    </Button>
  );
}
