import type { Metadata } from 'next';
import { DocView } from './doc-view';

export const metadata: Metadata = { title: '결재 문서' };

export default async function DocPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DocView id={id} />;
}
