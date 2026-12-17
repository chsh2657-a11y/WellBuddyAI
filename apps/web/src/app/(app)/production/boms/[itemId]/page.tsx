import type { Metadata } from 'next';
import { BomEditor } from './bom-editor';

export const metadata: Metadata = { title: 'BOM' };

export default async function BomPage({ params }: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await params;
  return <BomEditor itemId={itemId} />;
}
