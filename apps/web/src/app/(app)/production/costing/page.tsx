import type { Metadata } from 'next';
import { CostingView } from './costing-view';

export const metadata: Metadata = { title: '원가계산' };

export default function CostingPage() {
  return <CostingView />;
}
