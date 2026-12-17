import type { ReactNode } from 'react';
import { PageHeader } from '@/components/page-header';
import { ProductionTabs } from './production-tabs';

export default function ProductionLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="생산"
          description="BOM(자재명세서)과 생산계획·자재소요, 작업지시·생산입고, 제조원가를 관리합니다."
        />
        <ProductionTabs />
      </div>
      <div className="mt-6 print:mt-0">{children}</div>
    </>
  );
}
