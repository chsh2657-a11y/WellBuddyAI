import type { BoardKind, CalendarScope, TaskPriority, TaskStatus } from '@wellbuddy/shared';
import type { AttachedFile } from '@/app/(app)/accounting/journals/_components/types';

export const BOARDS_KEY = ['groupware', 'boards'];
export const POSTS_KEY = ['groupware', 'posts'];
export const CALENDAR_KEY = ['groupware', 'calendar'];
export const TASKS_KEY = ['groupware', 'tasks'];

export interface Board {
  id: string;
  code: string | null;
  name: string;
  kind: BoardKind;
  sortOrder: number;
  isActive: boolean;
  postCount: number;
  canWrite: boolean;
}

export interface PostRow {
  id: string;
  boardId: string;
  boardName: string;
  boardKind: BoardKind;
  title: string;
  pinned: boolean;
  author: string | null;
  createdAt: string;
  commentCount: number;
  readCount: number;
  read: boolean;
  attachmentCount: number;
}

export interface Post {
  id: string;
  boardId: string;
  boardName: string;
  boardKind: BoardKind;
  title: string;
  body: string;
  pinned: boolean;
  author: string | null;
  createdAt: string;
  updatedAt: string;
  readCount: number;
  attachments: AttachedFile[];
  comments: {
    id: string;
    author: string | null;
    body: string;
    createdAt: string;
    canDelete: boolean;
  }[];
  my: { canEdit: boolean; canDelete: boolean; canPin: boolean };
}

export interface CalendarItem {
  id: string;
  source: 'event' | 'leave' | 'sales';
  title: string;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  scope: CalendarScope;
  departmentId: string | null;
  departmentName: string | null;
  location: string | null;
  memo: string | null;
  owner: string | null;
  link: string | null;
  canEdit: boolean;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  position: string | null;
  title: string | null;
  department: string | null;
}

export interface TaskRow {
  id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  overdue: boolean;
  assignee: { id: string; name: string; department: string | null } | null;
  requester: { id: string; name: string; department: string | null } | null;
  commentCount: number;
  completedAt: string | null;
  createdAt: string;
  my: { canEdit: boolean; canChangeStatus: boolean; canDelete: boolean };
}

export interface Task extends TaskRow {
  description: string | null;
  comments: { id: string; author: string | null; body: string; createdAt: string }[];
}

/** 2026-12-17T01:02:03Z → 12-17 10:02(한국 시간) */
export function shortDateTime(iso: string) {
  const parts = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

export const TEXTAREA_CLASS = 'rounded-md border bg-surface p-3 text-sm';
