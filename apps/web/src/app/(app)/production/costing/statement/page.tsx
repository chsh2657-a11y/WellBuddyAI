import type { Metadata } from 'next';
import { StatementView } from './statement-view';

export const metadata: Metadata = { title: '제조원가명세서' };

export default async function StatementPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { from, to } = await searchParams;
  return <StatementView initialFrom={from} initialTo={to} />;
}
