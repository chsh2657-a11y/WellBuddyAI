'use client';

import type { WorkOrderStatus } from '@wellbuddy/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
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
import { formatQty } from '../../sales/_lib/trade';
import { type ProductionItem, WORK_ORDERS_KEY } from '../_lib/production';
import { WORK_ORDER_BADGE } from '../work-orders/work-orders-view';

interface OutsourcingRow {
  partner: { id: string; name: string };
  workOrder: {
    id: string;
    woNo: string;
    qty: number;
    status: WorkOrderStatus;
    statusLabel: string;
    item: ProductionItem;
    receivedQty: number;
    wip: number;
  };
  fees: number;
  materials: { item: ProductionItem; issuedQty: number; atPartnerQty: number }[];
}

type StatusFilter = WorkOrderStatus | 'all';

/** 외주 현황(P4-06): 외주처별 지시, 입고 누계, 외주가공비, 외주처에 남은 사급 자재 */
export function OutsourcingView() {
  const [status, setStatus] = useState<StatusFilter>('open');
  const list = useQuery({
    queryKey: [...WORK_ORDERS_KEY, 'outsourcing', status],
    queryFn: () =>
      apiFetch<OutsourcingRow[]>(
        `/production/work-orders/outsourcing${status === 'all' ? '' : `?status=${status}`}`,
      ),
  });
  const rows = list.data ?? [];
  const totals = {
    fees: rows.reduce((s, r) => s + r.fees, 0),
    wip: rows.reduce((s, r) => s + r.workOrder.wip, 0),
  };

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">외주 현황</CardTitle>
        <Select
          aria-label="상태"
          className="w-32"
          value={status}
          onChange={(e) => setStatus(e.target.value as StatusFilter)}
        >
          <option value="open">진행 중</option>
          <option value="completed">완료</option>
          <option value="all">전체</option>
        </Select>
        <p className="text-sm text-muted-foreground">
          외주가공비 {formatWon(totals.fees)}원 · 외주처에 있는 사급 자재 {formatWon(totals.wip)}원
        </p>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="외주 현황" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-28 pl-5">외주처</TableHead>
              <TableHead className="w-40">작업지시</TableHead>
              <TableHead className="min-w-32">품목</TableHead>
              <TableHead className="w-32 text-right">입고 / 지시</TableHead>
              <TableHead className="w-28 text-right">외주가공비</TableHead>
              <TableHead className="min-w-48">외주처에 남은 사급 자재</TableHead>
              <TableHead className="w-28 text-right">금액</TableHead>
              <TableHead className="w-20 pr-5">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.workOrder.id}>
                <TableCell className="pl-5 font-medium">{r.partner.name}</TableCell>
                <TableCell>
                  <Link
                    href={`/production/work-orders/${r.workOrder.id}`}
                    className="text-primary hover:underline"
                  >
                    {r.workOrder.woNo}
                  </Link>
                </TableCell>
                <TableCell>{r.workOrder.item.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQty(r.workOrder.receivedQty)} / {formatQty(r.workOrder.qty)}{' '}
                  {r.workOrder.item.unit}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatWon(r.fees)}</TableCell>
                <TableCell>
                  {r.materials
                    .filter((m) => m.atPartnerQty > 0)
                    .map((m) => `${m.item.name} ${formatQty(m.atPartnerQty)}${m.item.unit}`)
                    .join(', ') || '—'}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatWon(r.workOrder.wip)}
                </TableCell>
                <TableCell className="pr-5">
                  <Badge variant={WORK_ORDER_BADGE[r.workOrder.status]}>
                    {r.workOrder.statusLabel}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
            {list.data && rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                  외주 작업지시가 없습니다. 작업지시를 만들 때 외주처를 고르면 외주 가공이 됩니다.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
