'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { AttachmentsField } from '@/app/(app)/accounting/journals/_components/attachments-field';
import type { AttachedFile } from '@/app/(app)/accounting/journals/_components/types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { type Board, BOARDS_KEY, POSTS_KEY, type Post, TEXTAREA_CLASS } from '../../_lib/groupware';

/** 글쓰기·고치기(P5-11). 공지 게시판과 상단 고정은 인사 관리 권한자만 */
export function PostForm({ boardId, postId }: { boardId?: string; postId?: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const manager = can(session, 'hr', 'write');
  const boards = useQuery({
    queryKey: BOARDS_KEY,
    queryFn: () => apiFetch<Board[]>('/groupware/boards'),
  });
  const existing = useQuery({
    queryKey: [...POSTS_KEY, 'detail', postId],
    queryFn: () => apiFetch<Post>(`/groupware/posts/${postId}`),
    enabled: !!postId,
  });
  if (postId && !existing.data) return null;
  if (!boards.data) return null;
  return (
    <Form
      boards={boards.data.filter((b) => b.canWrite || b.id === existing.data?.boardId)}
      initial={existing.data ?? null}
      defaultBoardId={boardId}
      manager={manager}
      onSaved={async (p) => {
        await queryClient.invalidateQueries({ queryKey: POSTS_KEY });
        await queryClient.invalidateQueries({ queryKey: BOARDS_KEY });
        router.push(`/hr/boards/posts/${p.id}`);
      }}
    />
  );
}

function Form({
  boards,
  initial,
  defaultBoardId,
  manager,
  onSaved,
}: {
  boards: Board[];
  initial: Post | null;
  defaultBoardId?: string;
  manager: boolean;
  onSaved: (p: Post) => Promise<void>;
}) {
  const [boardId, setBoardId] = useState(
    initial?.boardId ??
      boards.find((b) => b.id === defaultBoardId)?.id ??
      boards.find((b) => b.kind === 'general')?.id ??
      boards[0]?.id ??
      '',
  );
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  const [files, setFiles] = useState<AttachedFile[]>(initial?.attachments ?? []);
  const save = useMutation({
    mutationFn: () =>
      initial
        ? apiFetch<Post>(`/groupware/posts/${initial.id}`, {
            method: 'PATCH',
            json: {
              title,
              body,
              attachmentIds: files.map((f) => f.id),
              ...(manager ? { pinned } : {}),
            },
          })
        : apiFetch<Post>('/groupware/posts', {
            method: 'POST',
            json: { boardId, title, body, pinned, attachmentIds: files.map((f) => f.id) },
          }),
    onSuccess: async (p) => {
      toast.success(initial ? '글을 고쳤습니다.' : '글을 올렸습니다.');
      await onSaved(p);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      <div>
        <Button asChild variant="ghost" size="sm">
          <Link href="/hr/boards">
            <ArrowLeft />
            게시판으로
          </Link>
        </Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{initial ? '글 고치기' : '글쓰기'}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <FormField id="post-board" label="게시판" className="w-48">
              <Select
                id="post-board"
                value={boardId}
                disabled={!!initial}
                onChange={(e) => setBoardId(e.target.value)}
              >
                {boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </FormField>
            {manager ? (
              <label className="flex items-center gap-2 pb-2 text-sm">
                <Switch checked={pinned} onCheckedChange={setPinned} aria-label="상단 고정" />
                상단 고정
              </label>
            ) : null}
          </div>
          <FormField id="post-title" label="제목">
            <Input id="post-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </FormField>
          <FormField id="post-body" label="내용">
            <textarea
              id="post-body"
              rows={12}
              className={TEXTAREA_CLASS}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </FormField>
          <AttachmentsField
            files={files}
            onAdd={(added) => setFiles((xs) => [...xs, ...added])}
            onRemove={(f) => setFiles((xs) => xs.filter((x) => x.id !== f.id))}
          />
          <div className="flex justify-end">
            <Button type="submit" disabled={save.isPending || !boardId}>
              {initial ? '저장' : '올리기'}
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}
