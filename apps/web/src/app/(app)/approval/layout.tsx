import type { ReactNode } from 'react';
import { PageHeader } from '@/components/page-header';
import { ApprovalTabs } from './approval-tabs';

export default function ApprovalLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="전자결재"
          description="기안·결재와 결재 양식·결재선·전결 규정을 관리합니다."
        />
        <ApprovalTabs />
      </div>
      <div className="mt-6 print:mt-0">{children}</div>
    </>
  );
}
