'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CALENDAR_SCOPE_LABELS, CALENDAR_SCOPES, type CalendarScope } from '@wellbuddy/shared';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Switch } from '@/components/ui/switch';
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { CALENDAR_KEY, type CalendarItem, TEXTAREA_CLASS } from '../_lib/groupware';
import { flattenDepartments, ORG_KEY, type OrgChart } from '../_lib/hr';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** YYYY-MM-DD 에 날짜 더하기(UTC 기준 계산이라 시간대 영향 없음) */
function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

const TONE: Record<string, string> = {
  company: 'bg-primary/15 text-primary',
  department: 'bg-success/15 text-success',
  personal: 'bg-muted text-foreground',
  leave: 'bg-warning/20 text-warning',
  sales: 'bg-danger/10 text-danger',
};
const tone = (i: CalendarItem) => TONE[i.source === 'event' ? i.scope : i.source];
const sourceLabel = (i: CalendarItem) =>
  i.source === 'leave' ? '휴가' : i.source === 'sales' ? '영업' : CALENDAR_SCOPE_LABELS[i.scope];

/** 일정(P5-12): 월 달력에 회사·부서·내 일정, 승인된 휴가, (선택) 영업 일정을 겹쳐 본다 */
export function CalendarView() {
  const today = todayInKorea();
  const { data: session } = useSession();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [showSales, setShowSales] = useState(false);
  const [editing, setEditing] = useState<{ item: CalendarItem | null; date: string } | null>(null);
  const [viewing, setViewing] = useState<CalendarItem | null>(null);

  const first = `${month}-01`;
  const gridStart = addDays(first, -weekday(first));
  const lastOfMonth = addDays(`${addDays(first, 32).slice(0, 7)}-01`, -1);
  const gridEnd = addDays(lastOfMonth, 6 - weekday(lastOfMonth));
  const days: string[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d);
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));

  const items = useQuery({
    queryKey: [...CALENDAR_KEY, gridStart, gridEnd, showSales],
    queryFn: () =>
      apiFetch<CalendarItem[]>(
        `/groupware/calendar?${new URLSearchParams({ from: gridStart, to: gridEnd, sales: String(showSales) })}`,
      ),
  });
  const onDay = (d: string) => (items.data ?? []).filter((i) => i.startDate <= d && i.endDate >= d);
  const shift = (n: number) => {
    const [y, m] = month.split('-').map(Number) as [number, number];
    const t = new Date(Date.UTC(y, m - 1 + n, 1));
    setMonth(t.toISOString().slice(0, 7));
  };
  const [y, m] = month.split('-');

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" aria-label="이전 달" onClick={() => shift(-1)}>
          <ChevronLeft />
        </Button>
        <CardTitle className="min-w-28 text-center text-base" aria-live="polite">
          {y}년 {Number(m)}월
        </CardTitle>
        <Button variant="outline" size="icon" aria-label="다음 달" onClick={() => shift(1)}>
          <ChevronRight />
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setMonth(today.slice(0, 7))}>
          오늘
        </Button>
        <div className="ml-auto flex items-center gap-3">
          {can(session, 'sales', 'read') ? (
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={showSales}
                onCheckedChange={setShowSales}
                aria-label="영업 일정 함께 보기"
              />
              영업 일정
            </label>
          ) : null}
          <Button onClick={() => setEditing({ item: null, date: today })}>
            <Plus />
            일정 추가
          </Button>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <div
          role="grid"
          aria-label="월 달력"
          className="grid min-w-[640px] grid-cols-7 border-l border-t"
        >
          <div role="row" className="contents">
            {WEEKDAYS.map((w, i) => (
              <div
                key={w}
                role="columnheader"
                className={cn(
                  'border-b border-r bg-muted/40 px-2 py-1 text-center text-xs font-medium',
                  i === 0 && 'text-danger',
                )}
              >
                {w}
              </div>
            ))}
          </div>
          {weeks.map((week) => (
            <div key={week[0]} role="row" className="contents">
              {week.map((d) => {
                const list = onDay(d);
                const inMonth = d.startsWith(month);
                return (
                  <div
                    key={d}
                    role="gridcell"
                    aria-label={d}
                    className={cn(
                      'group min-h-24 border-b border-r p-1',
                      !inMonth && 'bg-muted/20 text-muted-foreground',
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={cn(
                          'flex size-6 items-center justify-center rounded-full text-xs tabular-nums',
                          d === today && 'bg-primary text-primary-foreground',
                          weekday(d) === 0 && d !== today && 'text-danger',
                        )}
                      >
                        {Number(d.slice(8))}
                      </span>
                      <button
                        type="button"
                        aria-label={`${d} 일정 추가`}
                        className="invisible rounded p-0.5 text-muted-foreground hover:bg-muted group-hover:visible focus:visible"
                        onClick={() => setEditing({ item: null, date: d })}
                      >
                        <Plus className="size-3.5" />
                      </button>
                    </div>
                    <ul className="mt-1 grid gap-0.5">
                      {list.slice(0, 4).map((i) => (
                        <li key={`${i.source}-${i.id}`}>
                          <button
                            type="button"
                            onClick={() => setViewing(i)}
                            className={cn(
                              'w-full truncate rounded px-1 py-0.5 text-left text-xs',
                              tone(i),
                            )}
                            title={i.title}
                          >
                            {i.startTime && i.startDate === d ? `${i.startTime} ` : ''}
                            {i.title}
                          </button>
                        </li>
                      ))}
                      {list.length > 4 ? (
                        <li className="px-1 text-xs text-muted-foreground">+{list.length - 4}건</li>
                      ) : null}
                    </ul>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <p className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
          {(['company', 'department', 'personal', 'leave', 'sales'] as const).map((k) => (
            <span key={k} className="flex items-center gap-1">
              <span className={cn('inline-block size-3 rounded', TONE[k])} />
              {k === 'leave'
                ? '휴가(결재 승인)'
                : k === 'sales'
                  ? '영업 일정'
                  : CALENDAR_SCOPE_LABELS[k]}
            </span>
          ))}
        </p>
      </CardContent>
      {viewing ? (
        <ItemDialog
          item={viewing}
          onClose={() => setViewing(null)}
          onEdit={() => {
            setEditing({ item: viewing, date: viewing.startDate });
            setViewing(null);
          }}
        />
      ) : null}
      {editing ? (
        <EventDialog item={editing.item} date={editing.date} onClose={() => setEditing(null)} />
      ) : null}
    </Card>
  );
}

function ItemDialog({
  item,
  onClose,
  onEdit,
}: {
  item: CalendarItem;
  onClose: () => void;
  onEdit: () => void;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => apiFetch(`/groupware/events/${item.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success('일정을 지웠습니다.');
      await queryClient.invalidateQueries({ queryKey: CALENDAR_KEY });
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '지우지 못했습니다.'),
  });
  const when =
    item.startDate === item.endDate ? item.startDate : `${item.startDate} ~ ${item.endDate}`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item.title}</DialogTitle>
          <DialogDescription>
            {sourceLabel(item)}
            {item.departmentName ? ` · ${item.departmentName}` : ''} · {when}
            {item.startTime ? ` ${item.startTime}~${item.endTime}` : ' 종일'}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-2 text-sm">
          {item.location ? (
            <div>
              <dt className="text-xs text-muted-foreground">장소</dt>
              <dd>{item.location}</dd>
            </div>
          ) : null}
          {item.memo ? (
            <div>
              <dt className="text-xs text-muted-foreground">메모</dt>
              <dd className="whitespace-pre-wrap">{item.memo}</dd>
            </div>
          ) : null}
          {item.owner ? (
            <div>
              <dt className="text-xs text-muted-foreground">
                {item.source === 'leave' ? '사원' : '등록'}
              </dt>
              <dd>{item.owner}</dd>
            </div>
          ) : null}
        </dl>
        <DialogFooter>
          {item.link ? (
            <Button asChild variant="outline">
              <Link href={item.link}>{item.source === 'leave' ? '결재 문서' : '거래처 보기'}</Link>
            </Button>
          ) : null}
          {item.canEdit ? (
            <>
              <Button
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => confirm('이 일정을 지울까요?') && remove.mutate()}
              >
                지우기
              </Button>
              <Button onClick={onEdit}>고치기</Button>
            </>
          ) : (
            <Button variant="outline" onClick={onClose}>
              닫기
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EventDialog({
  item,
  date,
  onClose,
}: {
  item: CalendarItem | null;
  date: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const manager = can(session, 'hr', 'write');
  const org = useQuery({ queryKey: ORG_KEY, queryFn: () => apiFetch<OrgChart>('/hr/org') });
  const [title, setTitle] = useState(item?.title ?? '');
  const [startDate, setStartDate] = useState(item?.startDate ?? date);
  const [endDate, setEndDate] = useState(item?.endDate ?? date);
  const [allDay, setAllDay] = useState(item ? !item.startTime : true);
  const [startTime, setStartTime] = useState(item?.startTime ?? '09:00');
  const [endTime, setEndTime] = useState(item?.endTime ?? '10:00');
  const [scope, setScope] = useState<CalendarScope>(item?.scope ?? 'personal');
  const [departmentId, setDepartmentId] = useState(item?.departmentId ?? '');
  const [location, setLocation] = useState(item?.location ?? '');
  const [memo, setMemo] = useState(item?.memo ?? '');
  const save = useMutation({
    mutationFn: () => {
      const json = {
        title,
        startDate,
        endDate,
        startTime: allDay ? null : startTime,
        endTime: allDay ? null : endTime,
        scope,
        departmentId: scope === 'department' ? departmentId : null,
        location,
        memo,
      };
      return item
        ? apiFetch(`/groupware/events/${item.id}`, { method: 'PATCH', json })
        : apiFetch('/groupware/events', { method: 'POST', json });
    },
    onSuccess: async () => {
      toast.success(item ? '일정을 고쳤습니다.' : '일정을 등록했습니다.');
      await queryClient.invalidateQueries({ queryKey: CALENDAR_KEY });
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const depts = flattenDepartments((org.data?.departments ?? []).filter((d) => d.isActive));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item ? '일정 고치기' : '일정 추가'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <FormField id="event-title" label="제목">
            <Input id="event-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="event-scope" label="범위">
              <Select
                id="event-scope"
                value={scope}
                onChange={(e) => setScope(e.target.value as CalendarScope)}
              >
                {CALENDAR_SCOPES.filter((s) => s !== 'company' || manager || scope === s).map(
                  (s) => (
                    <option key={s} value={s}>
                      {CALENDAR_SCOPE_LABELS[s]}
                    </option>
                  ),
                )}
              </Select>
            </FormField>
            {scope === 'department' ? (
              <FormField id="event-dept" label="부서">
                <Select
                  id="event-dept"
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                >
                  <option value="">선택</option>
                  {depts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {'　'.repeat(d.depth)}
                      {d.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="event-start" label="시작일">
              <Input
                id="event-start"
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  if (endDate < e.target.value) setEndDate(e.target.value);
                }}
              />
            </FormField>
            <FormField id="event-end" label="종료일">
              <Input
                id="event-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </FormField>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={allDay} onCheckedChange={setAllDay} aria-label="종일" />
            종일
          </label>
          {!allDay ? (
            <div className="grid grid-cols-2 gap-3">
              <FormField id="event-start-time" label="시작 시각">
                <Input
                  id="event-start-time"
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                />
              </FormField>
              <FormField id="event-end-time" label="종료 시각">
                <Input
                  id="event-end-time"
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                />
              </FormField>
            </div>
          ) : null}
          <FormField id="event-location" label="장소(선택)">
            <Input
              id="event-location"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />
          </FormField>
          <FormField id="event-memo" label="메모(선택)">
            <textarea
              id="event-memo"
              rows={3}
              className={TEXTAREA_CLASS}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
            />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              저장
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
