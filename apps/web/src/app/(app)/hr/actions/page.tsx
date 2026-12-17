import type { Metadata } from 'next';
import { ActionsView } from './actions-view';

export const metadata: Metadata = { title: '인사발령' };

export default function ActionsPage() {
  return <ActionsView />;
}
