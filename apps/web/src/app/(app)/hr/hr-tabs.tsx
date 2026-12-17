'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

export const HR_TABS = [
  { href: '/hr/employees', label: '사원' },
  { href: '/hr/org', label: '조직도' },
  { href: '/hr/actions', label: '인사발령' },
  { href: '/hr/boards', label: '게시판' },
  { href: '/hr/calendar', label: '일정' },
  { href: '/hr/tasks', label: '업무관리' },
];

export function HrTabs() {
  const pathname = usePathname();
  return (
    <nav className="-mx-1 flex gap-1 overflow-x-auto border-b" aria-label="인사 메뉴">
      {HR_TABS.map((t) => {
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
