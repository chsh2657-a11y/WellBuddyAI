import type { Metadata } from 'next';
import { PlansView } from './plans-view';

export const metadata: Metadata = { title: '생산계획' };

export default function PlansPage() {
  return <PlansView />;
}
