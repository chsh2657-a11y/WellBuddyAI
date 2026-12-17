'use client';

import { APPROVAL_BOX_LABELS, APPROVAL_BOXES, type ApprovalBox } from '@wellbuddy/shared';
import { useQuery } from '@tanstack/react-query';
import { PenLine } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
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
import { formatWon } from '@/lib/format';
import { cn } from '@/lib/utils';
import { INBOX_KEY, type InboxRow, kstDateTime, STATUS_BADGE } from '../_lib/approval';

/** 결재함(P5-07): 결재 대기·진행 중·완료·참조·반려·임시 저장 */
export function InboxView({ initialBox }: { initialBox?: string }) {
  const [box, setBox] = useState<ApprovalBox>(
    APPROVAL_BOXES.includes(initialBox as ApprovalBox) ? (initialBox as ApprovalBox) : 'pending',
  );
  const [q, setQ] = useState('');
  const counts = useQuery({
    queryKey: ['approval', 'counts'],
    queryFn: () => apiFetch<{ pending: number; ccUnread: number }>('/approval/inbox/counts'),
  });
  const list = useQuery({
    queryKey: [...INBOX_KEY, box, q],
    queryFn: () =>
      apiFetch<InboxRow[]>(`/approval/inbox?${new URLSearchParams({ box, ...(q ? { q } : {}) })}`),
  });
  const badge = (b: ApprovalBox) =>
    b === 'pending' ? counts.data?.pending : b === 'cc' ? counts.data?.ccUnread : 0;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="결재함 구분">
          {APPROVAL_BOXES.map((b) => (
            <Button
              key={b}
              size="sm"
              variant={box === b ? 'default' : 'outline'}
              aria-pressed={box === b}
              onClick={() => setBox(b)}
            >
              {APPROVAL_BOX_LABELS[b]}
              {badge(b) ? (
                <span
                  className={cn(
                    'rounded-full px-1.5 text-[11px] leading-4',
                    box === b ? 'bg-white/25' : 'bg-danger text-white',
                  )}
                >
                  {badge(b)}
                </span>
              ) : null}
            </Button>
          ))}
        </div>
        <Input
          aria-label="문서 검색"
          placeholder="제목·문서번호"
          className="w-48"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Button className="ml-auto" asChild>
          <Link href="/approval/new">
            <PenLine />
            기안하기
          </Link>
        </Button>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="결재함" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="w-36 pl-5">문서번호</TableHead>
              <TableHead className="min-w-48">제목</TableHead>
              <TableHead className="w-28">양식</TableHead>
              <TableHead className="w-24">기안자</TableHead>
              <TableHead className="w-32 text-right">금액</TableHead>
              <TableHead className="w-36">상신</TableHead>
              <TableHead className="min-w-32 pr-5">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((r) => (
              <TableRow key={r.id} className={cn(r.unread && 'font-semibold')}>
                <TableCell className="pl-5 tabular-nums">{r.docNo}</TableCell>
                <TableCell>
                  <Link
                    href={
                      r.status === 'draft' || r.status === 'withdrawn'
                        ? `/approval/new?docId=${r.id}`
                        : `/approval/docs/${r.id}`
                    }
                    className="text-primary hover:underline"
                  >
                    {r.title}
                  </Link>
                </TableCell>
                <TableCell>{r.form.name}</TableCell>
                <TableCell>{r.drafter.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.amount ? formatWon(r.amount) : ''}
                </TableCell>
                <TableCell className="tabular-nums">{kstDateTime(r.submittedAt)}</TableCell>
                <TableCell className="pr-5">
                  <Badge variant={STATUS_BADGE[r.status]}>{r.statusLabel}</Badge>
                  {r.waitingFor.length ? (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {r.waitingFor.join(', ')} 결재 중
                    </span>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
            {list.data && list.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                  {APPROVAL_BOX_LABELS[box]} 문서가 없습니다.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
