import type { Metadata } from 'next';
import { PrintSettingsForm } from './print-settings-form';

export const metadata: Metadata = { title: '인쇄양식' };

export default function PrintSettingsPage() {
  return <PrintSettingsForm />;
}
