'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

export const PRODUCTION_TABS = [
  { href: '/production/plans', label: '생산계획' },
  { href: '/production/mrp', label: '자재소요(MRP)' },
  { href: '/production/work-orders', label: '작업지시' },
  { href: '/production/outsourcing', label: '외주' },
  { href: '/production/processes', label: '공정' },
  { href: '/production/costing', label: '원가계산' },
  { href: '/production/boms', label: 'BOM' },
];

export function ProductionTabs() {
  const pathname = usePathname();
  return (
    <nav className="-mx-1 flex gap-1 overflow-x-auto border-b" aria-label="생산 메뉴">
      {PRODUCTION_TABS.map((t) => {
        const active = pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors',
              active
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
