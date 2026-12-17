'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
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
import { useSession } from '@/lib/session';
import { type Delegation, type Person, personLabel } from '../_lib/approval';

const KEY = ['approval', 'delegations'];

/** 부재 설정(대결, P5-06): 부재 기간 동안 대결자가 내 결재를 대신 처리한다 */
export function DelegationsView() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: KEY,
    queryFn: () => apiFetch<Delegation[]>('/approval/delegations'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/approval/delegations/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['approval'] });
      toast.success('부재 위임을 취소했습니다.');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '취소하지 못했습니다.'),
  });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">부재 설정(대결)</CardTitle>
          <CardDescription>
            휴가·출장으로 자리를 비울 때 대결자를 정하면, 그 기간 동안 내 결재를 대결자가 대신
            처리합니다. 결재란에는 "대결"로 남습니다.
          </CardDescription>
        </div>
        <Button className="ml-auto" onClick={() => setAdding(true)}>
          <Plus />
          부재 등록
        </Button>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="부재 위임" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-32 pl-5">부재자</TableHead>
              <TableHead className="min-w-32">대결자</TableHead>
              <TableHead className="w-56">기간</TableHead>
              <TableHead className="min-w-32">메모</TableHead>
              <TableHead className="w-24">상태</TableHead>
              <TableHead className="w-20 pr-5" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="pl-5">{personLabel(d.user)}</TableCell>
                <TableCell>{personLabel(d.delegate)}</TableCell>
                <TableCell className="tabular-nums">
                  {d.startDate} ~ {d.endDate}
                </TableCell>
                <TableCell>{d.memo ?? ''}</TableCell>
                <TableCell>
                  {d.active ? (
                    <Badge variant="warning">부재 중</Badge>
                  ) : (
                    <Badge variant="muted">예정·지남</Badge>
                  )}
                </TableCell>
                <TableCell className="pr-5">
                  {d.mine ? (
                    <Button variant="ghost" size="sm" onClick={() => remove.mutate(d.id)}>
                      취소
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">내가 대결</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {list.data && list.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  등록한 부재가 없습니다.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {adding ? (
        <DelegationDialog myId={session?.user.id ?? ''} onClose={() => setAdding(false)} />
      ) : null}
    </Card>
  );
}

function DelegationDialog({ myId, onClose }: { myId: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const today = todayInKorea();
  const [delegateUserId, setDelegate] = useState('');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [memo, setMemo] = useState('');
  const approvers = useQuery({
    queryKey: ['approval', 'approvers'],
    queryFn: () => apiFetch<Person[]>('/approval/approvers'),
  });
  const save = useMutation({
    mutationFn: () =>
      apiFetch('/approval/delegations', {
        method: 'POST',
        json: { delegateUserId, startDate, endDate, memo },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['approval'] });
      toast.success('부재를 등록했습니다.');
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>부재 등록</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="del-user" label="대결자" className="sm:col-span-2">
            <Select
              id="del-user"
              value={delegateUserId}
              onChange={(e) => setDelegate(e.target.value)}
            >
              <option value="">선택</option>
              {approvers.data
                ?.filter((p) => p.id !== myId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {personLabel(p)}
                    {p.department ? ` (${p.department})` : ''}
                  </option>
                ))}
            </Select>
          </FormField>
          <FormField id="del-start" label="시작일">
            <Input
              id="del-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </FormField>
          <FormField id="del-end" label="종료일">
            <Input
              id="del-end"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </FormField>
          <FormField id="del-memo" label="메모" className="sm:col-span-2">
            <Input id="del-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
          </FormField>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            등록
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
