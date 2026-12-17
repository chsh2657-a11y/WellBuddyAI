'use client';

import { ITEM_KIND_LABELS, isStockItem, type ItemKind } from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Combobox } from '@/components/combobox';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { formatQty } from '../../../sales/_lib/trade';
import { BOMS_KEY, type Process, PROCESSES_KEY, type ProductionItem } from '../../_lib/production';

interface Bom {
  item: ProductionItem;
  exists: boolean;
  baseQty: number;
  memo: string | null;
  updatedAt: string | null;
  lines: {
    id: string;
    component: ProductionItem;
    qty: number;
    lossRate: number;
    memo: string | null;
    hasBom: boolean;
  }[];
}

interface ExplodedRow {
  item: ProductionItem;
  level: number;
  qty: number;
  lineQty: number;
  lossRate: number;
  hasBom: boolean;
}

interface Explosion {
  qty: number;
  /** 깊이 우선 순서 */
  rows: ExplodedRow[];
  totals: { item: ProductionItem; qty: number; hasBom: boolean; level: number }[];
}

interface WhereUsed {
  rows: {
    item: ProductionItem;
    level: number;
    component: ProductionItem;
    qty: number;
    baseQty: number;
  }[];
}

interface ItemOption {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unit: string;
  kind: ItemKind;
}

interface Row {
  key: number;
  componentItemId: string | null;
  qty: string;
  lossRate: string;
  memo: string;
}

let nextKey = 0;
const blankRow = (): Row => ({
  key: ++nextKey,
  componentItemId: null,
  qty: '',
  lossRate: '',
  memo: '',
});

/** BOM 편집(P4-01): 부품·수량·로스율, 다단계 전개, 역전개 */
export function BomEditor({ itemId }: { itemId: string }) {
  const bom = useQuery({
    queryKey: [...BOMS_KEY, itemId],
    queryFn: () => apiFetch<Bom>(`/production/boms/${itemId}`),
  });
  if (bom.error) {
    return (
      <p className="text-sm text-danger">
        {bom.error instanceof ApiError ? bom.error.message : 'BOM 을 불러오지 못했습니다.'}
      </p>
    );
  }
  if (!bom.data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  const data = bom.data;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/production/boms" className="text-primary hover:underline">
          BOM 목록
        </Link>
        <span className="text-muted-foreground">/</span>
        <span className="font-medium">
          {data.item.code} {data.item.name}
        </span>
        <Badge variant="muted">{ITEM_KIND_LABELS[data.item.kind]}</Badge>
      </div>
      {/* 저장할 때마다 서버 값으로 입력을 새로 시작한다 */}
      <BomForm key={data.updatedAt ?? 'new'} bom={data} />
      {data.exists ? <ExplodePanel bom={data} /> : null}
      <RoutingPanel itemId={itemId} />
      <WhereUsedPanel itemId={itemId} />
    </div>
  );
}

function BomForm({ bom }: { bom: Bom }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [baseQty, setBaseQty] = useState(String(bom.baseQty));
  const [memo, setMemo] = useState(bom.memo ?? '');
  const [rows, setRows] = useState<Row[]>(() =>
    bom.lines.length
      ? bom.lines.map((l) => ({
          key: ++nextKey,
          componentItemId: l.component.id,
          qty: String(l.qty),
          lossRate: l.lossRate ? String(l.lossRate) : '',
          memo: l.memo ?? '',
        }))
      : [blankRow()],
  );
  const items = useQuery({
    queryKey: ['items', 'active'],
    queryFn: () => apiFetch<ItemOption[]>('/items'),
  });
  const byId = new Map<string, ItemOption | ProductionItem>(
    bom.lines.map((l) => [l.component.id, l.component]),
  );
  for (const i of items.data ?? []) byId.set(i.id, i);
  const options = (items.data ?? [])
    .filter((i) => isStockItem(i.kind) && i.id !== bom.item.id)
    .map((i) => ({
      id: i.id,
      code: i.code,
      name: i.name,
      hint: [ITEM_KIND_LABELS[i.kind], i.spec].filter(Boolean).join(' · '),
    }));
  const update = (key: number, patch: Partial<Row>) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const invalidate = () => queryClient.invalidateQueries({ queryKey: BOMS_KEY });

  const save = useMutation({
    mutationFn: () => {
      const filled = rows.filter((r) => r.componentItemId || r.qty.trim());
      return apiFetch<Bom>(`/production/boms/${bom.item.id}`, {
        method: 'PUT',
        json: {
          baseQty: Number(baseQty.replace(/,/g, '')),
          memo,
          lines: filled.map((r) => ({
            componentItemId: r.componentItemId,
            qty: Number(r.qty.replace(/,/g, '')),
            lossRate: r.lossRate.trim() === '' ? null : Number(r.lossRate),
            memo: r.memo,
          })),
        },
      });
    },
    onSuccess: async () => {
      await invalidate();
      toast.success('BOM 을 저장했습니다.');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const remove = useMutation({
    mutationFn: () => apiFetch(`/production/boms/${bom.item.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await invalidate();
      toast.success('BOM 을 삭제했습니다.');
      router.push('/production/boms');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '삭제하지 못했습니다.'),
  });

  return (
    <Card>
      <CardHeader className="gap-3">
        <CardTitle className="text-base">{bom.exists ? 'BOM' : '새 BOM'}</CardTitle>
        <p className="text-sm text-muted-foreground">
          기준 수량만큼 만들 때 드는 부품 수량을 넣습니다. 로스율은 불량·손실을 감안해 더 드는
          비율이고, 부품에도 BOM 이 있으면 반제품으로 보고 여러 단계로 전개합니다.
        </p>
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <FormField id="bom-base-qty" label={`기준 수량(${bom.item.unit})`}>
            <Input
              id="bom-base-qty"
              inputMode="decimal"
              className="text-right"
              value={baseQty}
              readOnly={!writable}
              onChange={(e) => setBaseQty(e.target.value)}
            />
          </FormField>
          <FormField id="bom-memo" label="메모">
            <Input
              id="bom-memo"
              value={memo}
              readOnly={!writable}
              onChange={(e) => setMemo(e.target.value)}
            />
          </FormField>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3 px-0 pb-4">
        <div className="overflow-x-auto">
          <Table aria-label="BOM 부품">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10 pl-5">#</TableHead>
                <TableHead className="min-w-64">부품</TableHead>
                <TableHead className="w-16">단위</TableHead>
                <TableHead className="w-32 text-right">수량</TableHead>
                <TableHead className="w-28 text-right">로스율(%)</TableHead>
                <TableHead className="min-w-40">메모</TableHead>
                <TableHead className="w-12 pr-5" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r, i) => {
                const n = i + 1;
                const item = r.componentItemId ? byId.get(r.componentItemId) : undefined;
                return (
                  <TableRow key={r.key}>
                    <TableCell className="pl-5 text-muted-foreground">{n}</TableCell>
                    <TableCell>
                      <Combobox
                        aria-label={`${n}행 부품`}
                        items={options}
                        value={r.componentItemId}
                        onChange={(id) => update(r.key, { componentItemId: id })}
                        disabled={!writable}
                        placeholder="품목명·코드"
                      />
                    </TableCell>
                    <TableCell>{item?.unit ?? ''}</TableCell>
                    <TableCell>
                      <Input
                        aria-label={`${n}행 수량`}
                        inputMode="decimal"
                        className="text-right"
                        value={r.qty}
                        readOnly={!writable}
                        onChange={(e) => update(r.key, { qty: e.target.value })}
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        aria-label={`${n}행 로스율`}
                        inputMode="decimal"
                        className="text-right"
                        placeholder="0"
                        value={r.lossRate}
                        readOnly={!writable}
                        onChange={(e) => update(r.key, { lossRate: e.target.value })}
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        aria-label={`${n}행 메모`}
                        value={r.memo}
                        readOnly={!writable}
                        onChange={(e) => update(r.key, { memo: e.target.value })}
                      />
                    </TableCell>
                    <TableCell className="pr-5">
                      {writable ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`${n}행 삭제`}
                          onClick={() =>
                            setRows((list) =>
                              list.length > 1 ? list.filter((x) => x.key !== r.key) : [blankRow()],
                            )
                          }
                        >
                          <Trash2 />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {writable ? (
          <div className="flex flex-wrap gap-2 px-5">
            <Button variant="outline" onClick={() => setRows((list) => [...list, blankRow()])}>
              <Plus />줄 추가
            </Button>
            <div className="ml-auto flex gap-2">
              {bom.exists ? (
                <Button
                  variant="outline"
                  disabled={remove.isPending}
                  onClick={() => confirm('이 BOM 을 삭제할까요?') && remove.mutate()}
                >
                  BOM 삭제
                </Button>
              ) : null}
              <Button disabled={save.isPending} onClick={() => save.mutate()}>
                저장
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** 다단계 전개: 생산 수량을 넣으면 단계별 소요량과 자재 합계 */
function ExplodePanel({ bom }: { bom: Bom }) {
  const [qty, setQty] = useState(String(bom.baseQty));
  const value = Number(qty.replace(/,/g, ''));
  const valid = Number.isFinite(value) && value > 0;
  const explosion = useQuery({
    queryKey: [...BOMS_KEY, bom.item.id, 'explode', value, bom.updatedAt],
    queryFn: () =>
      apiFetch<Explosion>(
        `/production/boms/${bom.item.id}/explode?qty=${encodeURIComponent(value)}`,
      ),
    enabled: valid,
  });
  const nodes = explosion.data?.rows ?? [];

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-end gap-3">
        <CardTitle className="text-base">전개</CardTitle>
        <FormField id="explode-qty" label={`생산 수량(${bom.item.unit})`} className="w-40">
          <Input
            id="explode-qty"
            inputMode="decimal"
            className="text-right"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
        </FormField>
        <p className="text-sm text-muted-foreground">
          소요량 = 상위 수량 × 부품 수량 ÷ 기준 수량 × (1 + 로스율), 0.001 단위로 올립니다.
        </p>
      </CardHeader>
      <CardContent className="grid gap-6 px-0 pb-4 lg:grid-cols-[3fr_2fr]">
        <div className="overflow-x-auto">
          <Table aria-label="BOM 전개">
            <TableHeader>
              <TableRow>
                <TableHead className="w-16 pl-5">단계</TableHead>
                <TableHead className="min-w-56">품목</TableHead>
                <TableHead className="w-28 text-right">BOM 수량</TableHead>
                <TableHead className="w-20 text-right">로스율</TableHead>
                <TableHead className="w-32 pr-5 text-right">소요량</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {nodes.map((n, i) => (
                <TableRow key={`${i}-${n.item.id}`}>
                  <TableCell className="pl-5 tabular-nums">{n.level}</TableCell>
                  <TableCell>
                    <span style={{ paddingLeft: `${(n.level - 1) * 1.25}rem` }}>
                      {n.hasBom ? (
                        <Link
                          href={`/production/boms/${n.item.id}`}
                          className={cn('font-medium text-primary hover:underline')}
                        >
                          {n.item.name}
                        </Link>
                      ) : (
                        n.item.name
                      )}
                    </span>
                    <span className="ml-2 text-xs text-muted-foreground">{n.item.code}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(n.lineQty)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {n.lossRate ? `${n.lossRate}%` : ''}
                  </TableCell>
                  <TableCell className="pr-5 text-right tabular-nums">
                    {formatQty(n.qty)} {n.item.unit}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <div className="overflow-x-auto">
          <Table aria-label="자재 합계">
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-40 pl-5">품목</TableHead>
                <TableHead className="w-20">구분</TableHead>
                <TableHead className="w-32 pr-5 text-right">합계</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {explosion.data?.totals.map((t) => (
                <TableRow key={t.item.id}>
                  <TableCell className="pl-5">{t.item.name}</TableCell>
                  <TableCell>
                    {t.hasBom ? <Badge variant="muted">반제품</Badge> : <Badge>자재</Badge>}
                  </TableCell>
                  <TableCell className="pr-5 text-right tabular-nums">
                    {formatQty(t.qty)} {t.item.unit}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

/** 역전개: 이 품목을 부품으로 쓰는 상위 품목 */
function WhereUsedPanel({ itemId }: { itemId: string }) {
  const used = useQuery({
    queryKey: [...BOMS_KEY, itemId, 'where-used'],
    queryFn: () => apiFetch<WhereUsed>(`/production/boms/${itemId}/where-used`),
  });
  if (!used.data || used.data.rows.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">이 품목을 쓰는 상위 품목</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="상위 품목">
          <TableHeader>
            <TableRow>
              <TableHead className="w-16 pl-5">단계</TableHead>
              <TableHead className="min-w-48">상위 품목</TableHead>
              <TableHead className="min-w-48 pr-5">BOM 에 적힌 부품</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {used.data.rows.map((r) => (
              <TableRow key={r.item.id}>
                <TableCell className="pl-5 tabular-nums">{r.level}</TableCell>
                <TableCell>
                  <Link
                    href={`/production/boms/${r.item.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {r.item.name}
                  </Link>
                </TableCell>
                <TableCell className="pr-5">
                  {r.component.name} {formatQty(r.qty)}
                  {r.component.unit} / {formatQty(r.baseQty)}
                  {r.item.unit}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

interface Routing {
  steps: { seq: number; process: Process; memo: string | null }[];
}

/** 공정 순서(라우팅, P4-07): 작업지시를 만들 때 작업지시 공정으로 복사된다 */
function RoutingPanel({ itemId }: { itemId: string }) {
  const routing = useQuery({
    queryKey: [...PROCESSES_KEY, 'routing', itemId],
    queryFn: () => apiFetch<Routing>(`/production/routings/${itemId}`),
  });
  const processes = useQuery({
    queryKey: PROCESSES_KEY,
    queryFn: () => apiFetch<Process[]>('/production/processes'),
  });
  if (!routing.data || !processes.data) return null;
  return (
    <RoutingForm
      key={routing.data.steps.map((s) => `${s.process.id}:${s.memo ?? ''}`).join('|')}
      itemId={itemId}
      routing={routing.data}
      processes={processes.data}
    />
  );
}

function RoutingForm({
  itemId,
  routing,
  processes,
}: {
  itemId: string;
  routing: Routing;
  processes: Process[];
}) {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const writable = can(session, 'production', 'write');
  const [rows, setRows] = useState(() =>
    routing.steps.map((s) => ({ key: ++nextKey, processId: s.process.id, memo: s.memo ?? '' })),
  );
  const move = (i: number, d: -1 | 1) =>
    setRows((list) => {
      const next = [...list];
      const [row] = next.splice(i, 1);
      next.splice(i + d, 0, row!);
      return next;
    });
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/production/routings/${itemId}`, {
        method: 'PUT',
        json: {
          steps: rows
            .filter((r) => r.processId)
            .map((r) => ({ processId: r.processId, memo: r.memo })),
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [...PROCESSES_KEY, 'routing', itemId] });
      toast.success('공정 순서를 저장했습니다.');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const active = processes.filter((p) => p.isActive || rows.some((r) => r.processId === p.id));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">공정 순서</CardTitle>
        <p className="text-sm text-muted-foreground">
          {processes.length === 0
            ? '먼저 생산 > 공정에서 공정을 추가하세요.'
            : '작업지시를 만들 때 이 순서대로 공정이 들어가고, 공정마다 양품·불량을 기록합니다.'}
        </p>
      </CardHeader>
      <CardContent className="grid gap-3 px-0 pb-4">
        <Table aria-label="공정 순서">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 pl-5">#</TableHead>
              <TableHead className="min-w-48">공정</TableHead>
              <TableHead className="min-w-48">메모</TableHead>
              <TableHead className="w-36 pr-5" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r, i) => (
              <TableRow key={r.key}>
                <TableCell className="pl-5 text-muted-foreground">{i + 1}</TableCell>
                <TableCell>
                  <Select
                    aria-label={`${i + 1}번째 공정`}
                    value={r.processId}
                    disabled={!writable}
                    onChange={(e) =>
                      setRows((list) =>
                        list.map((x) =>
                          x.key === r.key ? { ...x, processId: e.target.value } : x,
                        ),
                      )
                    }
                  >
                    <option value="">공정 선택</option>
                    {active.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} {p.name}
                        {p.kind === 'outsourced' ? ' (외주)' : ''}
                      </option>
                    ))}
                  </Select>
                </TableCell>
                <TableCell>
                  <Input
                    aria-label={`${i + 1}번째 공정 메모`}
                    value={r.memo}
                    readOnly={!writable}
                    onChange={(e) =>
                      setRows((list) =>
                        list.map((x) => (x.key === r.key ? { ...x, memo: e.target.value } : x)),
                      )
                    }
                  />
                </TableCell>
                <TableCell className="pr-5">
                  {writable ? (
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${i + 1}번째 공정 위로`}
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${i + 1}번째 공정 아래로`}
                        disabled={i === rows.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${i + 1}번째 공정 삭제`}
                        onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {writable && processes.length > 0 ? (
          <div className="flex gap-2 px-5">
            <Button
              variant="outline"
              onClick={() =>
                setRows((list) => [...list, { key: ++nextKey, processId: '', memo: '' }])
              }
            >
              <Plus />
              공정 추가
            </Button>
            <Button className="ml-auto" disabled={save.isPending} onClick={() => save.mutate()}>
              공정 순서 저장
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
