import type { Metadata } from 'next';
import { SettingsView } from './settings-view';

export const metadata: Metadata = { title: '전자결재 설정' };

export default function ApprovalSettingsPage() {
  return <SettingsView />;
}
