import type { Metadata } from 'next';
import { DelegationsView } from './delegations-view';

export const metadata: Metadata = { title: '부재 설정' };

export default function DelegationsPage() {
  return <DelegationsView />;
}
