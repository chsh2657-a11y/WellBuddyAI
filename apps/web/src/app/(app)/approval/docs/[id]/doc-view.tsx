'use client';

import {
  LEAVE_TYPE_LABELS,
  type LeaveType,
  OVERTIME_KIND_LABELS,
  type OvertimeKind,
} from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiError, apiFetch } from '@/lib/api';
import { formatWon } from '@/lib/format';
import { AttachmentsField } from '@/app/(app)/accounting/journals/_components/attachments-field';
import { cn } from '@/lib/utils';
import {
  type ApprovalDoc,
  DOCS_KEY,
  kstDateTime,
  type Lookups,
  personLabel,
  STATUS_BADGE,
} from '../../_lib/approval';

/** 결재 문서(P5-06): 결재란·내용·승인·반려·회수·다시 기안 */
export function DocView({ id }: { id: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const key = [...DOCS_KEY, id];
  const doc = useQuery({ queryKey: key, queryFn: () => apiFetch<ApprovalDoc>(`/approval/docs/${id}`) });
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: ['approval'] });
    await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    toast.success(message);
  };
  const action = useMutation({
    mutationFn: (name: 'withdraw' | 'redraft' | 'reprocess') =>
      apiFetch<ApprovalDoc>(`/approval/docs/${id}/${name}`, { method: 'POST' }),
    onSuccess: async (d, name) => {
      if (name === 'redraft') {
        await done('내용을 복사해 새 기안을 만들었습니다.');
        router.push(`/approval/new?docId=${d.id}`);
      } else {
        await done(name === 'withdraw' ? '문서를 회수했습니다.' : '자동 처리를 다시 했습니다.');
      }
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '처리하지 못했습니다.'),
  });

  const d = doc.data;
  if (!d) {
    return (
      <p className="text-sm text-muted-foreground">
        {doc.isError ? '문서를 볼 수 없습니다.' : '불러오는 중…'}
      </p>
    );
  }
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/approval/inbox">
            <ArrowLeft />
            결재함
          </Link>
        </Button>
        <h2 className="text-lg font-semibold">{d.title}</h2>
        <Badge variant={STATUS_BADGE[d.status]}>{d.statusLabel}</Badge>
        <span className="text-sm text-muted-foreground tabular-nums">{d.docNo}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {d.my.stepId ? (
            <>
              <Button variant="outline" onClick={() => setDeciding('reject')}>
                반려
              </Button>
              <Button onClick={() => setDeciding('approve')}>
                {d.my.delegatedFor ? `대결 승인(${d.my.delegatedFor.name})` : '승인'}
              </Button>
            </>
          ) : null}
          {d.my.canWithdraw ? (
            <Button
              variant="outline"
              onClick={() => confirm('상신을 거두고 고칠 수 있게 할까요?') && action.mutate('withdraw')}
            >
              회수
            </Button>
          ) : null}
          {d.my.canEdit ? (
            <Button asChild>
              <Link href={`/approval/new?docId=${d.id}`}>고쳐서 상신</Link>
            </Button>
          ) : null}
          {d.status !== 'draft' ? (
            <Button variant="outline" asChild>
              <Link href={`/approval/docs/${d.id}/print`}>
                <Printer />
                인쇄
              </Link>
            </Button>
          ) : null}
          {d.my.canRedraft ? (
            <Button variant="outline" onClick={() => action.mutate('redraft')}>
              다시 기안
            </Button>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">결재란</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto px-0 pb-2">
          <Table aria-label="결재란" className="whitespace-nowrap">
            <TableHeader>
              <TableRow>
                <TableHead className="w-16 pl-5">단계</TableHead>
                <TableHead className="w-16">구분</TableHead>
                <TableHead className="min-w-40">결재자</TableHead>
                <TableHead className="w-24">상태</TableHead>
                <TableHead className="w-36">처리</TableHead>
                <TableHead className="min-w-48 pr-5">의견</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell className="pl-5 text-muted-foreground">기안</TableCell>
                <TableCell>기안</TableCell>
                <TableCell>
                  {personLabel(d.drafter)}
                  {d.department ? <span className="ml-1 text-xs text-muted-foreground">{d.department.name}</span> : null}
                </TableCell>
                <TableCell>
                  <Badge variant="muted">{d.submittedAt ? '상신' : '작성중'}</Badge>
                </TableCell>
                <TableCell className="tabular-nums">{kstDateTime(d.submittedAt)}</TableCell>
                <TableCell className="pr-5" />
              </TableRow>
              {d.steps.map((s) => (
                <TableRow
                  key={s.id}
                  className={cn(s.status === 'pending' && 'bg-primary-soft/40')}
                >
                  <TableCell className="pl-5 tabular-nums">{s.stage}</TableCell>
                  <TableCell>{s.kindLabel}</TableCell>
                  <TableCell>
                    {personLabel(s.approver)}
                    {s.delegated && s.actedBy ? (
                      <span className="ml-1 text-xs text-warning">대결 {s.actedBy.name}</span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        s.status === 'approved'
                          ? 'success'
                          : s.status === 'rejected'
                            ? 'danger'
                            : s.status === 'pending'
                              ? 'default'
                              : 'muted'
                      }
                    >
                      {s.kind === 'cc' && s.status === 'done' ? (s.read ? '확인' : '안 읽음') : s.statusLabel}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{kstDateTime(s.actedAt)}</TableCell>
                  <TableCell className="whitespace-normal pr-5">{s.comment ?? ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{d.form.name}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <DocContent doc={d} />
          {d.attachments.length ? (
            <div className="grid gap-1.5" aria-label="첨부">
              <span className="text-sm font-medium">첨부</span>
              <AttachmentsField
                files={d.attachments}
                onAdd={() => undefined}
                onRemove={() => undefined}
                canAdd={false}
                canRemove={false}
              />
            </div>
          ) : null}
        </CardContent>
      </Card>

      {d.status === 'approved' && (d.result.entryId || d.result.tradeDocId || d.result.note || d.result.error) ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">결재 후 자동 처리</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm" aria-label="자동 처리 결과">
            {d.result.note ? <p>{d.result.note}</p> : null}
            {d.result.entryId ? (
              <Link href={`/accounting/journals/${d.result.entryId}`} className="text-primary hover:underline">
                전표 초안 열기
              </Link>
            ) : null}
            {d.result.tradeDocId ? (
              <Link href={`/sales/docs/${d.result.tradeDocId}`} className="text-primary hover:underline">
                발주서 열기
              </Link>
            ) : null}
            {d.form.kind === 'purchase_request' && !d.result.tradeDocId && !d.result.error ? (
              <Link href={purchaseOrderLink(d.content)} className="text-primary hover:underline">
                발주서 만들기
              </Link>
            ) : null}
            {d.result.error ? (
              <div className="flex flex-wrap items-center gap-2 text-danger" role="alert">
                자동 처리 실패: {d.result.error}
                {d.my.canReprocess ? (
                  <Button size="sm" variant="outline" onClick={() => action.mutate('reprocess')}>
                    다시 처리
                  </Button>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {deciding ? (
        <DecideDialog
          doc={d}
          kind={deciding}
          onClose={() => setDeciding(null)}
          onDone={(m) => done(m)}
        />
      ) : null}
    </div>
  );
}

function DecideDialog({
  doc,
  kind,
  onClose,
  onDone,
}: {
  doc: ApprovalDoc;
  kind: 'approve' | 'reject';
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
}) {
  const [comment, setComment] = useState('');
  const decide = useMutation({
    mutationFn: () =>
      apiFetch<ApprovalDoc>(`/approval/docs/${doc.id}/${kind}`, { method: 'POST', json: { comment } }),
    onSuccess: async (d) => {
      await onDone(
        kind === 'reject'
          ? '반려했습니다.'
          : d.status === 'approved'
            ? '승인했습니다. 결재가 끝났습니다.'
            : '승인했습니다. 다음 결재자에게 넘어갑니다.',
      );
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '처리하지 못했습니다.'),
  });
  const label = kind === 'approve' ? '승인' : '반려';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <FormField id="decide-comment" label={kind === 'reject' ? '반려 사유' : '의견(선택)'}>
          <Input id="decide-comment" value={comment} onChange={(e) => setComment(e.target.value)} />
        </FormField>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Button
            variant={kind === 'reject' ? 'destructive' : 'default'}
            disabled={decide.isPending}
            onClick={() => decide.mutate()}
          >
            {label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap text-sm">{children || '—'}</dd>
    </div>
  );
}

/** 양식 종류별 내용 보기(인쇄 화면도 같이 쓴다) */
export function DocContent({ doc }: { doc: ApprovalDoc }) {
  const lookups = useQuery({
    queryKey: ['approval', 'lookups'],
    queryFn: () => apiFetch<Lookups>('/approval/lookups'),
  });
  const c = doc.content as Record<string, unknown>;
  const account = (id: unknown) => {
    const a = lookups.data?.accounts.find((x) => x.id === id);
    return a ? `${a.code} ${a.name}` : '';
  };
  switch (doc.form.kind) {
    case 'expense': {
      const lines = c.lines as { date: string; description: string; accountId: string | null; amount: number; evidence: unknown }[];
      return (
        <div className="grid gap-2">
          <Table aria-label="지출 내역">
            <TableHeader>
              <TableRow>
                <TableHead className="w-28">일자</TableHead>
                <TableHead>내용</TableHead>
                <TableHead className="w-44">계정</TableHead>
                <TableHead className="w-32 text-right">금액</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l, i) => (
                <TableRow key={i}>
                  <TableCell className="whitespace-nowrap tabular-nums">{l.date}</TableCell>
                  <TableCell>
                    {l.description}
                    {l.evidence ? <Badge variant="muted" className="ml-2">증빙</Badge> : null}
                  </TableCell>
                  <TableCell>{account(l.accountId)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatWon(l.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell colSpan={3}>합계</TableCell>
                <TableCell className="text-right tabular-nums">{formatWon(doc.amount)}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
          {c.memo ? <p className="text-sm text-muted-foreground">{String(c.memo)}</p> : null}
        </div>
      );
    }
    case 'proposal':
      return (
        <dl className="grid gap-4">
          <Info label="품의 내용">{String(c.body ?? '')}</Info>
          <Info label="금액">{doc.amount ? `${formatWon(doc.amount)}원` : ''}</Info>
        </dl>
      );
    case 'leave':
      return (
        <dl className="grid gap-4 sm:grid-cols-4">
          <Info label="휴가 종류">{LEAVE_TYPE_LABELS[c.leaveType as LeaveType]}</Info>
          <Info label="기간">{`${String(c.startDate)} ~ ${String(c.endDate)}`}</Info>
          <Info label="일수">{`${String(c.days)}일`}</Info>
          <Info label="사유">{String(c.reason ?? '')}</Info>
        </dl>
      );
    case 'purchase_request': {
      const lines = c.lines as { itemId: string; qty: number; memo?: string | null }[];
      const partner = lookups.data?.partners.find((p) => p.id === c.partnerId)?.name;
      return (
        <div className="grid gap-3">
          <dl className="grid gap-4 sm:grid-cols-3">
            <Info label="거래처">{partner ?? (c.partnerId ? '' : '정하지 않음')}</Info>
            <Info label="필요일">{String(c.neededBy ?? '')}</Info>
            <Info label="예상 금액">{`${formatWon(doc.amount)}원`}</Info>
          </dl>
          <Table aria-label="구매 품목">
            <TableHeader>
              <TableRow>
                <TableHead>품목</TableHead>
                <TableHead className="w-28 text-right">수량</TableHead>
                <TableHead>메모</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l, i) => {
                const item = lookups.data?.items.find((x) => x.id === l.itemId);
                return (
                  <TableRow key={i}>
                    <TableCell>{item?.name ?? ''}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {l.qty} {item?.unit ?? ''}
                    </TableCell>
                    <TableCell>{l.memo ?? ''}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {c.reason ? <p className="text-sm text-muted-foreground">사유: {String(c.reason)}</p> : null}
        </div>
      );
    }
    case 'overtime':
      return (
        <dl className="grid gap-4 sm:grid-cols-4">
          <Info label="근무일">{String(c.workDate)}</Info>
          <Info label="구분">{OVERTIME_KIND_LABELS[c.kind as OvertimeKind]}</Info>
          <Info label="시간">{`${String(c.hours)}시간`}</Info>
          <Info label="사유">{String(c.reason ?? '')}</Info>
        </dl>
      );
    default: {
      const values = (c.values ?? {}) as Record<string, unknown>;
      return (
        <dl className="grid gap-4 sm:grid-cols-2">
          {doc.form.fields.map((f) => (
            <Info key={f.key} label={f.label}>
              {values[f.key] == null
                ? ''
                : f.type === 'money'
                  ? `${formatWon(Number(values[f.key]))}원`
                  : String(values[f.key])}
            </Info>
          ))}
        </dl>
      );
    }
  }
}

/** 거래처 없이 승인된 구매요청 → 품목·수량을 채운 발주서 작성 화면 */
function purchaseOrderLink(content: Record<string, unknown>) {
  const lines = (content.lines ?? []) as { itemId: string; qty: number }[];
  const items = lines.map((l) => `${l.itemId}:${l.qty}`).join(',');
  return `/sales/docs/new?kind=purchase_order&items=${encodeURIComponent(items)}`;
}
