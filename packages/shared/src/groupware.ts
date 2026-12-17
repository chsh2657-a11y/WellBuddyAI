import { z } from 'zod';
import { IsoDateSchema } from './journal.js';

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullish());
const optionalUuid = z.preprocess(emptyToNull, z.uuid().nullish());

// ── 게시판(P5-11) ────────────────────────────────────────

/** 공지(인사 관리 권한자만 글쓰기) · 일반(누구나) */
export const BOARD_KINDS = ['notice', 'general'] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];
export const BOARD_KIND_LABELS: Record<BoardKind, string> = {
  notice: '공지(관리자만 글쓰기)',
  general: '일반(누구나 글쓰기)',
};

export const BoardInputSchema = z.object({
  name: z.string().trim().min(1, { error: '게시판 이름을 입력해 주세요.' }).max(50),
  kind: z.enum(BOARD_KINDS).default('general'),
  sortOrder: z.number().int().min(0).max(999).default(0),
});
export type BoardInput = z.infer<typeof BoardInputSchema>;
export const BoardUpdateSchema = z.object({
  name: z.string().trim().min(1, { error: '게시판 이름을 입력해 주세요.' }).max(50).optional(),
  kind: z.enum(BOARD_KINDS).optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
  isActive: z.boolean().optional(),
});
export type BoardUpdateInput = z.infer<typeof BoardUpdateSchema>;

const PostFields = {
  title: z.string().trim().min(1, { error: '제목을 입력해 주세요.' }).max(200),
  body: z.string().trim().min(1, { error: '내용을 입력해 주세요.' }).max(20_000),
  attachmentIds: z.array(z.uuid()).max(10, { error: '첨부는 10개까지입니다.' }),
};
export const PostInputSchema = z.object({
  boardId: z.uuid({ error: '게시판을 선택해 주세요.' }),
  title: PostFields.title,
  body: PostFields.body,
  /** 상단 고정(인사 관리 권한) */
  pinned: z.boolean().default(false),
  attachmentIds: PostFields.attachmentIds.optional(),
});
export type PostInput = z.infer<typeof PostInputSchema>;
export const PostUpdateSchema = z.object({
  title: PostFields.title.optional(),
  body: PostFields.body.optional(),
  pinned: z.boolean().optional(),
  /** 보내면 첨부를 이 목록으로 바꾼다 */
  attachmentIds: PostFields.attachmentIds.optional(),
});
export type PostUpdateInput = z.infer<typeof PostUpdateSchema>;

export const PostListQuerySchema = z.object({
  boardId: z.uuid().optional(),
  /** 공지 게시판 글만(대시보드 공지) */
  kind: z.enum(BOARD_KINDS).optional(),
  q: z.string().trim().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type PostListQuery = z.infer<typeof PostListQuerySchema>;

export const CommentInputSchema = z.object({
  body: z.string().trim().min(1, { error: '댓글을 입력해 주세요.' }).max(2_000),
});
export type CommentInput = z.infer<typeof CommentInputSchema>;

// ── 일정(P5-12) ──────────────────────────────────────────

/** 회사(인사 관리 권한) · 부서(그 부서 사람·인사 관리) · 개인(나만 보임) */
export const CALENDAR_SCOPES = ['company', 'department', 'personal'] as const;
export type CalendarScope = (typeof CALENDAR_SCOPES)[number];
export const CALENDAR_SCOPE_LABELS: Record<CalendarScope, string> = {
  company: '회사',
  department: '부서',
  personal: '개인',
};

const TimeSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: '시각은 HH:MM 형식입니다.' })
    .nullish(),
);

const CalendarEventFields = z.object({
  title: z.string().trim().min(1, { error: '제목을 입력해 주세요.' }).max(100),
  startDate: IsoDateSchema,
  endDate: IsoDateSchema,
  /** 비우면 종일 */
  startTime: TimeSchema,
  endTime: TimeSchema,
  scope: z.enum(CALENDAR_SCOPES).default('personal'),
  departmentId: optionalUuid,
  location: optionalText(100),
  memo: optionalText(1_000),
});
const eventRefinements = <T extends z.ZodType<z.infer<typeof CalendarEventFields>>>(schema: T) =>
  schema
    .refine((v) => v.startDate <= v.endDate, {
      error: '종료일이 시작일보다 빠릅니다.',
      path: ['endDate'],
    })
    .refine((v) => !v.startTime === !v.endTime, {
      error: '시작·종료 시각을 함께 넣거나 둘 다 비워 주세요(종일).',
      path: ['endTime'],
    })
    .refine(
      (v) =>
        !v.startTime ||
        v.startDate < v.endDate ||
        (v.endTime !== null && v.endTime !== undefined && v.startTime <= v.endTime),
      { error: '종료 시각이 시작 시각보다 빠릅니다.', path: ['endTime'] },
    )
    .refine((v) => v.scope !== 'department' || !!v.departmentId, {
      error: '부서 일정은 부서를 골라 주세요.',
      path: ['departmentId'],
    });
export const CalendarEventInputSchema = eventRefinements(CalendarEventFields);
export type CalendarEventInput = z.infer<typeof CalendarEventInputSchema>;

export const CalendarQuerySchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    /** 영업 일정(다음 할 일)도 겹쳐 본다(영업 권한) */
    sales: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .refine((v) => v.from <= v.to, { error: '기간을 확인해 주세요.', path: ['to'] })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 62 * 86_400_000, {
    error: '일정은 두 달까지 한 번에 볼 수 있습니다.',
    path: ['to'],
  });
export type CalendarQuery = z.infer<typeof CalendarQuerySchema>;

// ── 업무관리(P5-13) ──────────────────────────────────────

export const TASK_STATUSES = ['todo', 'doing', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: '할 일',
  doing: '진행 중',
  done: '완료',
};
export const TASK_PRIORITIES = ['low', 'normal', 'high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: '낮음',
  normal: '보통',
  high: '높음',
};

const dueDate = z.preprocess(emptyToNull, IsoDateSchema.nullish());
export const TaskInputSchema = z.object({
  title: z.string().trim().min(1, { error: '업무 제목을 입력해 주세요.' }).max(200),
  description: optionalText(5_000),
  /** 담당자(회사 구성원) */
  assigneeUserId: z.uuid({ error: '담당자를 골라 주세요.' }),
  dueDate,
  priority: z.enum(TASK_PRIORITIES).default('normal'),
});
export type TaskInput = z.infer<typeof TaskInputSchema>;
export const TaskUpdateSchema = z.object({
  title: z.string().trim().min(1, { error: '업무 제목을 입력해 주세요.' }).max(200).optional(),
  description: optionalText(5_000),
  assigneeUserId: z.uuid().optional(),
  dueDate,
  priority: z.enum(TASK_PRIORITIES).optional(),
  status: z.enum(TASK_STATUSES).optional(),
});
export type TaskUpdateInput = z.infer<typeof TaskUpdateSchema>;

/** 내 업무(담당) · 요청한 업무 · 전체(인사 관리 권한) */
export const TASK_BOXES = ['mine', 'requested', 'all'] as const;
export type TaskBox = (typeof TASK_BOXES)[number];
export const TASK_BOX_LABELS: Record<TaskBox, string> = {
  mine: '내 업무',
  requested: '요청한 업무',
  all: '전체 업무',
};
export const TaskListQuerySchema = z.object({
  box: z.enum(TASK_BOXES).default('mine'),
  q: z.string().trim().max(50).optional(),
});
export type TaskListQuery = z.infer<typeof TaskListQuerySchema>;
