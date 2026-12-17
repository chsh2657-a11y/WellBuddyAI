import type { Metadata } from 'next';
import { PostForm } from './post-form';

export const metadata: Metadata = { title: '글쓰기' };

export default async function NewPostPage({
  searchParams,
}: {
  searchParams: Promise<{ board?: string; postId?: string }>;
}) {
  const { board, postId } = await searchParams;
  return <PostForm key={postId ?? 'new'} boardId={board} postId={postId} />;
}
