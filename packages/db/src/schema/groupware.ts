import type { BoardKind, CalendarScope, TaskPriority, TaskStatus } from '@wellbuddy/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './_columns.js';
import { tenantIsolationPolicy } from './_rls.js';
import { departments } from './accounting-master.js';
import { users } from './auth.js';
import { companies } from './companies.js';
import { fileObjects } from './system.js';

const companyRef = () =>
  uuid()
    .notNull()
    .references(() => companies.id, { onDelete: 'cascade' });

// ── 게시판(P5-11) ────────────────────────────────────────

/** 게시판. 기본 게시판(공지사항·자유게시판)은 code 로 한 번만 만든다 */
export const boards = pgTable(
  'boards',
  {
    id: id(),
    companyId: companyRef(),
    /** 기본 게시판 표시(notice·free), 사용자가 만든 게시판은 null */
    code: text(),
    name: text().notNull(),
    kind: text().$type<BoardKind>().notNull().default('general'),
    sortOrder: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('boards_name_uq').on(t.companyId, t.name),
    uniqueIndex('boards_code_uq')
      .on(t.companyId, t.code)
      .where(sql`code is not null`),
    check('boards_kind_ck', sql`kind in ('notice', 'general')`),
    tenantIsolationPolicy(),
  ],
);

export const posts = pgTable(
  'posts',
  {
    id: id(),
    companyId: companyRef(),
    boardId: uuid()
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    authorUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    title: text().notNull(),
    body: text().notNull(),
    pinned: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('posts_board_idx').on(t.boardId, t.pinned, t.createdAt), tenantIsolationPolicy()],
);

export const postAttachments = pgTable(
  'post_attachments',
  {
    id: id(),
    companyId: companyRef(),
    postId: uuid()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    fileId: uuid()
      .notNull()
      .references(() => fileObjects.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('post_attachments_post_file_uq').on(t.postId, t.fileId),
    tenantIsolationPolicy(),
  ],
);

export const postComments = pgTable(
  'post_comments',
  {
    id: id(),
    companyId: companyRef(),
    postId: uuid()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    authorUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    body: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('post_comments_post_idx').on(t.postId, t.createdAt), tenantIsolationPolicy()],
);

/** 읽음 표시(사람마다 한 번) → 읽은 사람 수 */
export const postReads = pgTable(
  'post_reads',
  {
    id: id(),
    companyId: companyRef(),
    postId: uuid()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    readAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('post_reads_post_user_uq').on(t.postId, t.userId), tenantIsolationPolicy()],
);

// ── 일정(P5-12) ──────────────────────────────────────────

/** 일정. 시각을 비우면 종일. 날짜·시각은 한국 시간 그대로 둔다 */
export const calendarEvents = pgTable(
  'calendar_events',
  {
    id: id(),
    companyId: companyRef(),
    title: text().notNull(),
    startDate: date().notNull(),
    endDate: date().notNull(),
    startTime: text(),
    endTime: text(),
    scope: text().$type<CalendarScope>().notNull(),
    departmentId: uuid().references(() => departments.id, { onDelete: 'cascade' }),
    location: text(),
    memo: text(),
    ownerUserId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('calendar_events_range_idx').on(t.companyId, t.startDate, t.endDate),
    check('calendar_events_scope_ck', sql`scope in ('company', 'department', 'personal')`),
    check('calendar_events_range_ck', sql`start_date <= end_date`),
    check(
      'calendar_events_department_ck',
      sql`(scope = 'department') = (department_id is not null)`,
    ),
    tenantIsolationPolicy(),
  ],
);

// ── 업무관리(P5-13) ──────────────────────────────────────

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    companyId: companyRef(),
    title: text().notNull(),
    description: text(),
    assigneeUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    requesterUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    dueDate: date(),
    status: text().$type<TaskStatus>().notNull().default('todo'),
    priority: text().$type<TaskPriority>().notNull().default('normal'),
    completedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('tasks_assignee_idx').on(t.companyId, t.assigneeUserId, t.status),
    index('tasks_requester_idx').on(t.companyId, t.requesterUserId, t.status),
    check('tasks_status_ck', sql`status in ('todo', 'doing', 'done')`),
    check('tasks_priority_ck', sql`priority in ('low', 'normal', 'high')`),
    tenantIsolationPolicy(),
  ],
);

export const taskComments = pgTable(
  'task_comments',
  {
    id: id(),
    companyId: companyRef(),
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    authorUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    body: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('task_comments_task_idx').on(t.taskId, t.createdAt), tenantIsolationPolicy()],
);
