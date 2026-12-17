'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { COSTING_BASIS_LABELS, COSTING_BASES, type CostingBasis } from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, FileText, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { formatWon } from '@/lib/format';
import { can, useSession } from '@/lib/session';
import { formatQty } from '../../sales/_lib/trade';
import { COSTING_KEY, type ProductionItem } from '../_lib/production';

interface Preview {
  month: string;
  pool: { accountId: string; code: string; name: string; amount: number; classLabel: string }[];
  poolTotal: number;
  receipts: {
    moveId: string;
    docId: string;
    docNo: string;
    date: string;
    item: ProductionItem;
    qty: number;
    material: number;
    outsourcing: number;
    allocated: number;
    total: number;
  }[];
  costing: {
    basisLabel: string;
    processingTotal: number;
    receiptCount: number;
    entry: { id: string; number: string; status: string } | null;
    calculatedAt: string;
    calculatedByName: string | null;
    stale: boolean;
  } | null;
}

interface ProductCost {
  item: ProductionItem;
  qty: number;
  material: number;
  outsourcing: number;
  allocated: number;
  total: number;
  unitCost: number;
}

const won = (v: number) => (v ? formatWon(v) : '—');

/** 제조원가 계산(P4-08): 월말 가공비 배부, 원가 대체 전표, 제품별 원가 */
export function CostingView() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [month, setMonth] = useState(todayInKorea().slice(0, 7));
  const [basis, setBasis] = useState<CostingBasis>('material');
  const valid = /^\d{4}-\d{2}$/.test(month);
  const preview = useQuery({
    queryKey: [...COSTING_KEY, month, 'preview'],
    queryFn: () => apiFetch<Preview>(`/production/costings/${month}/preview`),
    enabled: valid,
  });
  const products = useQuery({
    queryKey: [...COSTING_KEY, month, 'products'],
    queryFn: () => apiFetch<ProductCost[]>(`/production/costings/${month}/products`),
    enabled: valid,
  });
  const refresh = () =>
    Promise.all(
      [COSTING_KEY, ['inventory'], ['production', 'work-orders']].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  const run = useMutation({
    mutationFn: () =>
      apiFetch<Preview>('/production/costings', { method: 'POST', json: { month, basis } }),
    onSuccess: async () => {
      await refresh();
      toast.success(`${month} 원가 계산을 마쳤습니다.`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '계산하지 못했습니다.'),
  });
  const cancel = useMutation({
    mutationFn: () => apiFetch<Preview>(`/production/costings/${month}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await refresh();
      toast.success(`${month} 원가 계산을 취소했습니다.`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '취소하지 못했습니다.'),
  });
  const p = preview.data;
  const status = !p?.costing
    ? { label: '미계산', variant: 'muted' as const }
    : p.costing.stale
      ? { label: '다시 계산 필요', variant: 'warning' as const }
      : { label: '계산됨', variant: 'success' as const };

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader className="gap-3">
          <CardTitle className="text-base">원가 계산</CardTitle>
          <CardDescription>
            그달 제조원가 계정(500번대)의 노무비·경비를 생산입고에 배부합니다. 배부한 가공비는 제품
            원가가 되어 매출원가까지 다시 계산되고, (차) 재공품 / (대) 제조원가 계정의 원가 대체
            전표가 월말 날짜로 생깁니다.
          </CardDescription>
          <div className="flex flex-wrap items-end gap-3">
            <FormField id="costing-month" label="월" className="w-44">
              <Input
                id="costing-month"
                type="month"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
              />
            </FormField>
            <FormField id="costing-basis" label="배부 기준" className="w-40">
              <Select
                id="costing-basis"
                value={basis}
                onChange={(e) => setBasis(e.target.value as CostingBasis)}
              >
                {COSTING_BASES.map((b) => (
                  <option key={b} value={b}>
                    {COSTING_BASIS_LABELS[b]}
                  </option>
                ))}
              </Select>
            </FormField>
            <div className="grid gap-1 text-sm">
              <span className="text-muted-foreground">상태</span>
              <span className="flex items-center gap-2">
                <Badge variant={status.variant}>{status.label}</Badge>
                {p?.costing?.entry ? (
                  <Link
                    href={`/accounting/journals/${p.costing.entry.id}`}
                    className="text-primary hover:underline"
                  >
                    원가 대체 전표 {p.costing.entry.number}
                  </Link>
                ) : null}
              </span>
            </div>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button asChild variant="outline">
                <Link href={`/production/costing/statement?from=${month}&to=${month}`}>
                  <FileText />
                  제조원가명세서
                </Link>
              </Button>
              {writable ? (
                <>
                  {p?.costing ? (
                    <Button
                      variant="outline"
                      disabled={cancel.isPending}
                      onClick={() =>
                        confirm(`${month} 원가 계산을 취소할까요? 배부와 전표를 되돌립니다.`) &&
                        cancel.mutate()
                      }
                    >
                      <Undo2 />
                      계산 취소
                    </Button>
                  ) : null}
                  <Button disabled={!valid || run.isPending} onClick={() => run.mutate()}>
                    <Calculator />
                    {p?.costing ? '다시 계산' : '원가 계산 실행'}
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid gap-6 px-0 pb-4">
          <div className="overflow-x-auto">
            <Table aria-label="가공비" className="max-w-2xl whitespace-nowrap">
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">계정</TableHead>
                  <TableHead className="w-20">분류</TableHead>
                  <TableHead className="w-32 pr-5 text-right">금액</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {p?.pool.map((x) => (
                  <TableRow key={x.accountId}>
                    <TableCell className="pl-5">
                      {x.code} {x.name}
                    </TableCell>
                    <TableCell>{x.classLabel}</TableCell>
                    <TableCell className="pr-5 text-right tabular-nums">
                      {formatWon(x.amount)}
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell className="pl-5 font-medium" colSpan={2}>
                    가공비 합계
                  </TableCell>
                  <TableCell className="pr-5 text-right font-medium tabular-nums">
                    {formatWon(p?.poolTotal ?? 0)}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            {p && p.pool.length === 0 ? (
              <p className="px-5 pt-2 text-sm text-muted-foreground">
                이 달 제조원가 계정(500번대)에 금액이 없습니다. 급여(제조)·전력비 등을 전표로
                입력하세요.
              </p>
            ) : null}
          </div>
          <div className="overflow-x-auto">
            <Table aria-label="생산입고 원가" className="whitespace-nowrap">
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">일자</TableHead>
                  <TableHead>문서</TableHead>
                  <TableHead>품목</TableHead>
                  <TableHead className="text-right">수량</TableHead>
                  <TableHead className="text-right">재료비</TableHead>
                  <TableHead className="text-right">외주가공비</TableHead>
                  <TableHead className="text-right">배부 가공비</TableHead>
                  <TableHead className="pr-5 text-right">합계</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {p?.receipts.map((r) => (
                  <TableRow key={r.moveId}>
                    <TableCell className="pl-5 tabular-nums">{r.date}</TableCell>
                    <TableCell>
                      <Link
                        href={`/sales/docs/${r.docId}`}
                        className="text-primary hover:underline"
                      >
                        {r.docNo}
                      </Link>
                    </TableCell>
                    <TableCell>{r.item.name}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatQty(r.qty)} {r.item.unit}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{won(r.material)}</TableCell>
                    <TableCell className="text-right tabular-nums">{won(r.outsourcing)}</TableCell>
                    <TableCell className="text-right tabular-nums">{won(r.allocated)}</TableCell>
                    <TableCell className="pr-5 text-right tabular-nums">
                      {formatWon(r.total)}
                    </TableCell>
                  </TableRow>
                ))}
                {p && p.receipts.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-6 text-center text-muted-foreground">
                      이 달 생산입고가 없습니다.
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">제품별 원가</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto px-0 pb-2">
          <Table aria-label="제품별 원가" className="whitespace-nowrap">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">품목</TableHead>
                <TableHead className="text-right">생산량</TableHead>
                <TableHead className="text-right">재료비</TableHead>
                <TableHead className="text-right">외주가공비</TableHead>
                <TableHead className="text-right">배부 가공비</TableHead>
                <TableHead className="text-right">합계</TableHead>
                <TableHead className="pr-5 text-right">단위원가</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.data?.map((x) => (
                <TableRow key={x.item.id}>
                  <TableCell className="pl-5">{x.item.name}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatQty(x.qty)} {x.item.unit}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{won(x.material)}</TableCell>
                  <TableCell className="text-right tabular-nums">{won(x.outsourcing)}</TableCell>
                  <TableCell className="text-right tabular-nums">{won(x.allocated)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatWon(x.total)}</TableCell>
                  <TableCell className="pr-5 text-right font-medium tabular-nums">
                    {formatWon(x.unitCost)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
