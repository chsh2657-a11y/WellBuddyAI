import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

/**
 * P5-03 결재 양식 · P5-04 결재선 템플릿 · P5-05 전결 규정
 * 결재선 두 개(팀장 전결, 팀장 → 대표) → 지출결의 100만 원 이상 규정 → 사용자 정의 양식 → 미리보기로 규정 확인
 */
test('전자결재 설정: 결재선 템플릿 → 전결 규정 → 사용자 정의 양식 → 결재선 미리보기', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p5-aps', '바른가구');

  await page.goto('/dashboard');
  await page
    .getByRole('navigation', { name: '주 메뉴' })
    .getByRole('link', { name: '전자결재' })
    .click();
  await expect(page).toHaveURL(/\/approval\/inbox/);
  await page
    .getByRole('navigation', { name: '전자결재 메뉴' })
    .getByRole('link', { name: '설정', exact: true })
    .click();
  await expect(page).toHaveURL(/\/approval\/settings/);
  const forms = page.getByRole('table', { name: '결재 양식' });
  for (const name of ['지출결의서', '품의서', '휴가신청서', '구매요청서', '연장근무신청서']) {
    await expect(forms.getByRole('row', { name: new RegExp(name) })).toContainText('기본');
  }

  // ── 결재선 템플릿 ──
  await page.getByRole('button', { name: '결재선 추가' }).click();
  let dialog = page.getByRole('dialog', { name: '결재선 추가' });
  await dialog.getByLabel('이름').fill('팀장 전결');
  await dialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('결재선을 저장했습니다.')).toBeVisible();

  await page.getByRole('button', { name: '결재선 추가' }).click();
  dialog = page.getByRole('dialog', { name: '결재선 추가' });
  await dialog.getByLabel('이름').fill('팀장 → 대표');
  await dialog.getByRole('button', { name: '단계 추가' }).click();
  await expect(dialog.getByLabel('2행 단계')).toHaveValue('2');
  await expect(dialog.getByLabel('2행 결재자')).toHaveValue('owner');
  await dialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('결재선을 저장했습니다.').last()).toBeVisible();
  const templates = page.getByRole('table', { name: '결재선 템플릿' });
  await expect(templates.getByRole('row', { name: /팀장 → 대표/ })).toContainText(
    /1 결재 부서장\s*→\s*2 결재 대표/,
  );

  // ── 전결 규정: 지출결의서 100만 원 이상 → 팀장 → 대표 ──
  await page.getByRole('button', { name: '규정 추가' }).click();
  dialog = page.getByRole('dialog', { name: '전결 규정 추가' });
  await dialog.getByLabel('양식').selectOption({ label: '지출결의서' });
  await dialog.getByLabel('결재선').selectOption({ label: '팀장 → 대표' });
  await dialog.getByLabel('금액 이상(원)').fill('1000000');
  await dialog.getByLabel('메모').fill('100만 원 이상 대표 결재');
  await dialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('전결 규정을 저장했습니다.')).toBeVisible();
  const rules = page.getByRole('table', { name: '전결 규정' });
  await expect(rules.getByRole('row', { name: /지출결의서/ })).toContainText('1,000,000원 이상');
  await expect(rules.getByRole('row', { name: /지출결의서/ })).toContainText('팀장 → 대표');

  // ── 미리보기: 금액에 따라 규정이 바뀐다(대표 본인 기안이라 사람은 빠진다) ──
  const preview = page.getByLabel('미리 본 결재선');
  await page.getByLabel('양식', { exact: true }).first().selectOption({ label: '지출결의서' });
  await page.getByLabel('금액(원)').fill('1500000');
  await page.getByLabel('금액(원)').blur();
  await expect(preview).toContainText('결재선: 팀장 → 대표 (전결 규정)');
  await expect(preview).toContainText('빠진 단계: 부서장(부서장이 없습니다)');
  await page.getByLabel('금액(원)').fill('500000');
  await page.getByLabel('금액(원)').blur();
  await expect(preview).toContainText('맞는 규정이 없어 부서장 결재로 잡았습니다.');

  // ── 사용자 정의 양식 ──
  await page.getByRole('button', { name: '양식 추가' }).click();
  dialog = page.getByRole('dialog', { name: '양식 추가' });
  await dialog.getByLabel('양식 이름').fill('교육 신청서');
  await dialog.getByLabel('1행 항목', { exact: true }).fill('교육명');
  await dialog.getByRole('button', { name: '항목 추가' }).click();
  await dialog.getByLabel('2행 항목', { exact: true }).fill('교육비');
  await dialog.getByLabel('2행 형식').selectOption({ label: '금액' });
  await dialog.getByText('전결 금액').nth(1).click();
  await dialog.getByLabel('기본 결재선').selectOption({ label: '팀장 전결' });
  await dialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('양식을 저장했습니다.')).toBeVisible();
  await expect(forms.getByRole('row', { name: /교육 신청서/ })).toContainText('사용자 정의');
  await expect(forms.getByRole('row', { name: /교육 신청서/ })).toContainText('팀장 전결');
  await snap(page, 'p5-05-approval-settings');
});
