import type { Metadata } from 'next';
import { ProcessesView } from './processes-view';

export const metadata: Metadata = { title: '공정' };

export default function ProcessesPage() {
  return <ProcessesView />;
}
