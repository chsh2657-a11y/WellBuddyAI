'use client';

import { useQuery } from '@tanstack/react-query';
import { Factory, ShoppingCart } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { can, useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { formatQty } from '../../sales/_lib/trade';
import { WorkOrderDialog, type WorkOrderPrefill } from '../_components/work-order-dialog';
import { MRP_KEY, type ProductionItem } from '../_lib/production';

interface MrpRow {
  item: ProductionItem;
  kind: 'make' | 'buy';
  level: number;
  gross: number;
  onHand: number;
  incoming: number;
  allocated: number;
  safety: number;
  net: number;
  needBy: string;
  supplier: { id: string; name: string } | null;
}

interface MrpResult {
  plans: number;
  rows: MrpRow[];
}

const qtyOrDash = (v: number) => (v ? formatQty(v) : '—');

/** 자재소요계획(MRP, P4-03): 생산계획을 BOM 으로 전개한 순소요와 생산·구매 제안 */
export function MrpView() {
  const { data: session } = useSession();
  const canOrder = can(session, 'sales', 'write');
  const canMake = can(session, 'production', 'write');
  const [making, setMaking] = useState<WorkOrderPrefill | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const mrp = useQuery({
    queryKey: [...MRP_KEY, from, to],
    queryFn: () => apiFetch<MrpResult>(`/production/mrp?${params}`),
  });
  const rows = mrp.data?.rows ?? [];
  const make = rows.filter((r) => r.kind === 'make' && r.net > 0);
  const buy = rows.filter((r) => r.kind === 'buy' && r.net > 0);
  // 구매 제안을 매입처별로 묶는다(발주서 한 장씩)
  const groups = new Map<string, { supplier: MrpRow['supplier']; rows: MrpRow[] }>();
  for (const r of buy) {
    const key = r.supplier?.id ?? '';
    const g = groups.get(key) ?? { supplier: r.supplier, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-3">
          <CardTitle className="text-base">자재소요(MRP)</CardTitle>
          <Input
            type="date"
            aria-label="납기 시작"
            className="w-40"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <span className="text-muted-foreground">~</span>
          <Input
            type="date"
            aria-label="납기 끝"
            className="w-40"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <p className="text-sm text-muted-foreground">
            진행 중인 생산계획 {mrp.data?.plans ?? 0}건 · 생산 제안 {make.length}건 · 구매 제안{' '}
            {buy.length}건
          </p>
        </CardHeader>
        <CardContent className="overflow-x-auto px-0 pb-2">
          <Table aria-label="자재소요" className="whitespace-nowrap">
            <TableHeader>
              <TableRow>
                <TableHead className="w-16 pl-5">단계</TableHead>
                <TableHead className="min-w-44">품목</TableHead>
                <TableHead className="w-16">구분</TableHead>
                <TableHead className="w-28">필요일</TableHead>
                <TableHead className="w-24 text-right">총소요</TableHead>
                <TableHead className="w-24 text-right">현재고</TableHead>
                <TableHead className="w-24 text-right">입고 예정</TableHead>
                <TableHead className="w-20 text-right">할당</TableHead>
                <TableHead className="w-20 text-right">적정재고</TableHead>
                <TableHead className="w-28 text-right">제안 수량</TableHead>
                <TableHead className="min-w-28">매입처</TableHead>
                <TableHead className="w-28 pr-5" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.item.id}>
                  <TableCell className="pl-5 tabular-nums">{r.level}</TableCell>
                  <TableCell>
                    <span style={{ paddingLeft: `${r.level * 1}rem` }} className="font-medium">
                      {r.item.name}
                    </span>
                    <span className="ml-2 text-xs text-muted-foreground">{r.item.code}</span>
                  </TableCell>
                  <TableCell>
                    {r.kind === 'make' ? <Badge>생산</Badge> : <Badge variant="muted">구매</Badge>}
                  </TableCell>
                  <TableCell className="tabular-nums">{r.needBy}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(r.gross)}</TableCell>
                  <TableCell className="text-right tabular-nums">{qtyOrDash(r.onHand)}</TableCell>
                  <TableCell className="text-right tabular-nums">{qtyOrDash(r.incoming)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {qtyOrDash(r.allocated)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{qtyOrDash(r.safety)}</TableCell>
                  <TableCell
                    className={cn(
                      'text-right tabular-nums',
                      r.net > 0 ? 'font-semibold text-primary' : 'text-muted-foreground',
                    )}
                  >
                    {r.net > 0 ? `${formatQty(r.net)} ${r.item.unit}` : '충분'}
                  </TableCell>
                  <TableCell>{r.supplier?.name ?? ''}</TableCell>
                  <TableCell className="pr-5 text-right">
                    {canMake && r.kind === 'make' && r.net > 0 ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setMaking({ itemId: r.item.id, qty: r.net, dueDate: r.needBy })
                        }
                      >
                        <Factory />
                        작업지시
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
              {mrp.data && rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={12} className="py-8 text-center text-muted-foreground">
                    진행 중인 생산계획이 없습니다. 생산계획을 먼저 세우세요.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {groups.size ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">구매 제안</CardTitle>
            <CardDescription>
              매입처(최근 발주·입고한 곳)별로 발주서를 만들 수 있습니다. 수량은 발주서에서 고칠 수
              있습니다.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {[...groups.values()].map((g) => {
              const items = g.rows.map((r) => `${r.item.id}:${r.net}`).join(',');
              const href = `/sales/docs/new?kind=purchase_order&items=${items}${
                g.supplier ? `&partner=${g.supplier.id}` : ''
              }`;
              const name = g.supplier?.name ?? '매입처 미정';
              return (
                <section
                  key={g.supplier?.id ?? 'none'}
                  aria-label={`${name} 구매 제안`}
                  className="flex flex-wrap items-center gap-3 rounded-md border p-3"
                >
                  <span className="font-medium">{name}</span>
                  <span className="text-sm text-muted-foreground">
                    {g.rows
                      .map((r) => `${r.item.name} ${formatQty(r.net)}${r.item.unit}`)
                      .join(', ')}
                  </span>
                  {canOrder ? (
                    <Button asChild size="sm" variant="outline" className="ml-auto">
                      <Link href={href}>
                        <ShoppingCart />
                        발주서 만들기
                      </Link>
                    </Button>
                  ) : null}
                </section>
              );
            })}
          </CardContent>
        </Card>
      ) : null}
      {making ? <WorkOrderDialog prefill={making} onClose={() => setMaking(null)} /> : null}
    </div>
  );
}
