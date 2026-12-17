import type { Metadata } from 'next';
import { EmployeesView } from './employees-view';

export const metadata: Metadata = { title: '사원' };

export default function EmployeesPage() {
  return <EmployeesView />;
}
