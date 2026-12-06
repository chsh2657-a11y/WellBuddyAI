'use client';

import { formatWon, todayInKorea } from '@wellbuddy/accounting-core';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';

export interface NextAction {
  date: string;
  text: string;
  activityId: string;
}

interface CustomerRow {
  partnerId: string;
  code: string;
  name: string;
  bizRegNo: string | null;
  receivable: number;
  overdue: number;
  yearSales: number;
  lastSaleDate: string | null;
  openOrders: number;
  lastActivityDate: string | null;
  nextAction: NextAction | null;
}

interface CustomerList {
  date: string;
  rows: CustomerRow[];
  totals: { receivable: number; overdue: number; yearSales: number };
}

export const CUSTOMERS_KEY = ['sales', 'customers'];

/** 다음 할 일 날짜가 지났거나 오늘이면 강조 */
export function NextActionText({ next, today }: { next: NextAction | null; today: string }) {
  if (!next) return <span className="text-muted-foreground">—</span>;
  const due = next.date <= today;
  return (
    <span className={cn(due && 'font-medium text-warning')}>
      {next.date} {next.text}
    </span>
  );
}

/** 영업 거래처(P3-15): 매출처별 미수금·올해 매출·진행 중 견적/주문·다음 할 일 */
export function CustomersView() {
  const today = todayInKorea();
  const [date, setDate] = useState(today);
  const [q, setQ] = useState('');
  const list = useQuery({
    queryKey: [...CUSTOMERS_KEY, date],
    queryFn: () => apiFetch<CustomerList>(`/sales/customers?date=${date}`),
  });
  const rows = (list.data?.rows ?? []).filter(
    (r) => !q.trim() || r.name.includes(q.trim()) || r.code.includes(q.trim()),
  );

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>미수금 합계</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatWon(list.data?.totals.receivable ?? 0)}원
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>30일 넘은 미수금</CardDescription>
            <CardTitle className="text-2xl tabular-nums text-warning">
              {formatWon(list.data?.totals.overdue ?? 0)}원
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>올해 매출(공급가액, 반품 차감)</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatWon(list.data?.totals.yearSales ?? 0)}원
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-3">
          <CardTitle className="text-base">매출처</CardTitle>
          <Input
            type="date"
            aria-label="기준일"
            className="w-40"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Input
            aria-label="거래처 검색"
            placeholder="거래처명·코드"
            className="w-48"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <p className="ml-auto text-sm text-muted-foreground">
            미수금은 외상매출금·받을어음·미수금의 거래처별 장부 잔액입니다.
          </p>
        </CardHeader>
        <CardContent className="overflow-x-auto px-0 pb-2">
          <Table aria-label="매출처">
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-40 pl-5">거래처</TableHead>
                <TableHead className="w-36 text-right">미수금</TableHead>
                <TableHead className="w-36 text-right">올해 매출</TableHead>
                <TableHead className="w-24 text-right">진행 중</TableHead>
                <TableHead className="w-28">마지막 판매</TableHead>
                <TableHead className="min-w-48 pr-5">다음 할 일</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.partnerId}>
                  <TableCell className="pl-5">
                    <Link
                      href={`/sales/customers/${r.partnerId}`}
                      className="font-medium underline-offset-2 hover:underline"
                    >
                      {r.name}
                    </Link>
                    <span className="ml-1 text-xs text-muted-foreground">{r.code}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatWon(r.receivable)}
                    {r.overdue > 0 ? (
                      <Badge variant="warning" className="ml-1">
                        30일↑ {formatWon(r.overdue)}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatWon(r.yearSales)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.openOrders ? `${r.openOrders}건` : '—'}
                  </TableCell>
                  <TableCell className="tabular-nums">{r.lastSaleDate ?? '—'}</TableCell>
                  <TableCell className="pr-5">
                    <NextActionText next={r.nextAction} today={today} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {list.data && rows.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">매출처가 없습니다.</p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
