import type { Metadata } from 'next';
import { WorkOrdersView } from './work-orders-view';

export const metadata: Metadata = { title: '작업지시' };

export default function WorkOrdersPage() {
  return <WorkOrdersView />;
}
