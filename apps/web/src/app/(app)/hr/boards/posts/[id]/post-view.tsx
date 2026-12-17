'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Pencil, Pin, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { AttachmentsField } from '@/app/(app)/accounting/journals/_components/attachments-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { ApiError, apiFetch } from '@/lib/api';
import {
  BOARDS_KEY,
  POSTS_KEY,
  type Post,
  shortDateTime,
  TEXTAREA_CLASS,
} from '../../../_lib/groupware';

/** 게시글 보기(P5-11): 본문·첨부·읽은 사람 수·댓글 */
export function PostView({ id }: { id: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const key = [...POSTS_KEY, 'detail', id];
  const post = useQuery({ queryKey: key, queryFn: () => apiFetch<Post>(`/groupware/posts/${id}`) });
  const [comment, setComment] = useState('');
  const onError = (e: unknown) =>
    toast.error(e instanceof ApiError ? e.message : '처리하지 못했습니다.');
  const refreshList = () => void queryClient.invalidateQueries({ queryKey: POSTS_KEY });

  const addComment = useMutation({
    mutationFn: () =>
      apiFetch<Post>(`/groupware/posts/${id}/comments`, {
        method: 'POST',
        json: { body: comment },
      }),
    onSuccess: (p) => {
      queryClient.setQueryData(key, p);
      setComment('');
      refreshList();
    },
    onError,
  });
  const removeComment = useMutation({
    mutationFn: (commentId: string) =>
      apiFetch(`/groupware/comments/${commentId}`, { method: 'DELETE' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
    onError,
  });
  const remove = useMutation({
    mutationFn: () => apiFetch(`/groupware/posts/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success('글을 지웠습니다.');
      await queryClient.invalidateQueries({ queryKey: BOARDS_KEY });
      refreshList();
      router.push('/hr/boards');
    },
    onError,
  });

  const p = post.data;
  if (post.isError) {
    return <p className="text-sm text-muted-foreground">글을 찾을 수 없습니다.</p>;
  }
  if (!p) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    addComment.mutate();
  };
  return (
    <div className="grid gap-4">
      <div>
        <Button asChild variant="ghost" size="sm">
          <Link href={`/hr/boards?board=${p.boardId}`}>
            <ArrowLeft />
            {p.boardName}
          </Link>
        </Button>
      </div>
      <Card>
        <CardHeader className="flex-row flex-wrap items-start gap-3">
          <div className="grid gap-1">
            <CardTitle className="flex items-center gap-2 text-lg">
              {p.pinned ? (
                <Badge variant="warning" className="gap-1">
                  <Pin className="size-3" />
                  고정
                </Badge>
              ) : null}
              {p.title}
            </CardTitle>
            <CardDescription>
              {p.author ?? '—'} · {shortDateTime(p.createdAt)} · 읽음 {p.readCount}명
            </CardDescription>
          </div>
          <div className="ml-auto flex gap-2">
            {p.my.canEdit ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/hr/boards/new?postId=${p.id}`}>
                  <Pencil />
                  고치기
                </Link>
              </Button>
            ) : null}
            {p.my.canDelete ? (
              <Button
                variant="outline"
                size="sm"
                disabled={remove.isPending}
                onClick={() => confirm('이 글을 지울까요?') && remove.mutate()}
              >
                <Trash2 />
                지우기
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          <article aria-label="본문" className="whitespace-pre-wrap text-sm leading-relaxed">
            {p.body}
          </article>
          {p.attachments.length ? (
            <AttachmentsField
              files={p.attachments}
              onAdd={() => undefined}
              onRemove={() => undefined}
              canAdd={false}
              canRemove={false}
            />
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">댓글 {p.comments.length}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <ul className="grid gap-3" aria-label="댓글">
            {p.comments.map((c) => (
              <li key={c.id} className="grid gap-0.5 border-b pb-3 last:border-0">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{c.author ?? '—'}</span>
                  {shortDateTime(c.createdAt)}
                  {c.canDelete ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto size-7"
                      aria-label={`${c.author ?? ''} 댓글 삭제`}
                      onClick={() => removeComment.mutate(c.id)}
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </div>
                <p className="whitespace-pre-wrap text-sm">{c.body}</p>
              </li>
            ))}
          </ul>
          <form onSubmit={submit} className="grid gap-2">
            <FormField id="comment-body" label="댓글 쓰기">
              <textarea
                id="comment-body"
                rows={3}
                className={TEXTAREA_CLASS}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
            </FormField>
            <div className="flex justify-end">
              <Button type="submit" disabled={!comment.trim() || addComment.isPending}>
                댓글 달기
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
