import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, todayInKorea } from '@wellbuddy/accounting-core';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

const today = todayInKorea();
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

interface Board {
  id: string;
  code: string | null;
  name: string;
  kind: string;
  canWrite: boolean;
}
interface PostRow {
  id: string;
  title: string;
  pinned: boolean;
  readCount: number;
  read: boolean;
  commentCount: number;
  attachmentCount: number;
}
interface CalendarItem {
  id: string;
  source: string;
  title: string;
  scope: string;
  canEdit: boolean;
}
interface Task {
  id: string;
  title: string;
  status: string;
  overdue: boolean;
  completedAt: string | null;
  assignee: { name: string } | null;
  requester: { name: string } | null;
  my: { canEdit: boolean; canChangeStatus: boolean; canDelete: boolean };
  comments?: { author: string; body: string }[];
}

/**
 * P5-11 게시판 · P5-12 일정 · P5-13 업무관리
 * 대표(인사 관리), 영업팀(팀장 박팀장·이사원), 회계팀 정대리, 다른 회사
 */
describe('게시판·일정·업무관리(P5-11·12·13)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let other: Agent;
  let lead: Agent;
  let staff: Agent;
  let jung: Agent;
  const user: Record<string, string> = {};
  let sales: string;
  let accounting: string;
  let boards: Board[];

  const board = (code: string) => boards.find((b) => b.code === code)!;
  const posts = async (agent: Agent, query: object = {}) =>
    (await agent.get('/api/groupware/posts').query(query).expect(200)).body as PostRow[];
  const notices = async (agent: Agent) =>
    (await agent.get('/api/notifications').expect(200)).body as {
      kind: string;
      title: string;
      body: string | null;
      link: string | null;
    }[];
  const calendar = async (agent: Agent, from: string, to: string, extra: object = {}) =>
    (
      await agent
        .get('/api/groupware/calendar')
        .query({ from, to, ...extra })
        .expect(200)
    ).body as CalendarItem[];
  const tasks = async (agent: Agent, box: string) =>
    (await agent.get('/api/groupware/tasks').query({ box }).expect(200)).body as Task[];

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@gw.local', '바른가구'));
    ({ agent: other } = await ownerWithCompany(app, 'other@gw.local', '다른회사'));
    lead = await inviteAndJoin(app, owner, 'park@gw.local', 'approver');
    staff = await inviteAndJoin(app, owner, 'lee@gw.local', 'employee');
    jung = await inviteAndJoin(app, owner, 'jung@gw.local', 'employee');
    for (const m of (await owner.get('/api/hr/members').expect(200)).body as {
      userId: string;
      email: string;
    }[]) {
      user[m.email.split('@')[0]!] = m.userId;
    }
    user.other = (
      (await other.get('/api/auth/me').expect(200)).body as { user: { id: string } }
    ).user.id;
    const dept = async (name: string) =>
      (await owner.post('/api/hr/departments').send({ name }).expect(201)).body.id as string;
    sales = await dept('영업팀');
    accounting = await dept('회계팀');
    const hire = async (name: string, key: string, departmentId?: string) =>
      (
        await owner
          .post('/api/hr/employees')
          .send({ name, hireDate: '2025-01-02', userId: user[key], departmentId })
          .expect(201)
      ).body.id as string;
    await hire('김대표', 'owner');
    const park = await hire('박팀장', 'park', sales);
    await hire('이사원', 'lee', sales);
    await hire('정대리', 'jung', accounting);
    await owner.patch(`/api/hr/departments/${sales}`).send({ headEmployeeId: park }).expect(200);
    boards = (await staff.get('/api/groupware/boards').expect(200)).body;
  });

  afterAll(async () => {
    await app.close();
  });

  it('게시판: 기본 게시판, 공지는 관리자만·자유게시판은 누구나, 상단 고정·첨부·읽음 수', async () => {
    expect(boards.map((b) => [b.code, b.name, b.kind, b.canWrite])).toEqual([
      ['notice', '공지사항', 'notice', false],
      ['free', '자유게시판', 'general', true],
    ]);
    // 직원은 공지를 쓸 수 없고, 상단 고정도 못 한다
    const denied = await staff
      .post('/api/groupware/posts')
      .send({ boardId: board('notice').id, title: '공지?', body: '...' })
      .expect(403);
    expect(denied.body.code).toBe('BOARD_READ_ONLY');
    expect(
      (
        await staff
          .post('/api/groupware/posts')
          .send({ boardId: board('free').id, title: '고정?', body: '...', pinned: true })
          .expect(403)
      ).body.code,
    ).toBe('PIN_FORBIDDEN');

    const file = (await owner.post('/api/files').attach('file', PNG, 'holiday.png').expect(201))
      .body as { id: string };
    const notice = (
      await owner
        .post('/api/groupware/posts')
        .send({
          boardId: board('notice').id,
          title: '연말 휴무 안내',
          body: '12월 31일은 휴무입니다.',
          pinned: true,
          attachmentIds: [file.id],
        })
        .expect(201)
    ).body;
    expect(notice).toMatchObject({ pinned: true, author: '김대표', readCount: 1 });
    expect(notice.attachments.map((a: { filename: string }) => a.filename)).toEqual([
      'holiday.png',
    ]);
    const older = (
      await owner
        .post('/api/groupware/posts')
        .send({ boardId: board('notice').id, title: '주차 안내', body: '지하 2층' })
        .expect(201)
    ).body;
    const chat = (
      await staff
        .post('/api/groupware/posts')
        .send({ boardId: board('free').id, title: '점심 추천', body: '근처 국밥집 어때요?' })
        .expect(201)
    ).body;

    // 공지만(대시보드): 상단 고정이 먼저
    expect((await posts(staff, { kind: 'notice' })).map((p) => p.title)).toEqual([
      '연말 휴무 안내',
      '주차 안내',
    ]);
    expect(await posts(staff)).toHaveLength(3);
    // 읽음: 사람마다 한 번만 센다
    expect((await posts(staff, { kind: 'notice' }))[0]).toMatchObject({
      read: false,
      readCount: 1,
      attachmentCount: 1,
    });
    await staff.get(`/api/groupware/posts/${notice.id}`).expect(200);
    await staff.get(`/api/groupware/posts/${notice.id}`).expect(200);
    await lead.get(`/api/groupware/posts/${notice.id}`).expect(200);
    expect((await posts(staff, { kind: 'notice' }))[0]).toMatchObject({ read: true, readCount: 3 });
    // 검색
    expect((await posts(staff, { q: '국밥' })).map((p) => p.id)).toEqual([chat.id]);
    // 다른 회사는 볼 수 없다
    await other.get(`/api/groupware/posts/${notice.id}`).expect(404);
    expect((await posts(other)).map((p) => p.id)).not.toContain(older.id);
  });

  it('게시판: 댓글(글쓴이에게 알림), 고치기·지우기 권한, 게시판 관리', async () => {
    const chat = (await posts(staff, { q: '국밥' }))[0]!;
    const withComment = (
      await lead
        .post(`/api/groupware/posts/${chat.id}/comments`)
        .send({ body: '좋아요, 12시에 가요' })
        .expect(201)
    ).body;
    expect(withComment.comments).toEqual([
      expect.objectContaining({ author: '박팀장', body: '좋아요, 12시에 가요', canDelete: true }),
    ]);
    expect((await notices(staff))[0]).toMatchObject({
      kind: 'post.comment',
      title: '새 댓글: 점심 추천',
      body: '박팀장: 좋아요, 12시에 가요',
      link: `/hr/boards/posts/${chat.id}`,
    });
    // 남의 댓글은 지울 수 없다(관리자는 가능)
    const commentId = withComment.comments[0].id as string;
    await staff.delete(`/api/groupware/comments/${commentId}`).expect(403);
    await lead.delete(`/api/groupware/comments/${commentId}`).expect(204);

    // 남의 글은 고칠 수 없고, 관리자는 지울 수 있다
    await lead.patch(`/api/groupware/posts/${chat.id}`).send({ title: '바꿈' }).expect(403);
    const edited = (
      await staff
        .patch(`/api/groupware/posts/${chat.id}`)
        .send({ title: '점심 추천(수정)' })
        .expect(200)
    ).body;
    expect(edited).toMatchObject({ title: '점심 추천(수정)', body: '근처 국밥집 어때요?' });
    await owner.delete(`/api/groupware/posts/${chat.id}`).expect(204);
    await staff.get(`/api/groupware/posts/${chat.id}`).expect(404);

    // 게시판 관리: 인사 관리 권한, 이름 중복, 기본 게시판은 끌 수 없다
    await staff.post('/api/groupware/boards').send({ name: '영업팀 게시판' }).expect(403);
    const list = (
      await owner
        .post('/api/groupware/boards')
        .send({ name: '영업팀 게시판', sortOrder: 20 })
        .expect(201)
    ).body as Board[];
    expect(list.map((b) => b.name)).toEqual(['공지사항', '자유게시판', '영업팀 게시판']);
    expect(
      (await owner.post('/api/groupware/boards').send({ name: '공지사항' }).expect(409)).body.code,
    ).toBe('BOARD_NAME_TAKEN');
    await owner
      .patch(`/api/groupware/boards/${board('notice').id}`)
      .send({ isActive: false })
      .expect(400);
    const team = list.find((b) => b.name === '영업팀 게시판')!;
    await owner.patch(`/api/groupware/boards/${team.id}`).send({ isActive: false }).expect(200);
    // 끈 게시판은 직원에게 보이지 않고 글도 쓸 수 없다
    expect(
      ((await staff.get('/api/groupware/boards').expect(200)).body as Board[]).map((b) => b.name),
    ).toEqual(['공지사항', '자유게시판']);
    await staff
      .post('/api/groupware/posts')
      .send({ boardId: team.id, title: 'x', body: 'y' })
      .expect(403);
  });

  it('일정: 회사·부서·개인 범위와 권한, 기간 겹침, 입력 검사', async () => {
    const event = (agent: Agent, body: object) => agent.post('/api/groupware/events').send(body);
    const day = addDays(today, 3);
    // 회사 일정은 인사 관리 권한자만
    await event(staff, {
      title: '창립기념일',
      startDate: day,
      endDate: day,
      scope: 'company',
    }).expect(403);
    await event(owner, {
      title: '창립기념일',
      startDate: day,
      endDate: day,
      scope: 'company',
    }).expect(201);
    // 부서 일정은 내 부서만
    const weekly = (
      await event(staff, {
        title: '영업팀 주간회의',
        startDate: day,
        endDate: day,
        startTime: '09:00',
        endTime: '10:00',
        scope: 'department',
        departmentId: sales,
        location: '3층 회의실',
      }).expect(201)
    ).body.id as string;
    await event(staff, {
      title: '회계팀 회의',
      startDate: day,
      endDate: day,
      scope: 'department',
      departmentId: accounting,
    }).expect(403);
    // 개인 일정은 나만 본다
    await event(staff, {
      title: '병원',
      startDate: day,
      endDate: day,
      startTime: '14:00',
      endTime: '15:00',
    }).expect(201);
    // 기간 밖 일정
    await event(owner, {
      title: '내년 워크숍',
      startDate: addDays(today, 90),
      endDate: addDays(today, 91),
      scope: 'company',
    }).expect(201);

    const range = [addDays(today, -1), addDays(today, 30)] as const;
    const titles = (items: CalendarItem[]) => items.map((i) => i.title).sort();
    expect(titles(await calendar(staff, ...range))).toEqual([
      '병원',
      '영업팀 주간회의',
      '창립기념일',
    ]);
    expect(titles(await calendar(jung, ...range))).toEqual(['영업팀 주간회의', '창립기념일']);
    // 같은 부서 팀장은 부서 일정을 고칠 수 있고, 다른 부서 사람은 못 한다
    expect((await calendar(lead, ...range)).find((i) => i.id === weekly)?.canEdit).toBe(true);
    expect((await calendar(jung, ...range)).find((i) => i.id === weekly)?.canEdit).toBe(false);
    await jung
      .patch(`/api/groupware/events/${weekly}`)
      .send({
        title: '바꿈',
        startDate: day,
        endDate: day,
        scope: 'department',
        departmentId: sales,
      })
      .expect(403);
    await lead
      .patch(`/api/groupware/events/${weekly}`)
      .send({
        title: '영업팀 주간회의(10시)',
        startDate: day,
        endDate: day,
        startTime: '10:00',
        endTime: '11:00',
        scope: 'department',
        departmentId: sales,
      })
      .expect(200);
    // 남의 개인 일정은 없는 것으로
    const mine = (await calendar(staff, ...range)).find((i) => i.title === '병원')!;
    await owner.delete(`/api/groupware/events/${mine.id}`).expect(404);
    await staff.delete(`/api/groupware/events/${mine.id}`).expect(204);
    // 입력 검사
    const bad = async (body: object) =>
      (
        (await event(staff, { title: 'x', ...body }).expect(400)).body.details as {
          message: string;
        }[]
      )
        .map((d) => d.message)
        .join(' ');
    expect(await bad({ startDate: day, endDate: addDays(day, -1) })).toMatch(/종료일/);
    expect(await bad({ startDate: day, endDate: day, startTime: '09:00' })).toMatch(/함께/);
    expect(
      await bad({ startDate: day, endDate: day, startTime: '11:00', endTime: '10:00' }),
    ).toMatch(/종료 시각/);
    expect(await bad({ startDate: day, endDate: day, scope: 'department' })).toMatch(/부서/);
    await staff
      .get('/api/groupware/calendar')
      .query({ from: today, to: addDays(today, 100) })
      .expect(400);
    // 다른 회사에는 보이지 않는다
    expect(await calendar(other, ...range)).toEqual([]);
  });

  it('일정: 승인된 휴가와 영업 일정(영업 권한)이 겹쳐 보인다', async () => {
    const forms = (await staff.get('/api/approval/forms').expect(200)).body as {
      id: string;
      kind: string;
    }[];
    const leave = (
      await staff
        .post('/api/approval/docs')
        .send({
          formId: forms.find((f) => f.kind === 'leave')!.id,
          title: '연차',
          content: {
            leaveType: 'annual',
            startDate: addDays(today, 5),
            endDate: addDays(today, 6),
            days: 2,
          },
          submit: true,
        })
        .expect(201)
    ).body as { id: string };
    const range = [today, addDays(today, 20)] as const;
    // 결재 전에는 없다
    expect((await calendar(jung, ...range)).filter((i) => i.source === 'leave')).toEqual([]);
    await lead.post(`/api/approval/docs/${leave.id}/approve`).send({}).expect(200);
    expect((await calendar(jung, ...range)).filter((i) => i.source === 'leave')).toEqual([
      expect.objectContaining({
        title: '이사원 연차',
        startDate: addDays(today, 5),
        endDate: addDays(today, 6),
        link: `/approval/docs/${leave.id}`,
        canEdit: false,
      }),
    ]);

    const partner = (
      await owner.post('/api/partners').send({ name: '(주)한빛상사', kind: 'customer' }).expect(201)
    ).body.id as string;
    await owner
      .post(`/api/sales/customers/${partner}/activities`)
      .send({
        activityDate: today,
        kind: 'call',
        subject: '견적 설명',
        nextAction: '수정 견적 회신',
        nextActionDate: addDays(today, 2),
      })
      .expect(201);
    const salesItems = (items: CalendarItem[]) => items.filter((i) => i.source === 'sales');
    expect(salesItems(await calendar(owner, ...range))).toEqual([]);
    expect(salesItems(await calendar(owner, ...range, { sales: 'true' }))).toEqual([
      expect.objectContaining({
        title: '(주)한빛상사 수정 견적 회신',
        link: `/sales/customers/${partner}`,
      }),
    ]);
    // 영업 권한이 없으면 sales=true 여도 빠진다
    expect(salesItems(await calendar(staff, ...range, { sales: 'true' }))).toEqual([]);
  });

  it('업무관리: 맡기기(알림) → 상태 변경(요청자 알림) → 재배정 → 완료, 보는 범위·권한', async () => {
    const created = (
      await lead
        .post('/api/groupware/tasks')
        .send({
          title: '거래처 견적서 정리',
          description: '이번 달 견적서를 폴더별로 정리',
          assigneeUserId: user.lee,
          dueDate: addDays(today, -1),
          priority: 'high',
        })
        .expect(201)
    ).body as Task;
    expect(created).toMatchObject({
      status: 'todo',
      overdue: true,
      assignee: { name: '이사원' },
      requester: { name: '박팀장' },
    });
    expect((await notices(staff))[0]).toMatchObject({
      kind: 'task.assigned',
      title: '새 업무: 거래처 견적서 정리',
      link: `/hr/tasks?open=${created.id}`,
    });
    // 보는 범위: 담당·요청 상자, 전체는 인사 관리만, 관계없는 사람은 못 본다
    expect((await tasks(staff, 'mine')).map((t) => t.id)).toEqual([created.id]);
    expect((await tasks(lead, 'requested')).map((t) => t.id)).toEqual([created.id]);
    expect((await tasks(owner, 'all')).map((t) => t.id)).toEqual([created.id]);
    await staff.get('/api/groupware/tasks').query({ box: 'all' }).expect(403);
    await jung.get(`/api/groupware/tasks/${created.id}`).expect(404);
    await other.get(`/api/groupware/tasks/${created.id}`).expect(404);

    // 담당자는 상태만 바꾼다 → 요청자에게 알림
    expect(
      (
        await staff
          .patch(`/api/groupware/tasks/${created.id}`)
          .send({ title: '제목 바꾸기' })
          .expect(403)
      ).body.code,
    ).toBe('TASK_FORBIDDEN');
    const doing = (
      await staff.patch(`/api/groupware/tasks/${created.id}`).send({ status: 'doing' }).expect(200)
    ).body as Task;
    expect(doing.my).toEqual({ canEdit: false, canChangeStatus: true, canDelete: false });
    expect((await notices(lead))[0]).toMatchObject({
      kind: 'task.status',
      title: '업무 진행 중: 거래처 견적서 정리',
    });
    // 댓글은 상대에게
    await staff
      .post(`/api/groupware/tasks/${created.id}/comments`)
      .send({ body: '절반 정리했습니다' })
      .expect(201);
    expect((await notices(lead))[0]).toMatchObject({
      kind: 'task.comment',
      body: '이사원: 절반 정리했습니다',
    });

    // 요청자가 재배정 → 새 담당자에게 알림, 다른 회사 사람에게는 맡길 수 없다
    expect(
      (
        await lead
          .patch(`/api/groupware/tasks/${created.id}`)
          .send({ assigneeUserId: user.other })
          .expect(400)
      ).body.code,
    ).toBe('USER_NOT_MEMBER');
    await lead
      .patch(`/api/groupware/tasks/${created.id}`)
      .send({ assigneeUserId: user.jung, dueDate: addDays(today, 3) })
      .expect(200);
    expect((await notices(jung))[0]).toMatchObject({ kind: 'task.assigned' });
    expect(await tasks(staff, 'mine')).toEqual([]);
    const done = (
      await jung.patch(`/api/groupware/tasks/${created.id}`).send({ status: 'done' }).expect(200)
    ).body as Task;
    expect(done.overdue).toBe(false);
    expect(done.completedAt).not.toBeNull();
    const detail = (await lead.get(`/api/groupware/tasks/${created.id}`).expect(200)).body as Task;
    expect(detail.comments).toEqual([
      expect.objectContaining({ author: '이사원', body: '절반 정리했습니다' }),
    ]);

    // 지우기는 요청자만
    await jung.delete(`/api/groupware/tasks/${created.id}`).expect(403);
    await lead.delete(`/api/groupware/tasks/${created.id}`).expect(204);
    expect(await tasks(owner, 'all')).toEqual([]);

    // 배정할 사람 목록(이름순)
    const people = (await staff.get('/api/groupware/people').expect(200)).body as {
      name: string;
      department: string | null;
    }[];
    expect(people.map((p) => p.name)).toEqual(['김대표', '박팀장', '이사원', '정대리']);
  });
});
