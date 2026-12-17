import type { Metadata } from 'next';
import { OrgView } from './org-view';

export const metadata: Metadata = { title: '조직도' };

export default function OrgPage() {
  return <OrgView />;
}
