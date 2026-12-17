import { BOARD_KINDS, CALENDAR_SCOPES, TASK_PRIORITIES, TASK_STATUSES } from '@wellbuddy/shared';
import { z } from 'zod';

export const PersonSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  position: z.string().nullable(),
  title: z.string().nullable(),
  department: z.string().nullable(),
});

export const BoardSchema = z.object({
  id: z.uuid(),
  code: z.string().nullable(),
  name: z.string(),
  kind: z.enum(BOARD_KINDS),
  sortOrder: z.number(),
  isActive: z.boolean(),
  postCount: z.number(),
  /** 내가 이 게시판에 글을 쓸 수 있는지 */
  canWrite: z.boolean(),
});

export const PostRowSchema = z.object({
  id: z.uuid(),
  boardId: z.uuid(),
  boardName: z.string(),
  boardKind: z.enum(BOARD_KINDS),
  title: z.string(),
  pinned: z.boolean(),
  author: z.string().nullable(),
  createdAt: z.string(),
  commentCount: z.number(),
  readCount: z.number(),
  /** 내가 읽었는지 */
  read: z.boolean(),
  attachmentCount: z.number(),
});

export const PostSchema = z.object({
  id: z.uuid(),
  boardId: z.uuid(),
  boardName: z.string(),
  boardKind: z.enum(BOARD_KINDS),
  title: z.string(),
  body: z.string(),
  pinned: z.boolean(),
  author: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  readCount: z.number(),
  attachments: z.array(
    z.object({
      id: z.uuid(),
      filename: z.string(),
      mimeType: z.string(),
      sizeBytes: z.number(),
    }),
  ),
  comments: z.array(
    z.object({
      id: z.uuid(),
      author: z.string().nullable(),
      body: z.string(),
      createdAt: z.string(),
      canDelete: z.boolean(),
    }),
  ),
  my: z.object({ canEdit: z.boolean(), canDelete: z.boolean(), canPin: z.boolean() }),
});

export const CalendarItemSchema = z.object({
  id: z.uuid(),
  /** event: 등록한 일정, leave: 승인된 휴가, sales: 영업 다음 할 일 */
  source: z.enum(['event', 'leave', 'sales']),
  title: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  scope: z.enum(CALENDAR_SCOPES),
  departmentId: z.uuid().nullable(),
  departmentName: z.string().nullable(),
  location: z.string().nullable(),
  memo: z.string().nullable(),
  owner: z.string().nullable(),
  link: z.string().nullable(),
  canEdit: z.boolean(),
});

const TaskPersonSchema = z
  .object({ id: z.uuid(), name: z.string(), department: z.string().nullable() })
  .nullable();

export const TaskRowSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  dueDate: z.string().nullable(),
  /** 마감이 지났는데 완료 전 */
  overdue: z.boolean(),
  assignee: TaskPersonSchema,
  requester: TaskPersonSchema,
  commentCount: z.number(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  my: z.object({
    canEdit: z.boolean(),
    canChangeStatus: z.boolean(),
    canDelete: z.boolean(),
  }),
});

export const TaskSchema = TaskRowSchema.extend({
  description: z.string().nullable(),
  comments: z.array(
    z.object({
      id: z.uuid(),
      author: z.string().nullable(),
      body: z.string(),
      createdAt: z.string(),
    }),
  ),
});
