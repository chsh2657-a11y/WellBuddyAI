import { expect, type Page, test } from '@playwright/test';
import { inviteMember, signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

/**
 * P5-14 단계 완료 기준(화면만으로)
 * 조직(영업팀 ← 팀장·사원, 로그인 연결) → 전결 규정(100만 원 이상 팀장 → 대표)
 * → 사원 지출결의 상신(자동 결재선) → 팀장 승인(알림 배지) → 대표 승인
 * → 작성중 전표 초안(미지급금·직원 거래처) → 결재 문서 인쇄
 */
test('P5 완료 기준: 조직·전결 규정 → 지출결의 상신 → 2단계 승인 → 전표 초안 → 인쇄', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const ownerEmail = await signupWithCompany(page, 'p5-done', '바른가구');
  const newPage = async () =>
    (await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
  const parkEmail = `park-${stamp}@wellbuddy.test`;
  const leeEmail = `lee-${stamp}@wellbuddy.test`;
  const lead = await inviteMember(page, newPage, '박팀장', parkEmail, '결재자');
  const staff = await inviteMember(page, newPage, '이사원', leeEmail, '일반 사원');
  const hrTab = (name: string) =>
    page.getByRole('navigation', { name: '인사 메뉴' }).getByRole('link', { name, exact: true });

  // ── 조직도: 영업팀 ──
  await page.goto('/hr/org');
  await page.getByRole('button', { name: '부서 추가' }).click();
  const deptDialog = page.getByRole('dialog', { name: '부서 추가' });
  await deptDialog.getByLabel('부서명').fill('영업팀');
  await deptDialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByRole('listitem', { name: '영업팀' })).toBeVisible();

  // ── 사원 인사카드 + 로그인 연결 ──
  const hire = async (name: string, opts: { dept?: string; title?: string; login: string }) => {
    await hrTab('사원').click();
    await page.getByRole('button', { name: '사원 추가' }).click();
    const add = page.getByRole('dialog', { name: '사원 추가' });
    await add.getByLabel('이름').fill(name);
    if (opts.dept) await add.getByLabel('부서').selectOption({ label: opts.dept });
    if (opts.title) await add.getByLabel('직책').fill(opts.title);
    await add.getByRole('button', { name: '저장' }).click();
    await page.waitForURL(/\/hr\/employees\/[0-9a-f-]{36}$/);
    await page.getByRole('button', { name: '인사카드 수정' }).click();
    const edit = page.getByRole('dialog', { name: '인사카드 수정' });
    await edit.getByLabel('로그인 사용자').selectOption({ label: opts.login });
    await edit.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('인사카드를 저장했습니다.').last()).toBeVisible();
    await expect(edit).toHaveCount(0);
  };
  await hire('김대표', { title: '대표', login: `김경리 (${ownerEmail})` });
  await hire('박팀장', { dept: '영업팀', title: '팀장', login: `박팀장 (${parkEmail})` });
  await hire('이사원', { dept: '영업팀', login: `이사원 (${leeEmail})` });

  await hrTab('조직도').click();
  await page
    .getByRole('listitem', { name: '영업팀' })
    .getByRole('button', { name: '수정' })
    .click();
  const head = page.getByRole('dialog', { name: '부서 수정' });
  await head.getByLabel('부서장').selectOption({ label: '박팀장 (영업팀)' });
  await head.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('부서를 저장했습니다.').last()).toBeVisible();

  // ── 전결 규정: 100만 원 이상 팀장 → 대표(미만은 기본 결재선 = 부서장) ──
  await page.goto('/approval/settings');
  await page.getByRole('button', { name: '결재선 추가' }).click();
  const tpl = page.getByRole('dialog', { name: '결재선 추가' });
  await tpl.getByLabel('이름').fill('팀장 → 대표');
  await tpl.getByRole('button', { name: '단계 추가' }).click();
  await expect(tpl.getByLabel('2행 결재자')).toHaveValue('owner');
  await tpl.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('결재선을 저장했습니다.')).toBeVisible();
  await page.getByRole('button', { name: '규정 추가' }).click();
  const rule = page.getByRole('dialog', { name: '전결 규정 추가' });
  await rule.getByLabel('양식').selectOption({ label: '지출결의서' });
  await rule.getByLabel('결재선').selectOption({ label: '팀장 → 대표' });
  await rule.getByLabel('금액 이상(원)').fill('1000000');
  await rule.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('전결 규정을 저장했습니다.')).toBeVisible();

  // ── 사원: 지출결의 상신(개인 지출 2줄, 120만 원) ──
  await staff.goto('/approval/new');
  await staff.getByRole('button', { name: /지출결의서/ }).click();
  await staff.getByLabel('제목').fill('부산 전시회 출장');
  const fillLine = async (p: Page, n: number, text: string, account: string, amount: string) => {
    await p.getByLabel(`${n}행 내용`).fill(text);
    await p.getByLabel(`${n}행 계정`).selectOption({ label: account });
    await p.getByLabel(`${n}행 금액`).fill(amount);
    await p.getByLabel(`${n}행 금액`).blur();
  };
  await fillLine(staff, 1, '전시회 부스 참가비', '831 지급수수료', '1000000');
  await staff.getByRole('button', { name: '줄 추가' }).click();
  await fillLine(staff, 2, 'KTX 부산 왕복', '812 여비교통비', '200000');
  await expect(staff.getByLabel('자동 결재선')).toContainText(
    /박팀장 팀장\s*→\s*2 결재 김대표 대표/,
  );
  await staff.getByRole('button', { name: '상신' }).click();
  await expect(staff.getByText(/AP-\d{8}-001 문서를 상신했습니다\./)).toBeVisible();
  await staff.waitForURL(/\/approval\/docs\/[0-9a-f-]{36}$/);
  const docUrl = staff.url();

  // ── 팀장: 결재 대기 배지 → 승인 ──
  await lead.goto('/dashboard');
  await expect(lead.getByLabel('결재 대기 1건')).toBeVisible();
  await lead.getByRole('button', { name: '알림 1건' }).click();
  await lead.getByRole('menuitem', { name: /결재 요청: 부산 전시회 출장/ }).click();
  await lead.waitForURL(/\/approval\/docs\//);
  await lead.getByRole('button', { name: '승인' }).click();
  await lead.getByRole('dialog', { name: '승인' }).getByRole('button', { name: '승인' }).click();
  await expect(lead.getByText('승인했습니다. 다음 결재자에게 넘어갑니다.')).toBeVisible();

  // ── 대표: 결재 대기 → 최종 승인 → 자동 처리(작성중 전표) ──
  await page.goto('/dashboard');
  await expect(page.getByLabel('결재 대기 1건')).toBeVisible();
  await page.goto(docUrl);
  await page.getByRole('button', { name: '승인' }).click();
  await page.getByRole('dialog', { name: '승인' }).getByRole('button', { name: '승인' }).click();
  await expect(page.getByText('승인했습니다. 결재가 끝났습니다.')).toBeVisible();
  const result = page.getByLabel('자동 처리 결과');
  await expect(result).toContainText('개인 지출 2줄로 작성중 전표를 만들었습니다.');
  await snap(page, 'p5-14-approved');

  await result.getByRole('link', { name: '전표 초안 열기' }).click();
  await page.waitForURL(/\/accounting\/journals\/[0-9a-f-]{36}$/);
  await expect(page.getByText('작성중').first()).toBeVisible();
  // 작성중 전표는 편집 화면으로 열린다: 적요·줄(계정·부서·금액·직원 거래처)
  await expect(page.getByLabel('전표 적요')).toHaveValue(
    /^\[지출결의\] AP-\d{8}-001 부산 전시회 출장$/,
  );
  await expect(
    page.getByRole('row', { name: /831 지급수수료 .*영업팀 1,000,000 .*전시회 부스 참가비/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /812 여비교통비 .*영업팀 200,000 .*KTX 부산 왕복/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /253 미지급금 .*이사원\(직원 E\d{4}\) 1,200,000 / }),
  ).toBeVisible();
  await snap(page, 'p5-14-journal-draft');

  // ── 인쇄: 결재란 두 도장 ──
  await page.goto(docUrl);
  await page.getByRole('link', { name: '인쇄' }).click();
  const sheet = page.getByRole('article', { name: '결재 문서' });
  const stamps = sheet.getByRole('table', { name: '결재란' });
  await expect(stamps).toContainText('이사원');
  await expect(stamps).toContainText(/팀장\s*대표/);
  await expect(stamps.getByText('승인', { exact: true })).toHaveCount(2);
  await expect(sheet).toContainText('최종 승인');
});
