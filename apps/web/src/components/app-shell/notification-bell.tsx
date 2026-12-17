'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellRing } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';

export const NOTIFICATIONS_KEY = ['notifications'];

interface Notice {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  createdAt: string;
}

function urlBase64ToUint8Array(base64: string) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** 이 브라우저에서 웹 푸시를 받는다(서비스워커 등록 → 구독 → 서버에 저장) */
async function enablePush(publicKey: string) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('이 브라우저는 푸시 알림을 지원하지 않습니다.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('알림 권한을 허용해 주세요.');
  const reg = await navigator.serviceWorker.register('/sw.js');
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }));
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await apiFetch('/notifications/push-subscriptions', { method: 'POST', json });
}

const ago = (iso: string) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  if (min < 60 * 24) return `${Math.round(min / 60)}시간 전`;
  return iso.slice(0, 10);
};

/** 상단 알림 종(P5-07): 안 읽은 수, 최근 알림, 모두 읽음, 이 브라우저 푸시 받기 */
export function NotificationBell() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const unread = useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'unread'],
    queryFn: () => apiFetch<{ unread: number }>('/notifications/unread-count'),
    refetchInterval: 30_000,
  });
  const list = useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'list'],
    queryFn: () => apiFetch<Notice[]>('/notifications'),
  });
  const pushKey = useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'push-key'],
    queryFn: () => apiFetch<{ publicKey: string | null }>('/notifications/push-key'),
    staleTime: Infinity,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
  const read = useMutation({
    mutationFn: (n: Notice) =>
      n.read ? Promise.resolve(null) : apiFetch(`/notifications/${n.id}/read`, { method: 'POST' }),
    onSuccess: (_r, n) => {
      void refresh();
      if (n.link) router.push(n.link);
    },
  });
  const readAll = useMutation({
    mutationFn: () => apiFetch('/notifications/read-all', { method: 'POST' }),
    onSuccess: () => refresh(),
  });
  const push = useMutation({
    mutationFn: () => enablePush(pushKey.data!.publicKey!),
    onSuccess: () => toast.success('이 브라우저에서 푸시 알림을 받습니다.'),
    onError: (e) => toast.error(e instanceof Error ? e.message : '푸시를 켜지 못했습니다.'),
  });
  const count = unread.data?.unread ?? 0;
  return (
    <DropdownMenu onOpenChange={(open) => open && void list.refetch()}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={count ? `알림 ${count}건` : '알림'}
        >
          {count ? <BellRing /> : <Bell />}
          {count ? (
            <span className="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-4 text-white">
              {count > 99 ? '99+' : count}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel className="flex items-center justify-between">
          알림
          {count ? (
            <button
              type="button"
              className="text-xs font-normal text-primary hover:underline"
              onClick={() => readAll.mutate()}
            >
              모두 읽음
            </button>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <div className="max-h-96 overflow-y-auto" aria-label="알림 목록">
          {list.data?.slice(0, 15).map((n) => (
            <DropdownMenuItem
              key={n.id}
              onSelect={() => read.mutate(n)}
              className={cn('grid gap-0.5', !n.read && 'bg-primary-soft/40')}
            >
              <span className={cn('text-sm', !n.read && 'font-semibold')}>{n.title}</span>
              {n.body ? <span className="text-xs text-muted-foreground">{n.body}</span> : null}
              <span className="text-[11px] text-muted-foreground">{ago(n.createdAt)}</span>
            </DropdownMenuItem>
          ))}
          {list.data && list.data.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">알림이 없습니다.</p>
          ) : null}
        </div>
        {pushKey.data?.publicKey ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => push.mutate()}>
              이 브라우저에서 푸시 알림 받기
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 사이드 메뉴의 결재 대기 건수 */
export function ApprovalPendingBadge() {
  const counts = useQuery({
    queryKey: ['approval', 'counts'],
    queryFn: () => apiFetch<{ pending: number; ccUnread: number }>('/approval/inbox/counts'),
    refetchInterval: 30_000,
  });
  const n = counts.data?.pending ?? 0;
  return n ? (
    <span
      aria-label={`결재 대기 ${n}건`}
      className="ml-auto rounded-full bg-danger px-1.5 text-[11px] font-semibold leading-5 text-white"
    >
      {n}
    </span>
  ) : null;
}
