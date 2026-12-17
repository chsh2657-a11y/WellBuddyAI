'use client';

import { MODULES } from '@wellbuddy/shared';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api';
import { formatWon } from '@/lib/format';
import { can, useSession } from '@/lib/session';
import { type MonthPoint, MonthlyChart } from './monthly-chart';

interface Dashboard {
  date: string;
  fiscalYear: { startDate: string; endDate: string; label: string };
  cash: number;
  deposits: number;
  receivables: number;
  payables: number;
  revenue: number;
  expense: number;
  netIncome: number;
  months: MonthPoint[];
  drafts: number;
  pending: number;
}

function Kpi({
  title,
  value,
  note,
  href,
}: {
  title: string;
  value: number | undefined;
  note: string;
  href?: string;
}) {
  const body = (
    <Card className={href ? 'transition-colors hover:border-primary/40' : undefined}>
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">
          {value === undefined ? '—' : `${formatWon(value)}원`}
        </CardTitle>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">{note}</CardContent>
    </Card>
  );
  return href ? (
    <Link href={href} aria-label={title}>
      {body}
    </Link>
  ) : (
    body
  );
}

interface StockAlert {
  itemId: string;
  code: string;
  name: string;
  unit: string;
  qty: number;
  safetyStock: number;
  shortfall: number;
}

const qty = (v: number) => v.toLocaleString('ko-KR', { maximumFractionDigits: 3 });

/** 적정재고 미달(P3-14): 모자란 수량만큼 발주서를 바로 만든다 */
function LowStockCard() {
  const alerts = useQuery({
    queryKey: ['inventory', 'alerts'],
    queryFn: () => apiFetch<StockAlert[]>('/inventory/alerts'),
    retry: false,
  });
  const list = alerts.data ?? [];
  if (list.length === 0) return null;
  const order = list.map((a) => `${a.itemId}:${a.shortfall}`).join(',');
  return (
    <Card className="mt-6" aria-label="적정재고 미달">
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <AlertTriangle className="size-4 text-warning" />
          적정재고 미달
          <Badge variant="warning">{list.length}개 품목</Badge>
        </CardTitle>
        <div className="ml-auto flex gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href="/sales/inventory">재고 보기</Link>
          </Button>
          <Button asChild size="sm">
            <Link href={`/sales/docs/new?kind=purchase_order&items=${order}`}>발주서 만들기</Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-1 text-sm">
          {list.slice(0, 5).map((a) => (
            <li key={a.itemId} className="flex items-center gap-3">
              <span className="font-medium">{a.name}</span>
              <span className="text-muted-foreground tabular-nums">
                현재 {qty(a.qty)} / 적정 {qty(a.safetyStock)} {a.unit}
              </span>
              <span className="ml-auto tabular-nums text-warning">
                {qty(a.shortfall)} {a.unit} 부족
              </span>
            </li>
          ))}
          {list.length > 5 ? (
            <li className="text-xs text-muted-foreground">외 {list.length - 5}개 품목</li>
          ) : null}
        </ul>
      </CardContent>
    </Card>
  );
}

interface DueActivity {
  id: string;
  partnerId: string;
  partnerName: string;
  kindLabel: string;
  subject: string;
  nextAction: string | null;
  nextActionDate: string | null;
}

/** 오늘까지 할 영업 일정(P3-15): 영업 활동의 다음 할 일 중 완료하지 않은 것 */
function SalesScheduleCard() {
  const due = useQuery({
    queryKey: ['sales', 'activities', 'due'],
    queryFn: () => apiFetch<DueActivity[]>('/sales/activities/due'),
    retry: false,
  });
  const list = due.data ?? [];
  if (list.length === 0) return null;
  return (
    <Card className="mt-6">
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">오늘까지 할 영업 일정</CardTitle>
        <Badge variant="warning">{list.length}건</Badge>
        <Button asChild size="sm" variant="outline" className="ml-auto">
          <Link href="/sales/customers">거래처 보기</Link>
        </Button>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-1 text-sm">
          {list.slice(0, 8).map((a) => (
            <li key={a.id} className="flex items-center gap-3">
              <span className="tabular-nums text-muted-foreground">{a.nextActionDate}</span>
              <Link
                href={`/sales/customers/${a.partnerId}`}
                className="font-medium hover:underline"
              >
                {a.partnerName}
              </Link>
              <span>{a.nextAction ?? a.subject}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

interface NoticeRow {
  id: string;
  title: string;
  pinned: boolean;
  read: boolean;
  createdAt: string;
}

/** 공지사항(P5-11): 공지 게시판 최근 글, 상단 고정 먼저 */
function NoticesCard() {
  const notices = useQuery({
    queryKey: ['groupware', 'posts', 'notices'],
    queryFn: () => apiFetch<NoticeRow[]>('/groupware/posts?kind=notice&limit=5'),
  });
  return (
    <Card aria-label="공지사항">
      <CardHeader className="flex-row items-center gap-3">
        <CardTitle className="text-base">공지사항</CardTitle>
        <Button asChild size="sm" variant="outline" className="ml-auto">
          <Link href="/hr/boards">게시판</Link>
        </Button>
      </CardHeader>
      <CardContent>
        {notices.data?.length ? (
          <ul className="grid gap-1.5 text-sm">
            {notices.data.map((n) => (
              <li key={n.id} className="flex items-center gap-2">
                {n.pinned ? <Badge variant="warning">고정</Badge> : null}
                <Link
                  href={`/hr/boards/posts/${n.id}`}
                  className={n.read ? 'hover:underline' : 'font-semibold hover:underline'}
                >
                  {n.title}
                </Link>
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                  {n.createdAt.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">공지가 없습니다.</p>
        )}
      </CardContent>
    </Card>
  );
}

/** 내 할 일: 결재 대기(P5-07)·내 업무(P5-13) */
function MyWorkCard({ approval, tasks }: { approval: boolean; tasks: boolean }) {
  const counts = useQuery({
    queryKey: ['approval', 'counts'],
    queryFn: () => apiFetch<{ pending: number; ccUnread: number }>('/approval/inbox/counts'),
    enabled: approval,
  });
  const mine = useQuery({
    queryKey: ['groupware', 'tasks', 'mine'],
    queryFn: () => apiFetch<{ status: string; overdue: boolean }[]>('/groupware/tasks?box=mine'),
    enabled: tasks,
  });
  const open = (mine.data ?? []).filter((t) => t.status !== 'done');
  return (
    <Card aria-label="내 할 일">
      <CardHeader>
        <CardTitle className="text-base">내 할 일</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {approval ? (
          <Link
            href="/approval/inbox"
            className="flex items-center justify-between hover:underline"
          >
            결재 대기
            <Badge variant={counts.data?.pending ? 'warning' : 'muted'}>
              {counts.data?.pending ?? 0}건
            </Badge>
          </Link>
        ) : null}
        {tasks ? (
          <Link href="/hr/tasks" className="flex items-center justify-between hover:underline">
            내 업무(완료 전)
            <span className="flex gap-1">
              {open.some((t) => t.overdue) ? (
                <Badge variant="danger">마감 지남 {open.filter((t) => t.overdue).length}</Badge>
              ) : null}
              <Badge variant={open.length ? 'warning' : 'muted'}>{open.length}건</Badge>
            </span>
          </Link>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function DashboardView() {
  const { data: session } = useSession();
  const accounting = can(session, 'accounting', 'read');
  const dashboard = useQuery({
    queryKey: ['reports', 'dashboard'],
    queryFn: () => apiFetch<Dashboard>('/reports/dashboard'),
    enabled: accounting,
    staleTime: 0,
  });
  const d = dashboard.data;

  return (
    <>
      <PageHeader
        title={`안녕하세요, ${session?.user.name ?? ''}님`}
        description={session?.company ? `${session.company.name} 대시보드` : undefined}
      />
      {accounting ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi
              title="현금"
              value={d?.cash}
              note="현금 계정 잔액"
              href="/accounting/reports/cashbook"
            />
            <Kpi
              title="예금"
              value={d?.deposits}
              note="보통·당좌예금 잔액"
              href="/accounting/reports/cashbook"
            />
            <Kpi
              title="미수금(받을 돈)"
              value={d?.receivables}
              note="외상매출금·받을어음·미수금"
              href="/accounting/reports/aging"
            />
            <Kpi
              title="미지급금(줄 돈)"
              value={d?.payables}
              note="외상매입금·지급어음·미지급금"
              href="/accounting/reports/aging"
            />
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-[1fr_18rem]">
            <Card>
              <CardHeader>
                <CardTitle>월별 매출·비용</CardTitle>
                <CardDescription>
                  {d ? `${d.fiscalYear.label} 회계연도 · 전기한 전표 기준` : '전기한 전표 기준'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {d ? (
                  <MonthlyChart months={d.months} />
                ) : (
                  <p className="text-sm text-muted-foreground">불러오는 중…</p>
                )}
              </CardContent>
            </Card>
            <div className="grid content-start gap-4">
              <Card>
                <CardHeader>
                  <CardDescription>올해 누적(오늘까지)</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2 text-sm">
                  <p className="flex justify-between">
                    <span className="text-muted-foreground">매출</span>
                    <span className="tabular-nums">{d ? formatWon(d.revenue) : '—'}</span>
                  </p>
                  <p className="flex justify-between">
                    <span className="text-muted-foreground">비용</span>
                    <span className="tabular-nums">{d ? formatWon(d.expense) : '—'}</span>
                  </p>
                  <p className="flex justify-between border-t pt-2 font-semibold">
                    <span>당기순이익</span>
                    <span className="tabular-nums">{d ? formatWon(d.netIncome) : '—'}</span>
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardDescription>처리할 전표</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2 text-sm">
                  <Link
                    href="/accounting/journals"
                    className="flex items-center justify-between hover:underline"
                  >
                    작성중
                    <Badge variant="muted">{d?.drafts ?? 0}건</Badge>
                  </Link>
                  <Link
                    href="/accounting/journals"
                    className="flex items-center justify-between hover:underline"
                  >
                    승인요청
                    <Badge variant="warning">{d?.pending ?? 0}건</Badge>
                  </Link>
                </CardContent>
              </Card>
            </div>
          </div>
        </>
      ) : null}

      <div className="mt-6 grid gap-4 empty:hidden lg:grid-cols-2">
        {can(session, 'hr', 'read') ? <NoticesCard /> : null}
        {can(session, 'approval', 'read') || can(session, 'hr', 'read') ? (
          <MyWorkCard
            approval={can(session, 'approval', 'read')}
            tasks={can(session, 'hr', 'read')}
          />
        ) : null}
      </div>

      {can(session, 'sales', 'read') ? (
        <>
          <SalesScheduleCard />
          <LowStockCard />
        </>
      ) : null}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>개발 로드맵</CardTitle>
          <CardDescription>메뉴는 단계별로 열립니다.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {MODULES.map((m) => (
              <li
                key={m.key}
                className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"
              >
                <span>{m.label}</span>
                <Badge variant={m.available ? 'success' : 'muted'}>
                  {m.available ? '사용 가능' : `${m.phase} 예정`}
                </Badge>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </>
  );
}
