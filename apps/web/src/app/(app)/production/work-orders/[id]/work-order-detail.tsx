'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ClipboardPlus,
  PackageMinus,
  PackagePlus,
  Printer,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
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
import { WonInput } from '@/components/won-input';
import { ApiError, apiFetch } from '@/lib/api';
import { formatWon } from '@/lib/format';
import { can, useSession } from '@/lib/session';
import { formatQty } from '../../../sales/_lib/trade';
import {
  MRP_KEY,
  WORK_ORDERS_KEY,
  type WorkOrder,
  type WorkOrderDocResult,
} from '../../_lib/production';
import { WORK_ORDER_BADGE } from '../work-orders-view';

const DOC_STATUS: Record<string, string> = { posted: '확정', cancelled: '취소' };
const num = (v: string) => Number(v.replace(/,/g, ''));

/** 작업지시 상세: 자재 소요·출고, 생산입고, 재공품, 문서·원가 전표 */
export function WorkOrderDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [dialog, setDialog] = useState<'issue' | 'receipt' | null>(null);
  const [logging, setLogging] = useState<WorkOrder['steps'][number] | null>(null);
  const key = [...WORK_ORDERS_KEY, id];
  const wo = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<WorkOrder>(`/production/work-orders/${id}`),
  });
  const refresh = async (next?: WorkOrder) => {
    if (next) queryClient.setQueryData(key, next);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: WORK_ORDERS_KEY }),
      queryClient.invalidateQueries({ queryKey: MRP_KEY }),
      queryClient.invalidateQueries({ queryKey: ['inventory'] }),
    ]);
  };
  const action = useMutation({
    mutationFn: (name: 'complete' | 'reopen' | 'cancel') =>
      apiFetch<WorkOrder>(`/production/work-orders/${id}/${name}`, { method: 'POST' }),
    onSuccess: async (next, name) => {
      await refresh(next);
      toast.success(
        {
          complete: '작업지시를 완료했습니다.',
          reopen: '작업지시를 다시 열었습니다.',
          cancel: '작업지시를 취소했습니다.',
        }[name],
      );
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '처리하지 못했습니다.'),
  });

  if (wo.error) {
    return (
      <p className="text-sm text-danger">
        {wo.error instanceof ApiError ? wo.error.message : '작업지시를 불러오지 못했습니다.'}
      </p>
    );
  }
  if (!wo.data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  const w = wo.data;
  const open = w.status === 'open';
  const progress = w.qty ? Math.min(100, Math.round((w.receivedQty / w.qty) * 100)) : 0;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/production/work-orders" className="text-primary hover:underline">
          작업지시 목록
        </Link>
        <span className="text-muted-foreground">/</span>
        <span className="font-medium">{w.woNo}</span>
      </div>
      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-3">
          <CardTitle className="text-base">
            {w.woNo} {w.item.name}
          </CardTitle>
          <Badge variant={WORK_ORDER_BADGE[w.status]}>{w.statusLabel}</Badge>
          {w.partner ? <Badge variant="muted">외주 {w.partner.name}</Badge> : null}
          <div className="ml-auto flex flex-wrap gap-2">
            {writable && open ? (
              <>
                <Button variant="outline" onClick={() => setDialog('issue')}>
                  <PackageMinus />
                  자재출고
                </Button>
                <Button onClick={() => setDialog('receipt')}>
                  <PackagePlus />
                  생산입고
                </Button>
                <Button
                  variant="outline"
                  disabled={action.isPending}
                  onClick={() =>
                    confirm(
                      '작업지시를 완료할까요? 마지막 생산입고가 남은 재공품을 모두 가져갑니다.',
                    ) && action.mutate('complete')
                  }
                >
                  <CheckCircle2 />
                  완료
                </Button>
                <Button
                  variant="ghost"
                  className="text-danger"
                  disabled={action.isPending}
                  onClick={() => confirm('이 작업지시를 취소할까요?') && action.mutate('cancel')}
                >
                  <XCircle />
                  취소
                </Button>
              </>
            ) : null}
            {writable && w.status === 'completed' ? (
              <Button
                variant="outline"
                disabled={action.isPending}
                onClick={() => action.mutate('reopen')}
              >
                <RotateCcw />
                다시 열기
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link href={`/production/work-orders/${w.id}/print`}>
                <Printer />
                작업지시서 인쇄
              </Link>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-muted-foreground">지시 수량</dt>
              <dd className="tabular-nums">
                {formatQty(w.qty)} {w.item.unit}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">생산입고</dt>
              <dd className="flex items-center gap-2 tabular-nums">
                <span aria-label="생산입고 누계">
                  {formatQty(w.receivedQty)} {w.item.unit}
                </span>
                <span
                  className="h-2 w-24 overflow-hidden rounded-full bg-surface-muted"
                  aria-hidden="true"
                >
                  <span className="block h-full bg-primary" style={{ width: `${progress}%` }} />
                </span>
                <span className="text-muted-foreground">{progress}%</span>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">재공품</dt>
              <dd className="tabular-nums" aria-label="재공품 금액">
                {formatWon(w.wip)}원
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">기간</dt>
              <dd className="tabular-nums">
                {w.startDate} ~ {w.dueDate ?? ''}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">완성품 창고</dt>
              <dd>{w.warehouse.name}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">자재 창고</dt>
              <dd>{w.materialWarehouse.name}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">생산계획</dt>
              <dd>{w.plan ? `${w.plan.planDate} 납기` : '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">메모</dt>
              <dd>{w.memo ?? '—'}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">자재</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto px-0 pb-2">
          <Table aria-label="작업지시 자재" className="whitespace-nowrap">
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-44 pl-5">자재</TableHead>
                <TableHead className="w-40">BOM</TableHead>
                <TableHead className="w-28 text-right">소요량</TableHead>
                <TableHead className="w-28 text-right">출고·소모</TableHead>
                <TableHead className="w-28 pr-5 text-right">남은 양</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {w.materials.map((m) => (
                <TableRow key={m.item.id}>
                  <TableCell className="pl-5">
                    {m.item.name}
                    {m.trackLot ? (
                      <Badge variant="muted" className="ml-2">
                        LOT
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatQty(m.bomQty)}
                    {m.item.unit} / {formatQty(m.bomBaseQty)}
                    {w.item.unit}
                    {m.lossRate ? ` · 로스 ${m.lossRate}%` : ''}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatQty(m.requiredQty)} {m.item.unit}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatQty(m.issuedQty)}
                  </TableCell>
                  <TableCell className="pr-5 text-right tabular-nums">
                    {formatQty(m.remainingQty)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {w.steps.length > 0 ? (
        <StepsCard
          wo={w}
          writable={writable && open}
          onLog={(st) => setLogging(st)}
          onDone={refresh}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">생산 문서</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto px-0 pb-2">
          <Table aria-label="생산 문서" className="whitespace-nowrap">
            <TableHeader>
              <TableRow>
                <TableHead className="w-24 pl-5">종류</TableHead>
                <TableHead className="w-44">번호</TableHead>
                <TableHead className="w-28">일자</TableHead>
                <TableHead className="w-28 text-right">입고 수량</TableHead>
                <TableHead className="w-20">상태</TableHead>
                <TableHead className="min-w-40 pr-5">원가 전표</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {w.docs.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="pl-5">{d.kindLabel}</TableCell>
                  <TableCell>
                    <Link href={`/sales/docs/${d.id}`} className="text-primary hover:underline">
                      {d.docNo}
                    </Link>
                  </TableCell>
                  <TableCell className="tabular-nums">{d.docDate}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {d.receiptQty != null ? `${formatQty(d.receiptQty)} ${w.item.unit}` : ''}
                  </TableCell>
                  <TableCell>{DOC_STATUS[d.status] ?? d.status}</TableCell>
                  <TableCell className="pr-5">
                    {d.costEntry ? (
                      <Link
                        href={`/accounting/journals/${d.costEntry.id}`}
                        className="text-primary hover:underline"
                      >
                        {d.costEntry.number}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {w.docs.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                    아직 자재출고·생산입고가 없습니다.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {dialog === 'issue' ? (
        <IssueDialog wo={w} onClose={() => setDialog(null)} onDone={refresh} />
      ) : null}
      {dialog === 'receipt' ? (
        <ReceiptDialog wo={w} onClose={() => setDialog(null)} onDone={refresh} />
      ) : null}
      {logging ? (
        <StepLogDialog wo={w} step={logging} onClose={() => setLogging(null)} onDone={refresh} />
      ) : null}
    </div>
  );
}

type DoneFn = (next?: WorkOrder) => Promise<void>;

/** 자재출고: 남은 소요량이 미리 채워진다. LOT 자재는 LOT 번호를 넣는다 */
function IssueDialog({
  wo,
  onClose,
  onDone,
}: {
  wo: WorkOrder;
  onClose: () => void;
  onDone: DoneFn;
}) {
  const [docDate, setDocDate] = useState(todayInKorea());
  const [rows, setRows] = useState(() =>
    wo.materials.map((m) => ({
      itemId: m.item.id,
      qty: m.remainingQty ? String(m.remainingQty) : '',
      lotNo: '',
    })),
  );
  const save = useMutation({
    mutationFn: () =>
      apiFetch<WorkOrderDocResult>(`/production/work-orders/${wo.id}/issues`, {
        method: 'POST',
        json: {
          docDate,
          lines: rows
            .filter((r) => num(r.qty) > 0)
            .map((r) => ({ itemId: r.itemId, qty: num(r.qty), lotNo: r.lotNo })),
        },
      }),
    onSuccess: async (r) => {
      await onDone(r.workOrder);
      toast.success(`자재출고 ${r.doc.docNo}을(를) 저장했습니다.`);
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>자재출고</DialogTitle>
          <DialogDescription>
            {wo.materialWarehouse.name}에서 꺼낸 자재가 이 작업지시의 재공품이 됩니다.
            {wo.partner ? ` 외주처(${wo.partner.name})로 보내는 사급 자재입니다.` : ''}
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
          <FormField id="issue-date" label="출고일" className="w-44">
            <Input
              id="issue-date"
              type="date"
              value={docDate}
              onChange={(e) => setDocDate(e.target.value)}
            />
          </FormField>
          <Table aria-label="출고 자재">
            <TableHeader>
              <TableRow>
                <TableHead>자재</TableHead>
                <TableHead className="w-32 text-right">수량</TableHead>
                <TableHead className="w-36">LOT</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {wo.materials.map((m, i) => (
                <TableRow key={m.item.id}>
                  <TableCell>
                    {m.item.name}
                    <span className="ml-2 text-xs text-muted-foreground">
                      남은 {formatQty(m.remainingQty)}
                      {m.item.unit}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Input
                      aria-label={`${m.item.name} 출고 수량`}
                      inputMode="decimal"
                      className="text-right"
                      value={rows[i]!.qty}
                      onChange={(e) =>
                        setRows((list) =>
                          list.map((r, j) => (j === i ? { ...r, qty: e.target.value } : r)),
                        )
                      }
                    />
                  </TableCell>
                  <TableCell>
                    {m.trackLot ? (
                      <Input
                        aria-label={`${m.item.name} LOT`}
                        value={rows[i]!.lotNo}
                        onChange={(e) =>
                          setRows((list) =>
                            list.map((r, j) => (j === i ? { ...r, lotNo: e.target.value } : r)),
                          )
                        }
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? '저장 중…' : '출고'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 생산입고: 완성 수량, BOM 기준 자재 자동 소모, 이 입고로 완료 */
function ReceiptDialog({
  wo,
  onClose,
  onDone,
}: {
  wo: WorkOrder;
  onClose: () => void;
  onDone: DoneFn;
}) {
  const left = Math.max(0, Math.round((wo.qty - wo.receivedQty) * 1000) / 1000);
  // 공정이 있으면 마지막 공정 양품 중 아직 입고하지 않은 수량을 기본으로
  const lastStep = wo.steps.at(-1);
  const ready = lastStep
    ? Math.max(0, Math.round((lastStep.goodQty - wo.receivedQty) * 1000) / 1000)
    : left;
  const initial = lastStep && ready > 0 ? Math.min(left, ready) : left;
  const [docDate, setDocDate] = useState(todayInKorea());
  const [qty, setQty] = useState(initial ? String(initial) : '');
  const [lotNo, setLotNo] = useState('');
  const [backflush, setBackflush] = useState(true);
  const [complete, setComplete] = useState(initial >= left);
  const [unitPrice, setUnitPrice] = useState(0);
  const [evidenceType, setEvidenceType] = useState('tax_invoice');
  const outsourced = !!wo.partner;
  const fee = Math.floor(num(qty) * unitPrice);
  const save = useMutation({
    mutationFn: () =>
      apiFetch<WorkOrderDocResult>(`/production/work-orders/${wo.id}/receipts`, {
        method: 'POST',
        json: {
          docDate,
          qty: num(qty),
          lotNo,
          backflush,
          complete,
          ...(outsourced ? { unitPrice, evidenceType } : {}),
        },
      }),
    onSuccess: async (r) => {
      await onDone(r.workOrder);
      toast.success(`생산입고 ${r.doc.docNo}을(를) 저장했습니다.`);
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>생산입고</DialogTitle>
          <DialogDescription>
            {wo.item.name}을(를) {wo.warehouse.name}에 넣습니다. 남은 지시 수량 {formatQty(left)}
            {wo.item.unit}.
            {lastStep
              ? ` 마지막 공정(${lastStep.name}) 양품 중 입고하지 않은 수량 ${formatQty(ready)}${wo.item.unit}.`
              : ''}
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
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField id="receipt-date" label="입고일">
              <Input
                id="receipt-date"
                type="date"
                value={docDate}
                onChange={(e) => setDocDate(e.target.value)}
              />
            </FormField>
            <FormField id="receipt-qty" label={`완성 수량(${wo.item.unit})`}>
              <Input
                id="receipt-qty"
                inputMode="decimal"
                className="text-right"
                value={qty}
                onChange={(e) => {
                  setQty(e.target.value);
                  setComplete(num(e.target.value) >= left);
                }}
              />
            </FormField>
            <FormField id="receipt-lot" label="LOT(선택)">
              <Input id="receipt-lot" value={lotNo} onChange={(e) => setLotNo(e.target.value)} />
            </FormField>
          </div>
          {outsourced ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField id="receipt-price" label="가공단가(원)">
                <WonInput
                  id="receipt-price"
                  className="text-right"
                  value={unitPrice}
                  onValueChange={setUnitPrice}
                />
              </FormField>
              <FormField id="receipt-evidence" label="증빙">
                <Select
                  id="receipt-evidence"
                  value={evidenceType}
                  onChange={(e) => setEvidenceType(e.target.value)}
                >
                  <option value="tax_invoice">세금계산서</option>
                  <option value="invoice">계산서</option>
                  <option value="card">카드</option>
                  <option value="cash_receipt">현금영수증</option>
                  <option value="none">없음</option>
                </Select>
              </FormField>
              <div className="grid content-end gap-1 text-sm">
                <span className="text-muted-foreground">외주가공비(공급가액)</span>
                <span className="tabular-nums" aria-label="외주가공비">
                  {formatWon(fee)}원
                </span>
              </div>
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={backflush}
              onChange={(e) => setBackflush(e.target.checked)}
            />
            BOM 기준 자재 자동 소모(이미 출고한 만큼은 빼고)
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={complete}
              onChange={(e) => setComplete(e.target.checked)}
            />
            이 입고로 작업지시 완료(남은 재공품을 이 입고 원가에 넣습니다)
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? '저장 중…' : '입고'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 공정(P4-07): 공정별 양품·불량·상태와 일자별 실적 */
function StepsCard({
  wo,
  writable,
  onLog,
  onDone,
}: {
  wo: WorkOrder;
  writable: boolean;
  onLog: (step: WorkOrder['steps'][number]) => void;
  onDone: DoneFn;
}) {
  const call = useMutation({
    mutationFn: (req: { path: string; method: 'PATCH' | 'DELETE'; json?: object }) =>
      apiFetch<WorkOrder>(`/production/work-orders/${wo.id}/${req.path}`, {
        method: req.method,
        json: req.json,
      }),
    onSuccess: (next) => onDone(next),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '처리하지 못했습니다.'),
  });
  const logs = wo.steps.flatMap((st) => st.logs.map((l) => ({ ...l, step: st.name })));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">공정</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 overflow-x-auto px-0 pb-2">
        <Table aria-label="작업지시 공정" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 pl-5">#</TableHead>
              <TableHead className="min-w-28">공정</TableHead>
              <TableHead className="w-20">상태</TableHead>
              <TableHead className="w-28 text-right">양품</TableHead>
              <TableHead className="w-28 text-right">불량</TableHead>
              <TableHead className="w-48">기간</TableHead>
              <TableHead className="w-56 pr-5" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {wo.steps.map((st) => (
              <TableRow key={st.id}>
                <TableCell className="pl-5 text-muted-foreground">{st.seq}</TableCell>
                <TableCell>
                  {st.name}
                  {st.partnerName ? (
                    <span className="ml-2 text-xs text-muted-foreground">
                      외주 {st.partnerName}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      st.status === 'done'
                        ? 'success'
                        : st.status === 'in_progress'
                          ? 'default'
                          : 'muted'
                    }
                  >
                    {st.statusLabel}
                  </Badge>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQty(st.goodQty)} / {formatQty(wo.qty)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {st.defectQty ? `${formatQty(st.defectQty)} (${st.defectRate}%)` : '—'}
                </TableCell>
                <TableCell className="tabular-nums">
                  {st.startedOn ? `${st.startedOn} ~ ${st.finishedOn ?? ''}` : '—'}
                </TableCell>
                <TableCell className="pr-5 text-right">
                  {writable ? (
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => onLog(st)}>
                        <ClipboardPlus />
                        실적 등록
                      </Button>
                      {st.status !== 'done' ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={call.isPending}
                          onClick={() =>
                            call.mutate({
                              path: `steps/${st.id}`,
                              method: 'PATCH',
                              json: { status: 'done' },
                            })
                          }
                        >
                          완료로
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {logs.length > 0 ? (
          <Table aria-label="공정 실적" className="whitespace-nowrap">
            <TableHeader>
              <TableRow>
                <TableHead className="w-28 pl-5">일자</TableHead>
                <TableHead className="min-w-24">공정</TableHead>
                <TableHead className="w-24 text-right">양품</TableHead>
                <TableHead className="w-24 text-right">불량</TableHead>
                <TableHead className="w-28">작업자</TableHead>
                <TableHead className="min-w-32">메모</TableHead>
                <TableHead className="w-12 pr-5" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs
                .sort((a, b) => a.logDate.localeCompare(b.logDate))
                .map((l) => (
                  <TableRow key={l.id}>
                    <TableCell className="pl-5 tabular-nums">{l.logDate}</TableCell>
                    <TableCell>{l.step}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatQty(l.goodQty)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {l.defectQty ? formatQty(l.defectQty) : ''}
                    </TableCell>
                    <TableCell>{l.worker ?? ''}</TableCell>
                    <TableCell>{l.memo ?? ''}</TableCell>
                    <TableCell className="pr-5">
                      {writable ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`${l.logDate} ${l.step} 실적 삭제`}
                          onClick={() =>
                            confirm('이 실적을 지울까요?') &&
                            call.mutate({ path: `step-logs/${l.id}`, method: 'DELETE' })
                          }
                        >
                          <Trash2 />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        ) : null}
      </CardContent>
    </Card>
  );
}

function StepLogDialog({
  wo,
  step,
  onClose,
  onDone,
}: {
  wo: WorkOrder;
  step: WorkOrder['steps'][number];
  onClose: () => void;
  onDone: DoneFn;
}) {
  const at = wo.steps.findIndex((s) => s.id === step.id);
  const prev = wo.steps[at - 1];
  const limit = prev ? Math.max(0, Math.round((prev.goodQty - step.goodQty) * 1000) / 1000) : null;
  const [logDate, setLogDate] = useState(todayInKorea());
  const [good, setGood] = useState(limit ? String(limit) : '');
  const [defect, setDefect] = useState('');
  const [worker, setWorker] = useState('');
  const [memo, setMemo] = useState('');
  const save = useMutation({
    mutationFn: () =>
      apiFetch<WorkOrder>(`/production/work-orders/${wo.id}/steps/${step.id}/logs`, {
        method: 'POST',
        json: {
          logDate,
          goodQty: good.trim() ? num(good) : 0,
          defectQty: defect.trim() ? num(defect) : 0,
          worker,
          memo,
        },
      }),
    onSuccess: async (next) => {
      await onDone(next);
      toast.success(`${step.name} 실적을 등록했습니다.`);
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{step.name} 실적 등록</DialogTitle>
          <DialogDescription>
            지금까지 양품 {formatQty(step.goodQty)}
            {wo.item.unit}
            {prev
              ? ` · 앞 공정(${prev.name})에서 넘어온 ${formatQty(limit ?? 0)}${wo.item.unit}까지`
              : ''}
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
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField id="log-date" label="일자">
              <Input
                id="log-date"
                type="date"
                value={logDate}
                onChange={(e) => setLogDate(e.target.value)}
              />
            </FormField>
            <FormField id="log-good" label="양품">
              <Input
                id="log-good"
                inputMode="decimal"
                className="text-right"
                value={good}
                onChange={(e) => setGood(e.target.value)}
              />
            </FormField>
            <FormField id="log-defect" label="불량">
              <Input
                id="log-defect"
                inputMode="decimal"
                className="text-right"
                value={defect}
                onChange={(e) => setDefect(e.target.value)}
              />
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <FormField id="log-worker" label="작업자">
              <Input id="log-worker" value={worker} onChange={(e) => setWorker(e.target.value)} />
            </FormField>
            <FormField id="log-memo" label="메모">
              <Input id="log-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
            </FormField>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? '저장 중…' : '등록'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
