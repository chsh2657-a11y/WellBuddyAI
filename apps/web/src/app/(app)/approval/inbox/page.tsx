import type { Metadata } from 'next';
import { InboxView } from './inbox-view';

export const metadata: Metadata = { title: '결재함' };

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ box?: string }>;
}) {
  const { box } = await searchParams;
  return <InboxView initialBox={box} />;
}
