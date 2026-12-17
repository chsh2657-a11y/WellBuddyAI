import type { Metadata } from 'next';
import { CustomersView } from './customers-view';

export const metadata: Metadata = { title: '영업 거래처' };

export default function CustomersPage() {
  return <CustomersView />;
}
