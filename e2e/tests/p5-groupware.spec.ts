import { expect, test } from '@playwright/test';
import { inviteMember, signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

/**
 * P5-11 게시판 · P5-12 일정 · P5-13 업무관리(두 사람이 각자 브라우저로)
 * 대표: 공지(상단 고정) → 직원: 대시보드 공지 → 댓글 → 대표 알림
 * 대표: 회사 일정 · 직원: 개인 일정 → 서로 보이는 범위
 * 대표: 업무 요청 → 직원 알림 → 진행 중 → 대표 알림
 */
test('그룹웨어: 공지·댓글, 회사·개인 일정, 업무 요청 → 진행 중', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  await signupWithCompany(page, 'p5-gw', '바른가구');
  const staff = await inviteMember(
    page,
    async () => (await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage(),
    '이사원',
    `lee-${stamp}@wellbuddy.test`,
    '일반 사원',
  );
  const tab = (p: typeof page, name: string) =>
    p.getByRole('navigation', { name: '인사 메뉴' }).getByRole('link', { name, exact: true });

  // ── 대표: 공지 올리기(상단 고정) ──
  await page.goto('/hr/employees');
  await tab(page, '게시판').click();
  await expect(page).toHaveURL(/\/hr\/boards/);
  await page.getByRole('button', { name: '글쓰기' }).click();
  await page.waitForURL(/\/hr\/boards\/new/);
  await page.getByRole('combobox', { name: '게시판' }).selectOption({ label: '공지사항' });
  await page.getByRole('switch', { name: '상단 고정' }).click();
  await page.getByLabel('제목').fill('연말 휴무 안내');
  await page
    .getByLabel('내용')
    .fill('12월 31일은 전사 휴무입니다.\n급한 일은 대표에게 연락 주세요.');
  await page.getByRole('button', { name: '올리기' }).click();
  await expect(page.getByText('글을 올렸습니다.')).toBeVisible();
  await expect(page.getByRole('article', { name: '본문' })).toContainText('전사 휴무');
  await expect(page.getByText('읽음 1명')).toBeVisible();

  // ── 직원: 대시보드 공지 → 글 → 댓글 ──
  await staff.goto('/dashboard');
  const notices = staff.getByLabel('공지사항', { exact: true });
  await expect(notices.getByText('고정')).toBeVisible();
  await notices.getByRole('link', { name: '연말 휴무 안내' }).click();
  await expect(staff.getByText('읽음 2명')).toBeVisible();
  await staff.getByLabel('댓글 쓰기').fill('확인했습니다');
  await staff.getByRole('button', { name: '댓글 달기' }).click();
  await expect(staff.getByRole('list', { name: '댓글' })).toContainText('이사원');
  await expect(staff.getByRole('list', { name: '댓글' })).toContainText('확인했습니다');
  // 직원은 공지 게시판에 글을 쓸 수 없다(자유게시판만)
  await staff.goto('/hr/boards/new');
  await expect(staff.getByRole('combobox', { name: '게시판' })).toHaveValue(/.+/);
  await expect(staff.getByRole('combobox', { name: '게시판' })).not.toContainText('공지사항');
  await snap(staff, 'p5-11-board-post');

  // 대표에게 댓글 알림
  await page.goto('/dashboard');
  await page.getByRole('button', { name: '알림 1건' }).click();
  await expect(page.getByRole('menuitem', { name: /새 댓글: 연말 휴무 안내/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // ── 일정: 대표 회사 일정, 직원 개인 일정 ──
  const addEvent = async (p: typeof page, title: string, scope: string) => {
    await p.goto('/hr/calendar');
    await p.getByRole('button', { name: '일정 추가' }).click();
    const dialog = p.getByRole('dialog', { name: '일정 추가' });
    await dialog.getByLabel('제목').fill(title);
    await dialog.getByLabel('범위').selectOption({ label: scope });
    await dialog.getByRole('button', { name: '저장' }).click();
    await expect(p.getByText('일정을 등록했습니다.')).toBeVisible();
  };
  await addEvent(page, '창립기념일', '회사');
  await addEvent(staff, '병원 검진', '개인');
  // 직원 달력의 오늘 칸: 회사 일정과 내 일정, 대표 달력에는 직원 개인 일정이 없다
  const cell = (p: typeof page) => p.getByRole('gridcell', { name: today });
  await expect(cell(staff)).toContainText('창립기념일');
  await expect(cell(staff)).toContainText('병원 검진');
  await snap(staff, 'p5-12-calendar');
  await page.goto('/hr/calendar');
  await expect(cell(page)).toContainText('창립기념일');
  await expect(cell(page)).not.toContainText('병원 검진');

  // ── 업무: 대표가 요청 → 직원 알림 → 진행 중 → 대표 알림 ──
  await tab(page, '업무관리').click();
  await page.getByRole('button', { name: '업무 요청' }).click();
  const form = page.getByRole('dialog', { name: '업무 요청' });
  await form.getByLabel('업무').fill('거래처 연락처 정리');
  await form.getByLabel('담당자').selectOption({ label: '이사원' });
  await form.getByLabel('우선순위').selectOption({ label: '높음' });
  await form.getByRole('button', { name: '요청' }).click();
  await expect(page.getByText('업무를 요청했습니다.')).toBeVisible();
  await page
    .getByRole('group', { name: '업무 보기' })
    .getByRole('button', { name: '요청한 업무' })
    .click();
  await expect(page.getByLabel('할 일 업무')).toContainText('거래처 연락처 정리');

  await staff.goto('/dashboard');
  await expect(staff.getByLabel('내 할 일')).toContainText('1건');
  await staff.getByRole('button', { name: /알림 \d+건/ }).click();
  await staff.getByRole('menuitem', { name: /새 업무: 거래처 연락처 정리/ }).click();
  await staff.waitForURL(/\/hr\/tasks\?open=/);
  const detail = staff.getByRole('dialog', { name: '거래처 연락처 정리' });
  await expect(detail).toContainText('요청 김경리');
  await detail.getByLabel('상태').selectOption({ label: '진행 중' });
  await expect(staff.getByText('"진행 중"(으)로 바꿨습니다.')).toBeVisible();
  await detail.getByRole('button', { name: '닫기' }).last().click();
  await expect(staff.getByLabel('진행 중 업무')).toContainText('거래처 연락처 정리');
  await snap(staff, 'p5-13-tasks');

  await page.goto('/hr/tasks');
  await expect(page.getByRole('button', { name: /알림 \d+건/ })).toBeVisible();
  await page.getByRole('button', { name: /알림 \d+건/ }).click();
  await expect(
    page.getByRole('menuitem', { name: /업무 진행 중: 거래처 연락처 정리/ }),
  ).toBeVisible();
});
