import type { Metadata } from 'next';
import { WorkOrderPrint } from './work-order-print';

export const metadata: Metadata = { title: '작업지시서' };

export default async function WorkOrderPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkOrderPrint id={id} />;
}
