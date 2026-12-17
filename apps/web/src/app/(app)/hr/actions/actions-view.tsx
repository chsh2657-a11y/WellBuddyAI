'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { type HrAction, HR_ACTIONS_KEY } from '../_lib/hr';
import { ActionsTable } from '../employees/[id]/employee-card';

/** 인사발령 대장(P5-02): 기간별 발령. 발령 등록·취소는 인사카드에서 한다 */
export function ActionsView() {
  const today = todayInKorea();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(`${today.slice(0, 4)}-12-31`);
  const list = useQuery({
    queryKey: [...HR_ACTIONS_KEY, from, to],
    queryFn: () => apiFetch<HrAction[]>(`/hr/actions?${new URLSearchParams({ from, to })}`),
    enabled: !!from && !!to,
  });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-end gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">인사발령 대장</CardTitle>
          <CardDescription>발령 등록·취소는 사원의 인사카드에서 합니다.</CardDescription>
        </div>
        <div className="ml-auto flex gap-3">
          <FormField id="actions-from" label="시작일" className="w-40">
            <Input
              id="actions-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </FormField>
          <FormField id="actions-to" label="끝일" className="w-40">
            <Input id="actions-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </FormField>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <ActionsTable label="인사발령 대장" actions={list.data ?? []} showEmployee />
      </CardContent>
    </Card>
  );
}
