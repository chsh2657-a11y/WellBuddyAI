'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  TASK_BOX_LABELS,
  TASK_BOXES,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  type TaskBox,
  type TaskPriority,
  type TaskStatus,
} from '@wellbuddy/shared';
import { MessageSquare, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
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
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import {
  type Person,
  shortDateTime,
  type Task,
  type TaskRow,
  TASKS_KEY,
  TEXTAREA_CLASS,
} from '../_lib/groupware';

const PRIORITY_VARIANT: Record<TaskPriority, 'danger' | 'muted' | 'default'> = {
  high: 'danger',
  normal: 'default',
  low: 'muted',
};

/** 업무관리(P5-13): 내 업무·요청한 업무를 상태별 보드로 보고, 맡기고, 상태를 바꾼다 */
export function TasksView({ open }: { open?: string }) {
  const router = useRouter();
  const { data: session } = useSession();
  const [box, setBox] = useState<TaskBox>('mine');
  const [creating, setCreating] = useState(false);
  const boxes = TASK_BOXES.filter((b) => b !== 'all' || can(session, 'hr', 'write'));
  const list = useQuery({
    queryKey: [...TASKS_KEY, box],
    queryFn: () => apiFetch<TaskRow[]>(`/groupware/tasks?box=${box}`),
  });
  const rows = list.data ?? [];
  const close = () => router.replace('/hr/tasks');

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border p-0.5" role="group" aria-label="업무 보기">
          {boxes.map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={box === b}
              onClick={() => setBox(b)}
              className={cn(
                'rounded px-3 py-1.5 text-sm font-medium transition-colors',
                box === b
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {TASK_BOX_LABELS[b]}
            </button>
          ))}
        </div>
        <Button className="ml-auto" onClick={() => setCreating(true)}>
          <Plus />
          업무 요청
        </Button>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {TASK_STATUSES.map((status) => {
          const col = rows.filter((t) => t.status === status);
          return (
            <Card key={status} aria-label={`${TASK_STATUS_LABELS[status]} 업무`}>
              <CardHeader className="flex-row items-center gap-2 py-3">
                <CardTitle className="text-sm">{TASK_STATUS_LABELS[status]}</CardTitle>
                <Badge variant="muted">{col.length}</Badge>
              </CardHeader>
              <CardContent className="grid gap-2">
                {col.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => router.replace(`/hr/tasks?open=${t.id}`)}
                    className="grid gap-1 rounded-md border bg-surface p-3 text-left text-sm transition-colors hover:border-primary/40"
                  >
                    <span className="flex items-center gap-2">
                      <Badge variant={PRIORITY_VARIANT[t.priority]}>
                        {TASK_PRIORITY_LABELS[t.priority]}
                      </Badge>
                      <span className="font-medium">{t.title}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                      <span>
                        {box === 'requested' ? '담당' : '요청'}{' '}
                        {(box === 'requested' ? t.assignee?.name : t.requester?.name) ?? '—'}
                        {box === 'all' ? ` → ${t.assignee?.name ?? '—'}` : ''}
                      </span>
                      {t.dueDate ? (
                        <span
                          className={cn('tabular-nums', t.overdue && 'font-medium text-danger')}
                        >
                          마감 {t.dueDate}
                          {t.overdue ? ' (지남)' : ''}
                        </span>
                      ) : null}
                      {t.commentCount ? (
                        <span className="flex items-center gap-0.5">
                          <MessageSquare className="size-3" />
                          {t.commentCount}
                        </span>
                      ) : null}
                    </span>
                  </button>
                ))}
                {list.isSuccess && col.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">없음</p>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
      {creating ? <TaskFormDialog task={null} onClose={() => setCreating(false)} /> : null}
      {open ? <TaskDialog id={open} onClose={close} /> : null}
    </div>
  );
}

function usePeople() {
  return useQuery({
    queryKey: ['groupware', 'people'],
    queryFn: () => apiFetch<Person[]>('/groupware/people'),
  });
}

function TaskFormDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const people = usePeople();
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [assignee, setAssignee] = useState(task?.assignee?.id ?? '');
  const [dueDate, setDueDate] = useState(task?.dueDate ?? '');
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? 'normal');
  const save = useMutation({
    mutationFn: () => {
      const json = { title, description, assigneeUserId: assignee, dueDate, priority };
      return task
        ? apiFetch<Task>(`/groupware/tasks/${task.id}`, { method: 'PATCH', json })
        : apiFetch<Task>('/groupware/tasks', { method: 'POST', json });
    },
    onSuccess: async () => {
      toast.success(task ? '업무를 고쳤습니다.' : '업무를 요청했습니다.');
      await queryClient.invalidateQueries({ queryKey: TASKS_KEY });
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{task ? '업무 고치기' : '업무 요청'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <FormField id="task-title" label="업무">
            <Input id="task-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </FormField>
          <FormField id="task-assignee" label="담당자">
            <Select
              id="task-assignee"
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
            >
              <option value="">선택</option>
              {(people.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.department ? ` (${p.department})` : ''}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="task-due" label="마감일(선택)">
              <Input
                id="task-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </FormField>
            <FormField id="task-priority" label="우선순위">
              <Select
                id="task-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
              >
                {TASK_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {TASK_PRIORITY_LABELS[p]}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          <FormField id="task-description" label="설명(선택)">
            <textarea
              id="task-description"
              rows={4}
              className={TEXTAREA_CLASS}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending || !assignee}>
              {task ? '저장' : '요청'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TaskDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const key = [...TASKS_KEY, 'detail', id];
  const task = useQuery({ queryKey: key, queryFn: () => apiFetch<Task>(`/groupware/tasks/${id}`) });
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState(false);
  const onError = (e: unknown) =>
    toast.error(e instanceof ApiError ? e.message : '처리하지 못했습니다.');
  const done = async (t: Task) => {
    queryClient.setQueryData(key, t);
    await queryClient.invalidateQueries({ queryKey: TASKS_KEY, exact: false });
  };
  const setStatus = useMutation({
    mutationFn: (status: TaskStatus) =>
      apiFetch<Task>(`/groupware/tasks/${id}`, { method: 'PATCH', json: { status } }),
    onSuccess: async (t) => {
      toast.success(`"${TASK_STATUS_LABELS[t.status]}"(으)로 바꿨습니다.`);
      await done(t);
    },
    onError,
  });
  const addComment = useMutation({
    mutationFn: () =>
      apiFetch<Task>(`/groupware/tasks/${id}/comments`, {
        method: 'POST',
        json: { body: comment },
      }),
    onSuccess: async (t) => {
      setComment('');
      await done(t);
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: () => apiFetch(`/groupware/tasks/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success('업무를 지웠습니다.');
      await queryClient.invalidateQueries({ queryKey: TASKS_KEY });
      onClose();
    },
    onError,
  });
  const t = task.data;
  if (task.isError) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>업무를 찾을 수 없습니다</DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    );
  }
  if (!t) return null;
  if (editing) return <TaskFormDialog task={t} onClose={() => setEditing(false)} />;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    addComment.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>
            요청 {t.requester?.name ?? '—'} → 담당 {t.assignee?.name ?? '—'}
            {t.dueDate ? ` · 마감 ${t.dueDate}` : ''} · {TASK_PRIORITY_LABELS[t.priority]}
          </DialogDescription>
        </DialogHeader>
        {t.description ? <p className="whitespace-pre-wrap text-sm">{t.description}</p> : null}
        <FormField id="task-status" label="상태" className="w-40">
          <Select
            id="task-status"
            value={t.status}
            disabled={!t.my.canChangeStatus || setStatus.isPending}
            onChange={(e) => setStatus.mutate(e.target.value as TaskStatus)}
          >
            {TASK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {TASK_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </FormField>
        <ul className="grid max-h-48 gap-2 overflow-y-auto" aria-label="업무 댓글">
          {t.comments.map((c) => (
            <li key={c.id} className="text-sm">
              <span className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{c.author ?? '—'}</span>{' '}
                {shortDateTime(c.createdAt)}
              </span>
              <p className="whitespace-pre-wrap">{c.body}</p>
            </li>
          ))}
        </ul>
        <form onSubmit={submit} className="flex gap-2">
          <Input
            aria-label="업무 댓글 쓰기"
            placeholder="댓글"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!comment.trim() || addComment.isPending}
          >
            달기
          </Button>
        </form>
        <DialogFooter>
          {t.my.canDelete ? (
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => confirm('이 업무를 지울까요?') && remove.mutate()}
            >
              지우기
            </Button>
          ) : null}
          {t.my.canEdit ? (
            <Button variant="outline" onClick={() => setEditing(true)}>
              고치기
            </Button>
          ) : null}
          <Button onClick={onClose}>닫기</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
