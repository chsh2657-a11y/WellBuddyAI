import type { Metadata } from 'next';
import { DraftForm } from './draft-form';

export const metadata: Metadata = { title: '기안하기' };

export default async function NewDraftPage({
  searchParams,
}: {
  searchParams: Promise<{ formId?: string; docId?: string }>;
}) {
  const { formId, docId } = await searchParams;
  return <DraftForm key={docId ?? formId ?? 'new'} formId={formId} docId={docId} />;
}
