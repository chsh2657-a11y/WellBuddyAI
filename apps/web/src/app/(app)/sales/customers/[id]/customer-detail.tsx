'use client';

import { formatWon, todayInKorea } from '@wellbuddy/accounting-core';
import {
  formatBizRegNo,
  SALES_ACTIVITY_KIND_LABELS,
  SALES_ACTIVITY_KINDS,
  type SalesActivityKind,
  TRADE_DOC_STATUS_LABELS,
  type TradeDocKind,
  type TradeDocStatus,
} from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePlus2, NotebookPen, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { STATUS_VARIANT } from '../../_lib/trade';
import { CUSTOMERS_KEY, type NextAction, NextActionText } from '../customers-view';

interface Activity {
  id: string;
  activityDate: string;
  kind: SalesActivityKind;
  kindLabel: string;
  subject: string;
  content: string | null;
  nextAction: string | null;
  nextActionDate: string | null;
  done: boolean;
  createdByName: string | null;
}

interface Detail {
  partner: {
    id: string;
    code: string;
    name: string;
    bizRegNo: string | null;
    representative: string | null;
    phone: string | null;
    email: string | null;
    contactName: string | null;
  };
  bucketLabels: string[];
  receivable: number;
  overdue: number;
  buckets: number[];
  yearSales: number;
  lastSaleDate: string | null;
  openOrders: number;
  nextAction: NextAction | null;
  docs: {
    id: string;
    kind: TradeDocKind;
    kindLabel: string;
    docNo: string;
    docDate: string;
    status: TradeDocStatus;
    total: number;
  }[];
  activities: Activity[];
}

/** 매출처 상세: 미수금(연령 구간)·올해 매출·최근 문서와 영업 이력 */
export function CustomerDetail({ id }: { id: string }) {
  const { data: session } = useSession();
  const writable = can(session, 'sales', 'write');
  const accounting = can(session, 'accounting', 'read');
  const today = todayInKorea();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const key = [...CUSTOMERS_KEY, 'detail', id];
  const detail = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<Detail>(`/sales/customers/${id}`),
  });
  const receivableAccount = useQuery({
    queryKey: ['accounts'],
    queryFn: () => apiFetch<{ id: string; code: string }[]>('/accounts'),
    enabled: accounting,
    select: (rows) => rows.find((a) => a.code === '108')?.id,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: CUSTOMERS_KEY });
    void queryClient.invalidateQueries({ queryKey: ['sales', 'activities'] });
  };
  const toggle = useMutation({
    mutationFn: (a: Activity) =>
      apiFetch(`/sales/activities/${a.id}`, { method: 'PATCH', json: { done: !a.done } }),
    // 체크하자마자 바뀌어 보이게 하고, 실패하면 다시 불러와 되돌린다
    onMutate: (a) => {
      queryClient.setQueryData<Detail>(key, (old) =>
        old
          ? {
              ...old,
              activities: old.activities.map((x) => (x.id === a.id ? { ...x, done: !a.done } : x)),
            }
          : old,
      );
    },
    onSettled: refresh,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const remove = useMutation({
    mutationFn: (a: Activity) => apiFetch(`/sales/activities/${a.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      toast.success('영업 활동을 지웠습니다.');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '지우지 못했습니다.'),
  });

  const d = detail.data;
  if (!d) {
    return (
      <p className="text-sm text-muted-foreground">
        {detail.isError ? '거래처를 찾을 수 없습니다.' : '불러오는 중…'}
      </p>
    );
  }
  const p = d.partner;

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-start gap-3">
          <div className="grid gap-1">
            <CardTitle>{p.name}</CardTitle>
            <p className="text-sm text-muted-foreground">
              {[
                p.code,
                p.bizRegNo ? formatBizRegNo(p.bizRegNo) : null,
                p.representative ? `대표 ${p.representative}` : null,
                p.contactName ? `담당 ${p.contactName}` : null,
                p.phone,
                p.email,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {writable ? (
              <>
                <Button size="sm" onClick={() => setAdding(true)}>
                  <NotebookPen />
                  영업 활동 기록
                </Button>
                <Button asChild size="sm" variant="outline">
                  <Link href={`/sales/docs/new?kind=quote&partner=${p.id}`}>
                    <FilePlus2 />새 견적서
                  </Link>
                </Button>
              </>
            ) : null}
            {receivableAccount.data ? (
              <Button asChild size="sm" variant="outline">
                <Link
                  href={`/accounting/reports/ledger?accountId=${receivableAccount.data}&partnerId=${p.id}`}
                >
                  거래처원장
                </Link>
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="grid gap-1">
            <CardDescription>미수금</CardDescription>
            <p className="text-2xl font-semibold tabular-nums">{formatWon(d.receivable)}원</p>
            <ul className="grid gap-0.5 text-xs text-muted-foreground" aria-label="미수금 연령">
              {d.bucketLabels.map((label, i) =>
                d.buckets[i] ? (
                  <li key={label} className={cn('flex justify-between', i > 0 && 'text-warning')}>
                    <span>{label}</span>
                    <span className="tabular-nums">{formatWon(d.buckets[i]!)}</span>
                  </li>
                ) : null,
              )}
            </ul>
          </div>
          <div className="grid content-start gap-1">
            <CardDescription>올해 매출(공급가액, 반품 차감)</CardDescription>
            <p className="text-2xl font-semibold tabular-nums">{formatWon(d.yearSales)}원</p>
            <p className="text-xs text-muted-foreground">마지막 판매 {d.lastSaleDate ?? '—'}</p>
          </div>
          <div className="grid content-start gap-1">
            <CardDescription>진행 중 견적·주문 / 다음 할 일</CardDescription>
            <p className="text-2xl font-semibold tabular-nums">{d.openOrders}건</p>
            <p className="text-xs">
              <NextActionText next={d.nextAction} today={today} />
            </p>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">영업 이력</CardTitle>
          </CardHeader>
          <CardContent>
            {d.activities.length === 0 ? (
              <p className="text-sm text-muted-foreground">기록한 영업 활동이 없습니다.</p>
            ) : (
              <ol className="grid gap-3" aria-label="영업 이력">
                {d.activities.map((a) => (
                  <li key={a.id} className="grid gap-1 border-l-2 pl-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="tabular-nums text-muted-foreground">{a.activityDate}</span>
                      <Badge variant="muted">{a.kindLabel}</Badge>
                      <span className="font-medium">{a.subject}</span>
                      {a.createdByName ? (
                        <span className="text-xs text-muted-foreground">{a.createdByName}</span>
                      ) : null}
                      {writable ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto"
                          aria-label={`${a.subject} 지우기`}
                          onClick={() => confirm('이 영업 활동을 지울까요?') && remove.mutate(a)}
                        >
                          <Trash2 />
                        </Button>
                      ) : null}
                    </div>
                    {a.content ? <p className="whitespace-pre-wrap text-sm">{a.content}</p> : null}
                    {a.nextAction || a.nextActionDate ? (
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={a.done}
                          disabled={!writable}
                          aria-label={`${a.nextAction ?? a.subject} 완료`}
                          onChange={() => toggle.mutate(a)}
                        />
                        <span className={cn(a.done && 'text-muted-foreground line-through')}>
                          다음 할 일: {a.nextActionDate ?? ''} {a.nextAction ?? ''}
                        </span>
                      </label>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">최근 판매 문서</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto px-0 pb-2">
            <Table aria-label="최근 판매 문서">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-28 pl-5">일자</TableHead>
                  <TableHead>문서</TableHead>
                  <TableHead className="w-32 text-right">합계</TableHead>
                  <TableHead className="w-24 pr-5">상태</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {d.docs.map((doc) => (
                  <TableRow key={doc.id}>
                    <TableCell className="whitespace-nowrap pl-5 tabular-nums">
                      {doc.docDate}
                    </TableCell>
                    <TableCell>
                      <Link
                        href={`/sales/docs/${doc.id}`}
                        className="whitespace-nowrap hover:underline"
                      >
                        {doc.kindLabel} {doc.docNo}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatWon(doc.total)}
                    </TableCell>
                    <TableCell className="pr-5">
                      <Badge variant={STATUS_VARIANT[doc.status]}>
                        {TRADE_DOC_STATUS_LABELS[doc.status]}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {d.docs.length === 0 ? (
              <p className="px-5 text-sm text-muted-foreground">판매 문서가 없습니다.</p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {adding ? (
        <ActivityDialog
          partnerId={p.id}
          partnerName={p.name}
          onClose={() => setAdding(false)}
          onSaved={refresh}
        />
      ) : null}
    </div>
  );
}

function ActivityDialog({
  partnerId,
  partnerName,
  onClose,
  onSaved,
}: {
  partnerId: string;
  partnerName: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    activityDate: todayInKorea(),
    kind: 'call' as SalesActivityKind,
    subject: '',
    content: '',
    nextAction: '',
    nextActionDate: '',
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/sales/customers/${partnerId}/activities`, { method: 'POST', json: form }),
    onSuccess: () => {
      onSaved();
      toast.success('영업 활동을 기록했습니다.');
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>영업 활동 기록</DialogTitle>
          <DialogDescription>
            {partnerName}와(과)의 전화·방문·메일·미팅을 남깁니다.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[10rem_8rem_1fr]">
            <FormField id="act-date" label="일자">
              <Input
                id="act-date"
                type="date"
                value={form.activityDate}
                onChange={(e) => set({ activityDate: e.target.value })}
              />
            </FormField>
            <FormField id="act-kind" label="종류">
              <Select
                id="act-kind"
                value={form.kind}
                onChange={(e) => set({ kind: e.target.value as SalesActivityKind })}
              >
                {SALES_ACTIVITY_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {SALES_ACTIVITY_KIND_LABELS[k]}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="act-subject" label="제목">
              <Input
                id="act-subject"
                value={form.subject}
                onChange={(e) => set({ subject: e.target.value })}
              />
            </FormField>
          </div>
          <FormField id="act-content" label="내용">
            <textarea
              id="act-content"
              rows={3}
              className="w-full rounded-md border bg-transparent px-3 py-2 text-sm"
              value={form.content}
              onChange={(e) => set({ content: e.target.value })}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
            <FormField id="act-next" label="다음 할 일">
              <Input
                id="act-next"
                placeholder="예: 수정 견적 보내기"
                value={form.nextAction}
                onChange={(e) => set({ nextAction: e.target.value })}
              />
            </FormField>
            <FormField id="act-next-date" label="다음 할 일 날짜">
              <Input
                id="act-next-date"
                type="date"
                value={form.nextActionDate}
                onChange={(e) => set({ nextActionDate: e.target.value })}
              />
            </FormField>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              <Plus />
              {save.isPending ? '저장 중…' : '기록'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
