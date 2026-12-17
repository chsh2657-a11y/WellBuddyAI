import type { ReactNode } from 'react';
import { PageHeader } from '@/components/page-header';
import { HrTabs } from './hr-tabs';

export default function HrLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="인사·그룹웨어"
          description="사원 인사카드와 조직도, 인사발령을 관리합니다."
        />
        <HrTabs />
      </div>
      <div className="mt-6 print:mt-0">{children}</div>
    </>
  );
}
