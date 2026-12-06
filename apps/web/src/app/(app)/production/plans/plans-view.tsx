'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import type { ProductionPlanStatus } from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Factory, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Combobox } from '@/components/combobox';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { formatQty } from '../../sales/_lib/trade';
import { WorkOrderDialog, type WorkOrderPrefill } from '../_components/work-order-dialog';
import {
  BOMS_KEY,
  type BomListRow,
  MRP_KEY,
  PLANS_KEY,
  type ProductionItem,
} from '../_lib/production';

interface Plan {
  id: string;
  item: ProductionItem;
  planDate: string;
  qty: number;
  status: ProductionPlanStatus;
  statusLabel: string;
  memo: string | null;
  source: { docId: string; docNo: string; partnerName: string | null } | null;
}

type StatusFilter = ProductionPlanStatus | 'all';

/** 생산계획(MPS, P4-02): 무엇을 언제까지 몇 개 만들지. 진행 중인 계획이 MRP 의 수요가 된다 */
export function PlansView() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [status, setStatus] = useState<StatusFilter>('open');
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [making, setMaking] = useState<WorkOrderPrefill | null>(null);
  const plans = useQuery({
    queryKey: [...PLANS_KEY, status],
    queryFn: () =>
      apiFetch<Plan[]>(`/production/plans${status === 'all' ? '' : `?status=${status}`}`),
  });
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: PLANS_KEY }),
      queryClient.invalidateQueries({ queryKey: MRP_KEY }),
    ]);
  const importOrders = useMutation({
    mutationFn: () =>
      apiFetch<{ created: number }>('/production/plans/from-orders', { method: 'POST' }),
    onSuccess: async ({ created }) => {
      await invalidate();
      if (created) toast.success(`주문서에서 생산계획 ${created}건을 가져왔습니다.`);
      else toast.info('새로 가져올 주문이 없습니다.');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '가져오지 못했습니다.'),
  });
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) =>
      apiFetch(`/production/plans/${id}`, { method: 'PATCH', json: body }),
    onSuccess: invalidate,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/production/plans/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await invalidate();
      toast.success('생산계획을 삭제했습니다.');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '삭제하지 못했습니다.'),
  });
  const total = (plans.data ?? []).length;

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">생산계획</CardTitle>
        <Select
          aria-label="상태"
          className="w-32"
          value={status}
          onChange={(e) => setStatus(e.target.value as StatusFilter)}
        >
          <option value="open">진행 중</option>
          <option value="closed">완료</option>
          <option value="all">전체</option>
        </Select>
        <p className="text-sm text-muted-foreground">
          진행 중인 계획이 자재소요(MRP)의 수요가 됩니다. {total ? `${total}건` : ''}
        </p>
        {writable ? (
          <div className="ml-auto flex gap-2">
            <Button
              variant="outline"
              disabled={importOrders.isPending}
              onClick={() => importOrders.mutate()}
            >
              <Download />
              주문에서 가져오기
            </Button>
            <Button onClick={() => setEditing('new')}>
              <Plus />
              생산계획 추가
            </Button>
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="생산계획">
          <TableHeader>
            <TableRow>
              <TableHead className="w-28 pl-5">납기</TableHead>
              <TableHead className="min-w-48">품목</TableHead>
              <TableHead className="w-28 text-right">수량</TableHead>
              <TableHead className="w-20">상태</TableHead>
              <TableHead className="min-w-40">주문서</TableHead>
              <TableHead className="min-w-32">메모</TableHead>
              <TableHead className="w-56 pr-5" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {plans.data?.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="pl-5 tabular-nums">{p.planDate}</TableCell>
                <TableCell>
                  {writable ? (
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline"
                      onClick={() => setEditing(p)}
                    >
                      {p.item.name}
                    </button>
                  ) : (
                    p.item.name
                  )}
                  <span className="ml-2 text-xs text-muted-foreground">{p.item.code}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQty(p.qty)} {p.item.unit}
                </TableCell>
                <TableCell>
                  <Badge variant={p.status === 'open' ? 'default' : 'muted'}>{p.statusLabel}</Badge>
                </TableCell>
                <TableCell>
                  {p.source ? (
                    <Link
                      href={`/sales/docs/${p.source.docId}`}
                      className="text-primary hover:underline"
                    >
                      {p.source.docNo}
                    </Link>
                  ) : (
                    '—'
                  )}
                  {p.source?.partnerName ? (
                    <span className="ml-2 text-muted-foreground">{p.source.partnerName}</span>
                  ) : null}
                </TableCell>
                <TableCell>{p.memo ?? ''}</TableCell>
                <TableCell className="pr-5 text-right">
                  {writable ? (
                    <div className="flex justify-end gap-1">
                      {p.status === 'open' ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setMaking({
                              itemId: p.item.id,
                              qty: p.qty,
                              dueDate: p.planDate,
                              planId: p.id,
                            })
                          }
                        >
                          <Factory />
                          작업지시
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={patch.isPending}
                        onClick={() =>
                          patch.mutate({
                            id: p.id,
                            body: { status: p.status === 'open' ? 'closed' : 'open' },
                          })
                        }
                      >
                        {p.status === 'open' ? '완료' : '다시 열기'}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${p.planDate} ${p.item.name} 계획 삭제`}
                        onClick={() => confirm('이 생산계획을 삭제할까요?') && remove.mutate(p.id)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
            {plans.data && plans.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                  생산계획이 없습니다. 직접 추가하거나 진행 중인 주문서에서 가져오세요.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {editing ? (
        <PlanDialog
          key={editing === 'new' ? 'new' : editing.id}
          plan={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={invalidate}
        />
      ) : null}
      {making ? <WorkOrderDialog prefill={making} onClose={() => setMaking(null)} /> : null}
    </Card>
  );
}

function PlanDialog({
  plan,
  onClose,
  onSaved,
}: {
  plan: Plan | null;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const [itemId, setItemId] = useState<string | null>(plan?.item.id ?? null);
  const [planDate, setPlanDate] = useState(plan?.planDate ?? todayInKorea());
  const [qty, setQty] = useState(plan ? String(plan.qty) : '');
  const [memo, setMemo] = useState(plan?.memo ?? '');
  const boms = useQuery({
    queryKey: BOMS_KEY,
    queryFn: () => apiFetch<BomListRow[]>('/production/boms'),
  });
  const options = (boms.data ?? []).map((b) => ({
    id: b.item.id,
    code: b.item.code,
    name: b.item.name,
    hint: b.item.spec ?? undefined,
  }));
  const unit = boms.data?.find((b) => b.item.id === itemId)?.item.unit ?? plan?.item.unit ?? '';
  const save = useMutation({
    mutationFn: () => {
      const body = { planDate, qty: Number(qty.replace(/,/g, '')), memo };
      return plan
        ? apiFetch(`/production/plans/${plan.id}`, { method: 'PATCH', json: body })
        : apiFetch('/production/plans', { method: 'POST', json: { ...body, itemId } });
    },
    onSuccess: async () => {
      await onSaved();
      toast.success('생산계획을 저장했습니다.');
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{plan ? '생산계획 수정' : '생산계획 추가'}</DialogTitle>
          <DialogDescription>BOM 이 있는 품목만 계획을 세울 수 있습니다.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <FormField id="plan-item" label="품목">
            <Combobox
              aria-label="품목"
              items={options}
              value={itemId}
              onChange={(id) => setItemId(id)}
              disabled={!!plan}
              placeholder="BOM 있는 품목 검색"
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="plan-date" label="납기">
              <Input
                id="plan-date"
                type="date"
                value={planDate}
                onChange={(e) => setPlanDate(e.target.value)}
              />
            </FormField>
            <FormField id="plan-qty" label={`수량${unit ? `(${unit})` : ''}`}>
              <Input
                id="plan-qty"
                inputMode="decimal"
                className="text-right"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
              />
            </FormField>
          </div>
          <FormField id="plan-memo" label="메모">
            <Input id="plan-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? '저장 중…' : '저장'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
