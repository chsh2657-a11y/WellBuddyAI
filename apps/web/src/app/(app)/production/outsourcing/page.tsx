import type { Metadata } from 'next';
import { OutsourcingView } from './outsourcing-view';

export const metadata: Metadata = { title: '외주 현황' };

export default function OutsourcingPage() {
  return <OutsourcingView />;
}
