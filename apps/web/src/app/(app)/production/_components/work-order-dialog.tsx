'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Combobox } from '@/components/combobox';
import { Button } from '@/components/ui/button';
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
import { ApiError, apiFetch } from '@/lib/api';
import {
  BOMS_KEY,
  type BomListRow,
  MRP_KEY,
  PLANS_KEY,
  WORK_ORDERS_KEY,
  type WorkOrder,
} from '../_lib/production';

export interface WorkOrderPrefill {
  itemId?: string;
  qty?: number;
  dueDate?: string | null;
  planId?: string;
}

interface Warehouse {
  id: string;
  name: string;
  isActive: boolean;
}

/** 작업지시 작성: 생산계획·MRP 생산 제안에서 품목·수량·납기를 채워 연다 */
export function WorkOrderDialog({
  prefill = {},
  onClose,
}: {
  prefill?: WorkOrderPrefill;
  onClose: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [itemId, setItemId] = useState<string | null>(prefill.itemId ?? null);
  const [qty, setQty] = useState(prefill.qty ? String(prefill.qty) : '');
  const [startDate, setStartDate] = useState(todayInKorea());
  const [dueDate, setDueDate] = useState(prefill.dueDate ?? '');
  const [warehouseId, setWarehouseId] = useState('');
  const [materialWarehouseId, setMaterialWarehouseId] = useState('');
  const [partnerId, setPartnerId] = useState('');
  const [memo, setMemo] = useState('');
  const boms = useQuery({
    queryKey: BOMS_KEY,
    queryFn: () => apiFetch<BomListRow[]>('/production/boms'),
  });
  const warehouses = useQuery({
    queryKey: ['warehouses', 'active'],
    queryFn: () => apiFetch<Warehouse[]>('/warehouses'),
  });
  const partners = useQuery({
    queryKey: ['partners', 'active'],
    queryFn: () =>
      apiFetch<{ id: string; name: string; kind: string; isActive: boolean }[]>('/partners'),
  });
  const options = (boms.data ?? []).map((b) => ({
    id: b.item.id,
    code: b.item.code,
    name: b.item.name,
    hint: b.item.spec ?? undefined,
  }));
  const unit = boms.data?.find((b) => b.item.id === itemId)?.item.unit ?? '';
  const save = useMutation({
    mutationFn: () =>
      apiFetch<WorkOrder>('/production/work-orders', {
        method: 'POST',
        json: {
          itemId,
          qty: Number(qty.replace(/,/g, '')),
          startDate,
          dueDate,
          warehouseId,
          materialWarehouseId,
          planId: prefill.planId,
          partnerId,
          memo,
        },
      }),
    onSuccess: async (wo) => {
      await Promise.all(
        [WORK_ORDERS_KEY, MRP_KEY, PLANS_KEY].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
      toast.success(`작업지시 ${wo.woNo}을(를) 만들었습니다.`);
      router.push(`/production/work-orders/${wo.id}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const warehouseSelect = (id: string, value: string, onChange: (v: string) => void) => (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">기본 창고</option>
      {warehouses.data
        ?.filter((w) => w.isActive)
        .map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
    </Select>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>작업지시 추가</DialogTitle>
          <DialogDescription>
            BOM 1단계가 자재 소요량으로 들어갑니다(로스율 포함). 반제품은 따로 작업지시를 냅니다.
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
          <FormField id="wo-item" label="품목">
            <Combobox
              aria-label="품목"
              items={options}
              value={itemId}
              onChange={(id) => setItemId(id)}
              placeholder="BOM 있는 품목 검색"
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField id="wo-qty" label={`수량${unit ? `(${unit})` : ''}`}>
              <Input
                id="wo-qty"
                inputMode="decimal"
                className="text-right"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
              />
            </FormField>
            <FormField id="wo-start" label="시작일">
              <Input
                id="wo-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </FormField>
            <FormField id="wo-due" label="납기">
              <Input
                id="wo-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="wo-warehouse" label="완성품 창고">
              {warehouseSelect('wo-warehouse', warehouseId, setWarehouseId)}
            </FormField>
            <FormField id="wo-material-warehouse" label="자재 창고">
              {warehouseSelect(
                'wo-material-warehouse',
                materialWarehouseId,
                setMaterialWarehouseId,
              )}
            </FormField>
          </div>
          <FormField
            id="wo-partner"
            label="외주처"
            hint="외주 가공이면 고릅니다. 자재는 외주처로 보내고(사급) 가공품을 받을 때 외주가공비를 입력합니다."
          >
            <Select
              id="wo-partner"
              value={partnerId}
              onChange={(e) => setPartnerId(e.target.value)}
            >
              <option value="">사내 생산</option>
              {partners.data
                ?.filter((p) => p.isActive && p.kind !== 'customer')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          </FormField>
          <FormField id="wo-memo" label="메모">
            <Input id="wo-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? '저장 중…' : '만들기'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
