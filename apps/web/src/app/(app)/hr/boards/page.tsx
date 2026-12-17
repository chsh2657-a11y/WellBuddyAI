import type { Metadata } from 'next';
import { BoardsView } from './boards-view';

export const metadata: Metadata = { title: '게시판' };

export default async function BoardsPage({
  searchParams,
}: {
  searchParams: Promise<{ board?: string }>;
}) {
  const { board } = await searchParams;
  return <BoardsView boardId={board} />;
}
