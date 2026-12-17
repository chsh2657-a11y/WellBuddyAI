import type { Metadata } from 'next';
import { CustomerDetail } from './customer-detail';

export const metadata: Metadata = { title: '영업 거래처' };

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CustomerDetail id={id} />;
}
