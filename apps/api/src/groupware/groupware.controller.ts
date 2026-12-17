import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type BoardInput,
  BoardInputSchema,
  type BoardUpdateInput,
  BoardUpdateSchema,
  type CalendarEventInput,
  CalendarEventInputSchema,
  type CalendarQuery,
  CalendarQuerySchema,
  type CommentInput,
  CommentInputSchema,
  type PostInput,
  PostInputSchema,
  type PostListQuery,
  PostListQuerySchema,
  type PostUpdateInput,
  PostUpdateSchema,
  type TaskInput,
  TaskInputSchema,
  type TaskListQuery,
  TaskListQuerySchema,
  type TaskUpdateInput,
  TaskUpdateSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import { BoardsService } from './boards.service.js';
import { CalendarService } from './calendar.service.js';
import {
  BoardSchema,
  CalendarItemSchema,
  PersonSchema,
  PostRowSchema,
  PostSchema,
  TaskRowSchema,
  TaskSchema,
} from './groupware.schemas.js';
import { TasksService } from './tasks.service.js';

const IdSchema = z.object({ id: z.uuid() });

/**
 * 그룹웨어(P5-11·12·13): 게시판·일정·업무관리.
 * 구성원 누구나(인사·그룹웨어 조회 권한) 쓰고, 공지·회사 일정·게시판 관리는 인사 관리(변경) 권한.
 */
@ApiTags('groupware')
@Controller('groupware')
export class GroupwareController {
  constructor(
    private readonly boards: BoardsService,
    private readonly calendar: CalendarService,
    private readonly tasks: TasksService,
  ) {}

  // ── 게시판 ───────────────────────────────────────────

  @RequirePermission('hr', 'read')
  @Get('boards')
  @ZodResponse(z.array(BoardSchema), {
    description: '게시판 목록(처음 부르면 공지사항·자유게시판을 만든다)',
  })
  listBoards() {
    return this.boards.listBoards();
  }

  @RequirePermission('hr', 'write')
  @Post('boards')
  @ZodResponse(z.array(BoardSchema), { status: 201, description: '게시판 추가 → 전체 목록' })
  createBoard(@ZodBody(BoardInputSchema) body: BoardInput) {
    return this.boards.createBoard(body);
  }

  @RequirePermission('hr', 'write')
  @Patch('boards/:id')
  @ZodResponse(z.array(BoardSchema), {
    description: '게시판 수정(이름·종류·순서·사용) → 전체 목록',
  })
  updateBoard(@UuidParam('id') id: string, @ZodBody(BoardUpdateSchema) body: BoardUpdateInput) {
    return this.boards.updateBoard(id, body);
  }

  @RequirePermission('hr', 'read')
  @Get('posts')
  @ZodResponse(z.array(PostRowSchema), {
    description: '글 목록(상단 고정 먼저, 최신순). kind=notice 면 공지 게시판 글만',
  })
  listPosts(@ZodQuery(PostListQuerySchema) query: PostListQuery) {
    return this.boards.listPosts(query);
  }

  @RequirePermission('hr', 'read')
  @Post('posts')
  @ZodResponse(PostSchema, {
    status: 201,
    description: '글쓰기(공지 게시판·상단 고정은 인사 관리 권한)',
  })
  createPost(@ZodBody(PostInputSchema) body: PostInput) {
    return this.boards.createPost(body);
  }

  @RequirePermission('hr', 'read')
  @Get('posts/:id')
  @ZodResponse(PostSchema, { description: '글 보기(읽음 표시)' })
  getPost(@UuidParam('id') id: string) {
    return this.boards.getPost(id);
  }

  @RequirePermission('hr', 'read')
  @Patch('posts/:id')
  @ZodResponse(PostSchema, { description: '글 고치기(쓴 사람)' })
  updatePost(@UuidParam('id') id: string, @ZodBody(PostUpdateSchema) body: PostUpdateInput) {
    return this.boards.updatePost(id, body);
  }

  @RequirePermission('hr', 'read')
  @Delete('posts/:id')
  @HttpCode(204)
  removePost(@UuidParam('id') id: string) {
    return this.boards.removePost(id);
  }

  @RequirePermission('hr', 'read')
  @Post('posts/:id/comments')
  @ZodResponse(PostSchema, { status: 201, description: '댓글 달기(글쓴이에게 알림)' })
  addComment(@UuidParam('id') id: string, @ZodBody(CommentInputSchema) body: CommentInput) {
    return this.boards.addComment(id, body);
  }

  @RequirePermission('hr', 'read')
  @Delete('comments/:id')
  @HttpCode(204)
  removeComment(@UuidParam('id') id: string) {
    return this.boards.removeComment(id);
  }

  // ── 일정 ─────────────────────────────────────────────

  @RequirePermission('hr', 'read')
  @Get('calendar')
  @ZodResponse(z.array(CalendarItemSchema), {
    description: '기간의 일정: 회사·부서·내 일정 + 승인된 휴가 (+ sales=true 면 영업 일정)',
  })
  listCalendar(@ZodQuery(CalendarQuerySchema) query: CalendarQuery) {
    return this.calendar.list(query);
  }

  @RequirePermission('hr', 'read')
  @Post('events')
  @ZodResponse(IdSchema, { status: 201, description: '일정 등록' })
  createEvent(@ZodBody(CalendarEventInputSchema) body: CalendarEventInput) {
    return this.calendar.create(body);
  }

  @RequirePermission('hr', 'read')
  @Patch('events/:id')
  @ZodResponse(IdSchema, { description: '일정 고치기(전체 내용)' })
  updateEvent(
    @UuidParam('id') id: string,
    @ZodBody(CalendarEventInputSchema) body: CalendarEventInput,
  ) {
    return this.calendar.update(id, body);
  }

  @RequirePermission('hr', 'read')
  @Delete('events/:id')
  @HttpCode(204)
  removeEvent(@UuidParam('id') id: string) {
    return this.calendar.remove(id);
  }

  // ── 업무관리 ─────────────────────────────────────────

  @RequirePermission('hr', 'read')
  @Get('people')
  @ZodResponse(z.array(PersonSchema), { description: '업무를 맡길 수 있는 구성원(이름순)' })
  people() {
    return this.tasks.people();
  }

  @RequirePermission('hr', 'read')
  @Get('tasks')
  @ZodResponse(z.array(TaskRowSchema), {
    description: '업무 목록: 내 업무·요청한 업무·전체(인사 관리). 마감 → 우선순위 순',
  })
  listTasks(@ZodQuery(TaskListQuerySchema) query: TaskListQuery) {
    return this.tasks.list(query);
  }

  @RequirePermission('hr', 'read')
  @Post('tasks')
  @ZodResponse(TaskSchema, { status: 201, description: '업무 맡기기(담당자에게 알림)' })
  createTask(@ZodBody(TaskInputSchema) body: TaskInput) {
    return this.tasks.create(body);
  }

  @RequirePermission('hr', 'read')
  @Get('tasks/:id')
  @ZodResponse(TaskSchema, { description: '업무 보기(요청자·담당자·인사 관리)' })
  getTask(@UuidParam('id') id: string) {
    return this.tasks.get(id);
  }

  @RequirePermission('hr', 'read')
  @Patch('tasks/:id')
  @ZodResponse(TaskSchema, {
    description: '업무 고치기: 내용·담당자·마감은 요청자, 상태는 담당자·요청자(상대에게 알림)',
  })
  updateTask(@UuidParam('id') id: string, @ZodBody(TaskUpdateSchema) body: TaskUpdateInput) {
    return this.tasks.update(id, body);
  }

  @RequirePermission('hr', 'read')
  @Delete('tasks/:id')
  @HttpCode(204)
  removeTask(@UuidParam('id') id: string) {
    return this.tasks.remove(id);
  }

  @RequirePermission('hr', 'read')
  @Post('tasks/:id/comments')
  @ZodResponse(TaskSchema, { status: 201, description: '업무 댓글(상대에게 알림)' })
  addTaskComment(@UuidParam('id') id: string, @ZodBody(CommentInputSchema) body: CommentInput) {
    return this.tasks.addComment(id, body);
  }
}
