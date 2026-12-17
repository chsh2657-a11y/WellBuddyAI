import { expect, type Page, test } from '@playwright/test';
import { inviteMember, signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

/**
 * P5-06 상신·승인·반려·회수 · P5-07 결재함·알림(세 사람이 각자 브라우저로)
 * 조직: 영업팀(팀장 박팀장) ← 이사원, 대표 김대표. 규정: 지출결의 100만 원 이상 → 팀장 → 대표
 * 이사원 상신 → 박팀장 알림·결재 대기 → 승인 → 대표 승인 → 이사원 "승인 완료" 알림
 * → 30만 원 상신 → 반려(사유) → 다시 기안 → 상신 → 회수
 */
test('전자결재: 상신 → 팀장·대표 승인(알림) → 반려 → 다시 기안 → 회수', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  await signupWithCompany(page, 'p5-flow', '바른가구');
  const newPage = async () =>
    (await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
  const lead = await inviteMember(
    page,
    newPage,
    '박팀장',
    `park-${stamp}@wellbuddy.test`,
    '결재자',
  );
  const staff = await inviteMember(
    page,
    newPage,
    '이사원',
    `lee-${stamp}@wellbuddy.test`,
    '일반 사원',
  );

  // ── 조직·전결 규정(API, 화면은 다른 시나리오에서 확인) ──
  const api = page.request;
  const send = async (method: 'post' | 'patch', path: string, data: object) => {
    const res = await api[method](`/api/${path}`, { data });
    expect(res.status(), `${path} ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as { id: string };
  };
  const members = (await (await api.get('/api/hr/members')).json()) as {
    userId: string;
    email: string;
  }[];
  const userOf = (prefix: string) => members.find((m) => m.email.startsWith(prefix))!.userId;
  const sales = await send('post', 'hr/departments', { name: '영업팀' });
  await send('post', 'hr/employees', {
    name: '김대표',
    hireDate: '2020-01-02',
    userId: userOf('p5-flow'),
    title: '대표',
  });
  const park = await send('post', 'hr/employees', {
    name: '박팀장',
    hireDate: '2021-01-04',
    userId: userOf('park'),
    departmentId: sales.id,
    title: '팀장',
  });
  await send('post', 'hr/employees', {
    name: '이사원',
    hireDate: '2025-01-02',
    userId: userOf('lee'),
    departmentId: sales.id,
    position: '사원',
  });
  await send('patch', `hr/departments/${sales.id}`, { headEmployeeId: park.id });
  const forms = (await (await api.get('/api/approval/forms')).json()) as {
    id: string;
    kind: string;
  }[];
  const expense = forms.find((f) => f.kind === 'expense')!.id;
  const two = await send('post', 'approval/line-templates', {
    name: '팀장 → 대표',
    steps: [
      { stage: 1, kind: 'approve', assignee: 'dept_head' },
      { stage: 2, kind: 'approve', assignee: 'owner' },
    ],
  });
  await send('post', 'approval/rules', {
    formId: expense,
    minAmount: 1_000_000,
    templateId: two.id,
  });

  // ── 이사원: 지출결의 150만 원 상신 ──
  const draft = async (p: Page, title: string, amount: string) => {
    await p.goto('/approval/new');
    await p.getByRole('button', { name: /지출결의서/ }).click();
    await p.getByLabel('제목').fill(title);
    await p.getByLabel('1행 내용').fill('부산 거래처 방문');
    await p.getByLabel('1행 금액').fill(amount);
    await p.getByLabel('1행 금액').blur();
  };
  await draft(staff, '부산 출장비', '1500000');
  await staff.getByLabel('증빙 파일').setInputFiles({
    name: 'ktx-receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  });
  await expect(staff.getByRole('link', { name: 'ktx-receipt.png' })).toBeVisible();
  const auto = staff.getByLabel('자동 결재선');
  await expect(auto).toContainText(/1 결재 박팀장 팀장\s*→\s*2 결재 김대표 대표/);
  await expect(auto).toContainText('결재선: 팀장 → 대표');
  await staff.getByRole('button', { name: '상신' }).click();
  await expect(staff.getByText(/AP-\d{8}-001 문서를 상신했습니다\./)).toBeVisible();
  await staff.waitForURL(/\/approval\/docs\/[0-9a-f-]{36}$/);
  const docUrl = staff.url();
  const box = staff.getByRole('table', { name: '결재란' });
  await expect(box.getByRole('row', { name: /박팀장/ })).toContainText('결재 차례');
  await expect(box.getByRole('row', { name: /김대표/ })).toContainText('대기');

  // ── 박팀장: 알림·결재 대기 → 승인 ──
  await lead.goto('/dashboard');
  await expect(lead.getByRole('button', { name: '알림 1건' })).toBeVisible();
  await expect(lead.getByLabel('결재 대기 1건')).toBeVisible();
  await lead.getByRole('button', { name: '알림 1건' }).click();
  await lead.getByRole('menuitem', { name: /결재 요청: 부산 출장비/ }).click();
  await lead.waitForURL(/\/approval\/docs\//);
  await lead.getByRole('button', { name: '승인' }).click();
  const approve = lead.getByRole('dialog', { name: '승인' });
  await approve.getByLabel('의견(선택)').fill('확인했습니다');
  await approve.getByRole('button', { name: '승인' }).click();
  await expect(lead.getByText('승인했습니다. 다음 결재자에게 넘어갑니다.')).toBeVisible();
  await expect(
    lead.getByRole('table', { name: '결재란' }).getByRole('row', { name: /박팀장/ }),
  ).toContainText('확인했습니다');

  // ── 대표: 결재함 → 승인으로 결재 끝 ──
  await page.goto('/approval/inbox');
  const inbox = page.getByRole('table', { name: '결재함' });
  await inbox.getByRole('link', { name: '부산 출장비' }).click();
  await page.getByRole('button', { name: '승인' }).click();
  await page.getByRole('dialog', { name: '승인' }).getByRole('button', { name: '승인' }).click();
  await expect(page.getByText('승인했습니다. 결재가 끝났습니다.')).toBeVisible();
  await expect(page.getByRole('heading', { name: '부산 출장비' })).toBeVisible();
  await expect(page.getByText('승인', { exact: true }).first()).toBeVisible();
  await snap(page, 'p5-06-approved');
  await expect(
    page.getByLabel('첨부').getByRole('link', { name: 'ktx-receipt.png' }),
  ).toBeVisible();

  // ── 인쇄(P5-08): 결재란 도장·처리일, 첨부 목록 ──
  await page.getByRole('link', { name: '인쇄' }).click();
  const sheet = page.getByRole('article', { name: '결재 문서' });
  await expect(sheet.getByRole('heading', { name: '지출결의서' })).toBeVisible();
  const stamps = sheet.getByRole('table', { name: '결재란' });
  await expect(stamps).toContainText('기안');
  await expect(stamps).toContainText('이사원');
  await expect(stamps).toContainText(/팀장\s*대표/);
  await expect(stamps.getByText('승인', { exact: true })).toHaveCount(2);
  await expect(sheet).toContainText('ktx-receipt.png');
  await expect(sheet).toContainText('박팀장(승인');
  await expect(sheet).toContainText('최종 승인');
  await snap(page, 'p5-08-print');

  // ── 이사원: 승인 완료 알림 ──
  await staff.goto('/dashboard');
  await staff.getByRole('button', { name: /^알림/ }).click();
  await staff.getByRole('menuitem', { name: /승인 완료: 부산 출장비/ }).click();
  await expect(staff).toHaveURL(docUrl);
  await staff.goto('/approval/inbox');
  await staff.getByRole('button', { name: '완료' }).click();
  await expect(
    staff.getByRole('table', { name: '결재함' }).getByRole('row', { name: /부산 출장비/ }),
  ).toContainText('승인');

  // ── 30만 원: 팀장 반려 → 다시 기안 → 상신 → 회수 ──
  await draft(staff, '택시비', '30000');
  await expect(staff.getByLabel('자동 결재선')).toContainText('1 결재 박팀장 팀장');
  await staff.getByRole('button', { name: '상신' }).click();
  await staff.waitForURL(/\/approval\/docs\/[0-9a-f-]{36}$/);
  await lead.goto('/approval/inbox');
  await lead.getByRole('table', { name: '결재함' }).getByRole('link', { name: '택시비' }).click();
  await lead.getByRole('button', { name: '반려' }).click();
  const reject = lead.getByRole('dialog', { name: '반려' });
  await reject.getByLabel('반려 사유').fill('영수증을 붙여 주세요');
  await reject.getByRole('button', { name: '반려' }).click();
  await expect(lead.getByText('반려했습니다.')).toBeVisible();

  await staff.reload();
  await expect(
    staff.getByRole('table', { name: '결재란' }).getByRole('row', { name: /박팀장/ }),
  ).toContainText('영수증을 붙여 주세요');
  await staff.getByRole('button', { name: '다시 기안' }).click();
  await expect(staff.getByText('내용을 복사해 새 기안을 만들었습니다.')).toBeVisible();
  await staff.waitForURL(/\/approval\/new\?docId=/);
  await expect(staff.getByLabel('1행 내용')).toHaveValue('부산 거래처 방문');
  await staff.getByRole('button', { name: '상신' }).click();
  await staff.waitForURL(/\/approval\/docs\/[0-9a-f-]{36}$/);
  staff.once('dialog', (d) => void d.accept());
  await staff.getByRole('button', { name: '회수' }).click();
  await expect(staff.getByText('문서를 회수했습니다.')).toBeVisible();
  await expect(staff.getByText('회수', { exact: true }).first()).toBeVisible();
  await expect(staff.getByRole('link', { name: '고쳐서 상신' })).toBeVisible();
});
