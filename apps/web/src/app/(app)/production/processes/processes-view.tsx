'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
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
import { formatQty } from '../../sales/_lib/trade';
import {
  type Process,
  PROCESSES_KEY,
  type ProductionItem,
  WORK_ORDERS_KEY,
  type WorkOrderStep,
} from '../_lib/production';

interface BoardRow {
  id: string;
  woNo: string;
  qty: number;
  dueDate: string | null;
  item: ProductionItem;
  receivedQty: number;
  steps: WorkOrderStep[];
}

/** 공정(P4-07): 진행 보드(진행 중인 지시의 공정별 진척)와 공정 마스터 */
export function ProcessesView() {
  return (
    <div className="grid gap-4">
      <BoardCard />
      <ProcessMasterCard />
    </div>
  );
}

/** 공정 칸: 양품 / 지시 수량과 진척 막대, 불량 */
export function StepChip({ step, qty, unit }: { step: WorkOrderStep; qty: number; unit: string }) {
  const pct = qty ? Math.min(100, Math.round((step.goodQty / qty) * 100)) : 0;
  return (
    <div
      className={cn(
        'grid min-w-28 gap-1 rounded-md border px-2 py-1.5 text-xs',
        step.status === 'done' && 'border-success/40 bg-success-soft',
        step.status === 'in_progress' && 'border-primary/40',
      )}
      aria-label={`${step.name} ${step.statusLabel} ${formatQty(step.goodQty)}${unit}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{step.name}</span>
        <span className="text-muted-foreground">{step.statusLabel}</span>
      </div>
      <span className="h-1.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden="true">
        <span className="block h-full bg-primary" style={{ width: `${pct}%` }} />
      </span>
      <span className="tabular-nums">
        {formatQty(step.goodQty)}/{formatQty(qty)}
        {step.defectQty ? (
          <span className="ml-1 text-danger">불량 {formatQty(step.defectQty)}</span>
        ) : null}
      </span>
    </div>
  );
}

function BoardCard() {
  const board = useQuery({
    queryKey: [...WORK_ORDERS_KEY, 'board'],
    queryFn: () => apiFetch<BoardRow[]>('/production/work-orders/board'),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">공정 진행 보드</CardTitle>
        <CardDescription>
          진행 중인 작업지시의 공정별 양품·불량입니다. 실적은 작업지시 화면의 공정 표에서
          등록합니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="공정 진행 보드" className="[&_td:first-child]:whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="w-40 pl-5">작업지시</TableHead>
              <TableHead className="min-w-32">품목</TableHead>
              <TableHead className="w-28">납기</TableHead>
              <TableHead className="min-w-80 pr-5">공정</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {board.data?.map((w) => (
              <TableRow key={w.id}>
                <TableCell className="pl-5">
                  <Link
                    href={`/production/work-orders/${w.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {w.woNo}
                  </Link>
                </TableCell>
                <TableCell>
                  {w.item.name}
                  <div className="text-xs text-muted-foreground tabular-nums">
                    입고 {formatQty(w.receivedQty)}/{formatQty(w.qty)} {w.item.unit}
                  </div>
                </TableCell>
                <TableCell className="tabular-nums">{w.dueDate ?? '—'}</TableCell>
                <TableCell className="pr-5">
                  {w.steps.length ? (
                    <div className="flex flex-wrap gap-2">
                      {w.steps.map((s) => (
                        <StepChip key={s.id} step={s} qty={w.qty} unit={w.item.unit} />
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted-foreground">공정 없음</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {board.data && board.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                  진행 중인 작업지시가 없습니다.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ProcessMasterCard() {
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [editing, setEditing] = useState<Process | 'new' | null>(null);
  const list = useQuery({
    queryKey: PROCESSES_KEY,
    queryFn: () => apiFetch<Process[]>('/production/processes'),
  });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">공정 마스터</CardTitle>
          <CardDescription>
            품목마다 공정 순서(라우팅)는 BOM 화면에서 정합니다. 작업지시를 만들 때 그 순서가
            복사됩니다.
          </CardDescription>
        </div>
        {writable ? (
          <Button className="ml-auto" onClick={() => setEditing('new')}>
            <Plus />
            공정 추가
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="공정 마스터">
          <TableHeader>
            <TableRow>
              <TableHead className="w-24 pl-5">코드</TableHead>
              <TableHead className="min-w-32">공정</TableHead>
              <TableHead className="w-20">구분</TableHead>
              <TableHead className="min-w-32">외주처</TableHead>
              <TableHead className="min-w-32">메모</TableHead>
              <TableHead className="w-20 pr-5">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((p) => (
              <TableRow
                key={p.id}
                className={writable ? 'cursor-pointer' : undefined}
                onClick={() => writable && setEditing(p)}
              >
                <TableCell className="pl-5 tabular-nums">{p.code}</TableCell>
                <TableCell className="font-medium">{p.name}</TableCell>
                <TableCell>{p.kindLabel}</TableCell>
                <TableCell>{p.partner?.name ?? '—'}</TableCell>
                <TableCell>{p.memo ?? ''}</TableCell>
                <TableCell className="pr-5">
                  {p.isActive ? (
                    <Badge variant="success">사용</Badge>
                  ) : (
                    <Badge variant="muted">중지</Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {list.data && list.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  공정이 없습니다. 재단·조립·도장처럼 공정을 추가하세요.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {editing ? (
        <ProcessDialog
          key={editing === 'new' ? 'new' : editing.id}
          process={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

function ProcessDialog({ process, onClose }: { process: Process | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState(process?.code ?? '');
  const [name, setName] = useState(process?.name ?? '');
  const [kind, setKind] = useState<Process['kind']>(process?.kind ?? 'internal');
  const [partnerId, setPartnerId] = useState(process?.partner?.id ?? '');
  const [memo, setMemo] = useState(process?.memo ?? '');
  const [isActive, setIsActive] = useState(process?.isActive ?? true);
  const partners = useQuery({
    queryKey: ['partners', 'active'],
    queryFn: () =>
      apiFetch<{ id: string; name: string; kind: string; isActive: boolean }[]>('/partners'),
    enabled: kind === 'outsourced',
  });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        code,
        name,
        kind,
        partnerId: kind === 'outsourced' ? partnerId : null,
        memo,
        isActive,
      };
      return process
        ? apiFetch(`/production/processes/${process.id}`, { method: 'PATCH', json: body })
        : apiFetch('/production/processes', { method: 'POST', json: body });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROCESSES_KEY });
      toast.success('공정을 저장했습니다.');
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const remove = useMutation({
    mutationFn: () => apiFetch(`/production/processes/${process!.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROCESSES_KEY });
      toast.success('공정을 삭제했습니다.');
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '삭제하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{process ? '공정 수정' : '공정 추가'}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr_8rem]">
            <FormField id="proc-code" label="공정코드">
              <Input
                id="proc-code"
                placeholder="자동"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </FormField>
            <FormField id="proc-name" label="공정명">
              <Input id="proc-name" value={name} onChange={(e) => setName(e.target.value)} />
            </FormField>
            <FormField id="proc-kind" label="구분">
              <Select
                id="proc-kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as Process['kind'])}
              >
                <option value="internal">사내</option>
                <option value="outsourced">외주</option>
              </Select>
            </FormField>
          </div>
          {kind === 'outsourced' ? (
            <FormField id="proc-partner" label="기본 외주처">
              <Select
                id="proc-partner"
                value={partnerId}
                onChange={(e) => setPartnerId(e.target.value)}
              >
                <option value="">선택 안 함</option>
                {partners.data
                  ?.filter((p) => p.isActive && p.kind !== 'customer')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </FormField>
          ) : null}
          <FormField id="proc-memo" label="메모">
            <Input id="proc-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
          </FormField>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            사용
          </label>
          <DialogFooter className="sm:justify-between">
            {process ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => confirm('이 공정을 삭제할까요?') && remove.mutate()}
              >
                삭제
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                닫기
              </Button>
              <Button type="submit" disabled={save.isPending}>
                저장
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
