import type { Metadata } from 'next';
import { BomsView } from './boms-view';

export const metadata: Metadata = { title: 'BOM' };

export default function BomsPage() {
  return <BomsView />;
}
