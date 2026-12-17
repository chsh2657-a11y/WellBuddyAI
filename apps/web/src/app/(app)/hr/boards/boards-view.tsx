'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BOARD_KIND_LABELS, BOARD_KINDS, type BoardKind } from '@wellbuddy/shared';
import { MessageSquare, Paperclip, Pin, Plus, Settings2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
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
import { can, useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { type Board, BOARDS_KEY, POSTS_KEY, type PostRow, shortDateTime } from '../_lib/groupware';

/** 게시판(P5-11): 게시판 고르기 → 글 목록(상단 고정 먼저) → 글쓰기 */
export function BoardsView({ boardId }: { boardId?: string }) {
  const router = useRouter();
  const { data: session } = useSession();
  const manager = can(session, 'hr', 'write');
  const [q, setQ] = useState('');
  const [managing, setManaging] = useState(false);
  const boards = useQuery({
    queryKey: BOARDS_KEY,
    queryFn: () => apiFetch<Board[]>('/groupware/boards'),
  });
  const active = (boards.data ?? []).filter((b) => b.isActive);
  const current = active.find((b) => b.id === boardId) ?? null;
  const params = new URLSearchParams();
  if (current) params.set('boardId', current.id);
  if (q.trim()) params.set('q', q.trim());
  const posts = useQuery({
    queryKey: [...POSTS_KEY, current?.id ?? 'all', q.trim()],
    queryFn: () => apiFetch<PostRow[]>(`/groupware/posts?${params}`),
    enabled: boards.isSuccess,
  });
  const writable = current ? current.canWrite : active.some((b) => b.canWrite);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="게시판">
          <BoardChip active={!current} href="/hr/boards">
            전체
          </BoardChip>
          {active.map((b) => (
            <BoardChip key={b.id} active={current?.id === b.id} href={`/hr/boards?board=${b.id}`}>
              {b.name}
            </BoardChip>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Input
            aria-label="글 검색"
            placeholder="제목·내용 검색"
            className="w-48"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {manager ? (
            <Button
              variant="outline"
              size="icon"
              aria-label="게시판 관리"
              onClick={() => setManaging(true)}
            >
              <Settings2 />
            </Button>
          ) : null}
          {writable ? (
            <Button
              onClick={() => router.push(`/hr/boards/new${current ? `?board=${current.id}` : ''}`)}
            >
              <Plus />
              글쓰기
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="게시글" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              {!current ? <TableHead className="w-28 pl-5">게시판</TableHead> : null}
              <TableHead className={cn('min-w-64', current && 'pl-5')}>제목</TableHead>
              <TableHead className="w-24">글쓴이</TableHead>
              <TableHead className="w-28">작성</TableHead>
              <TableHead className="w-20 pr-5 text-right">읽음</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(posts.data ?? []).map((p) => (
              <TableRow key={p.id} className={cn(p.pinned && 'bg-muted/40')}>
                {!current ? (
                  <TableCell className="pl-5 text-muted-foreground">{p.boardName}</TableCell>
                ) : null}
                <TableCell className={cn(current && 'pl-5')}>
                  <span className="flex items-center gap-2">
                    {p.pinned ? (
                      <Badge variant="warning" className="gap-1">
                        <Pin className="size-3" />
                        고정
                      </Badge>
                    ) : null}
                    <Link
                      href={`/hr/boards/posts/${p.id}`}
                      className={cn('hover:underline', !p.read && 'font-semibold')}
                    >
                      {p.title}
                    </Link>
                    {p.commentCount ? (
                      <span className="flex items-center gap-0.5 text-xs text-muted-foreground">
                        <MessageSquare className="size-3" />
                        {p.commentCount}
                      </span>
                    ) : null}
                    {p.attachmentCount ? (
                      <Paperclip className="size-3 text-muted-foreground" aria-label="첨부 있음" />
                    ) : null}
                    {!p.read ? <Badge variant="default">새 글</Badge> : null}
                  </span>
                </TableCell>
                <TableCell>{p.author ?? '—'}</TableCell>
                <TableCell className="tabular-nums text-muted-foreground">
                  {shortDateTime(p.createdAt)}
                </TableCell>
                <TableCell className="pr-5 text-right tabular-nums">{p.readCount}</TableCell>
              </TableRow>
            ))}
            {posts.isSuccess && posts.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  글이 없습니다.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {managing ? (
        <BoardsDialog boards={boards.data ?? []} onClose={() => setManaging(false)} />
      ) : null}
    </Card>
  );
}

function BoardChip({
  active,
  href,
  children,
}: {
  active: boolean;
  href: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'rounded-full border px-3 py-1 text-sm transition-colors',
        active ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted',
      )}
    >
      {children}
    </Link>
  );
}

/** 게시판 관리(인사 관리 권한): 추가·이름·종류·사용 여부 */
function BoardsDialog({ boards, onClose }: { boards: Board[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<BoardKind>('general');
  const done = (list: Board[]) => queryClient.setQueryData(BOARDS_KEY, list);
  const onError = (e: unknown) =>
    toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.');
  const add = useMutation({
    mutationFn: () =>
      apiFetch<Board[]>('/groupware/boards', {
        method: 'POST',
        json: { name, kind, sortOrder: (boards.at(-1)?.sortOrder ?? 0) + 10 },
      }),
    onSuccess: (list) => {
      done(list);
      setName('');
      toast.success('게시판을 추가했습니다.');
    },
    onError,
  });
  const toggle = useMutation({
    mutationFn: (b: Board) =>
      apiFetch<Board[]>(`/groupware/boards/${b.id}`, {
        method: 'PATCH',
        json: { isActive: !b.isActive },
      }),
    onSuccess: done,
    onError,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>게시판 관리</DialogTitle>
        </DialogHeader>
        <ul className="grid gap-2 text-sm" aria-label="게시판 목록">
          {boards.map((b) => (
            <li key={b.id} className="flex items-center gap-2">
              <span
                className={cn('font-medium', !b.isActive && 'text-muted-foreground line-through')}
              >
                {b.name}
              </span>
              <Badge variant="muted">{BOARD_KIND_LABELS[b.kind]}</Badge>
              <span className="text-xs text-muted-foreground">글 {b.postCount}</span>
              {!b.code ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  disabled={toggle.isPending}
                  onClick={() => toggle.mutate(b)}
                >
                  {b.isActive ? '끄기' : '켜기'}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <form onSubmit={submit} className="grid gap-3 border-t pt-4">
          <FormField id="board-name" label="새 게시판 이름">
            <Input id="board-name" value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
          <FormField id="board-kind" label="글쓰기">
            <Select
              id="board-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as BoardKind)}
            >
              {BOARD_KINDS.map((k) => (
                <option key={k} value={k}>
                  {BOARD_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={!name.trim() || add.isPending}>
              게시판 추가
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
