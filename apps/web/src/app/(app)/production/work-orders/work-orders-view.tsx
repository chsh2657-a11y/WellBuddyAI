'use client';

import type { WorkOrderStatus } from '@wellbuddy/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { apiFetch } from '@/lib/api';
import { formatWon } from '@/lib/format';
import { can, useSession } from '@/lib/session';
import { formatQty } from '../../sales/_lib/trade';
import { WorkOrderDialog } from '../_components/work-order-dialog';
import { WORK_ORDERS_KEY, type WorkOrderListRow } from '../_lib/production';

type StatusFilter = WorkOrderStatus | 'all';

export const WORK_ORDER_BADGE = {
  open: 'default',
  completed: 'success',
  cancelled: 'muted',
} as const;

/** 작업지시(P4-04): 진행 중·완료·취소, 생산입고 누계와 남은 재공품 */
export function WorkOrdersView() {
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [status, setStatus] = useState<StatusFilter>('open');
  const [creating, setCreating] = useState(false);
  const list = useQuery({
    queryKey: [...WORK_ORDERS_KEY, status],
    queryFn: () =>
      apiFetch<WorkOrderListRow[]>(
        `/production/work-orders${status === 'all' ? '' : `?status=${status}`}`,
      ),
  });

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">작업지시</CardTitle>
        <Select
          aria-label="상태"
          className="w-32"
          value={status}
          onChange={(e) => setStatus(e.target.value as StatusFilter)}
        >
          <option value="open">진행 중</option>
          <option value="completed">완료</option>
          <option value="cancelled">취소</option>
          <option value="all">전체</option>
        </Select>
        <p className="text-sm text-muted-foreground">
          자재출고·생산입고는 작업지시를 열어 입력합니다. 생산입고 때 BOM 기준으로 자재가 자동
          소모됩니다.
        </p>
        {writable ? (
          <Button className="ml-auto" onClick={() => setCreating(true)}>
            <Plus />
            작업지시 추가
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="작업지시 목록" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="w-40 pl-5">번호</TableHead>
              <TableHead className="min-w-44">품목</TableHead>
              <TableHead className="w-28">시작일</TableHead>
              <TableHead className="w-28">납기</TableHead>
              <TableHead className="w-36 text-right">입고 / 지시</TableHead>
              <TableHead className="w-32 text-right">재공품</TableHead>
              <TableHead className="w-20 pr-5">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((w) => (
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
                  {w.partnerName ? (
                    <Badge variant="muted" className="ml-2">
                      외주 {w.partnerName}
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell className="tabular-nums">{w.startDate}</TableCell>
                <TableCell className="tabular-nums">{w.dueDate ?? '—'}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQty(w.receivedQty)} / {formatQty(w.qty)} {w.item.unit}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {w.wip ? `${formatWon(w.wip)}원` : '—'}
                </TableCell>
                <TableCell className="pr-5">
                  <Badge variant={WORK_ORDER_BADGE[w.status]}>{w.statusLabel}</Badge>
                </TableCell>
              </TableRow>
            ))}
            {list.data && list.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                  작업지시가 없습니다. 생산계획·MRP 에서 만들거나 직접 추가하세요.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {creating ? <WorkOrderDialog onClose={() => setCreating(false)} /> : null}
    </Card>
  );
}
