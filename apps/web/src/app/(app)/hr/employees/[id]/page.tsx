import type { Metadata } from 'next';
import { EmployeeCard } from './employee-card';

export const metadata: Metadata = { title: '인사카드' };

export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EmployeeCard id={id} />;
}
