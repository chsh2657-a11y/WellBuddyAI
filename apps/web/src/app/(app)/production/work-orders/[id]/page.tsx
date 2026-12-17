import type { Metadata } from 'next';
import { WorkOrderDetail } from './work-order-detail';

export const metadata: Metadata = { title: '작업지시' };

export default async function WorkOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkOrderDetail id={id} />;
}
