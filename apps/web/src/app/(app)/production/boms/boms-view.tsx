'use client';

import { ITEM_KIND_LABELS, isStockItem, type ItemKind } from '@wellbuddy/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Combobox } from '@/components/combobox';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { formatDateTime } from '@/lib/format';
import { matchesKorean } from '@/lib/hangul';
import { can, useSession } from '@/lib/session';
import { formatQty } from '../../sales/_lib/trade';
import { BOMS_KEY, type ProductionItem } from '../_lib/production';

interface BomRow {
  item: ProductionItem;
  baseQty: number;
  lineCount: number;
  isComponent: boolean;
  memo: string | null;
  updatedAt: string;
}

/** BOM 목록(P4-01): 품목별 부품 수, 반제품(다른 BOM 의 부품) 표시 */
export function BomsView() {
  const router = useRouter();
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [q, setQ] = useState('');
  const list = useQuery({
    queryKey: BOMS_KEY,
    queryFn: () => apiFetch<BomRow[]>('/production/boms'),
  });
  const items = useQuery({
    queryKey: ['items', 'active'],
    queryFn: () =>
      apiFetch<{ id: string; code: string; name: string; spec: string | null; kind: ItemKind }[]>(
        '/items',
      ),
    enabled: writable,
  });
  const withBom = new Set(list.data?.map((r) => r.item.id));
  const candidates = (items.data ?? [])
    .filter((i) => isStockItem(i.kind) && !withBom.has(i.id))
    .map((i) => ({
      id: i.id,
      code: i.code,
      name: i.name,
      hint: [ITEM_KIND_LABELS[i.kind], i.spec].filter(Boolean).join(' · '),
    }));
  const query = q.trim();
  const rows = (list.data ?? []).filter(
    (r) => !query || r.item.code.startsWith(query) || matchesKorean(r.item.name, query),
  );

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">BOM</CardTitle>
        <Input
          aria-label="BOM 검색"
          placeholder="품목명·코드"
          className="w-48"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {writable ? (
          <div className="ml-auto w-72">
            <Combobox
              aria-label="BOM 만들 품목"
              items={candidates}
              value={null}
              onChange={(id) => {
                if (id) router.push(`/production/boms/${id}`);
              }}
              placeholder="BOM 만들 품목 검색"
            />
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="BOM 목록">
          <TableHeader>
            <TableRow>
              <TableHead className="w-28 pl-5">품목코드</TableHead>
              <TableHead className="min-w-48">품목</TableHead>
              <TableHead className="w-20">구분</TableHead>
              <TableHead className="w-24 text-right">기준 수량</TableHead>
              <TableHead className="w-20 text-right">부품 수</TableHead>
              <TableHead className="w-40 pr-5">수정</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.item.id}>
                <TableCell className="pl-5 tabular-nums">{r.item.code}</TableCell>
                <TableCell>
                  <Link
                    href={`/production/boms/${r.item.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {r.item.name}
                  </Link>
                  {r.item.spec ? (
                    <span className="ml-2 text-xs text-muted-foreground">{r.item.spec}</span>
                  ) : null}
                  {r.isComponent ? (
                    <Badge variant="muted" className="ml-2">
                      반제품
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>{ITEM_KIND_LABELS[r.item.kind]}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQty(r.baseQty)} {r.item.unit}
                </TableCell>
                <TableCell className="text-right tabular-nums">{r.lineCount}</TableCell>
                <TableCell className="pr-5 text-muted-foreground">
                  {formatDateTime(r.updatedAt)}
                </TableCell>
              </TableRow>
            ))}
            {list.data && rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  {list.data.length === 0
                    ? 'BOM 이 없습니다. 오른쪽 위에서 품목을 골라 BOM 을 만드세요.'
                    : '찾는 BOM 이 없습니다.'}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
