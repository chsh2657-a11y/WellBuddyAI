import type { Metadata } from 'next';
import { TasksView } from './tasks-view';

export const metadata: Metadata = { title: '업무관리' };

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ open?: string }>;
}) {
  const { open } = await searchParams;
  return <TasksView open={open} />;
}
