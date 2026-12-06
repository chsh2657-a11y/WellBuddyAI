import type { Metadata } from 'next';
import { MrpView } from './mrp-view';

export const metadata: Metadata = { title: '자재소요계획' };

export default function MrpPage() {
  return <MrpView />;
}
