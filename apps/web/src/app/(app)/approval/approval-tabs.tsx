'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { can, useSession } from '@/lib/session';
import { cn } from '@/lib/utils';

export const APPROVAL_TABS = [{ href: '/approval/settings', label: '설정', settings: true }];

export function ApprovalTabs() {
  const pathname = usePathname();
  const { data: session } = useSession();
  return (
    <nav className="-mx-1 flex gap-1 overflow-x-auto border-b" aria-label="전자결재 메뉴">
      {APPROVAL_TABS.filter((t) => !t.settings || can(session, 'approval', 'read')).map((t) => {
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
