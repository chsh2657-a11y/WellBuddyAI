import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

/**
 * P3-17 단계 완료 기준(화면만으로): 거래처·품목 등록 → 입고 → 출고(매출원가 전표) → 판매(매출 전표)
 * → 매출원가 전표 내용 → 재고금액 = 재고자산 잔액(장부 대사) → 합계잔액시산표 대차 일치
 */
test('P3 완료 기준: 입고 → 출고 → 판매 → 매출원가 전표, 재고금액 = 재고자산 잔액', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p3-done', '완료상사');

  // ── 거래처·품목(화면에서) ──
  await page.goto('/accounting/partners');
  for (const name of ['대한물산', '한빛상사']) {
    await page.getByRole('button', { name: '거래처 추가' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('거래처명').fill(name);
    await dialog.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('거래처를 추가했습니다.').first()).toBeVisible();
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }
  await page.goto('/sales/items');
  await page.getByRole('button', { name: '품목 추가' }).click();
  const itemDialog = page.getByRole('dialog', { name: '품목 추가' });
  await itemDialog.getByLabel('품목명').fill('레이저 토너');
  await itemDialog.getByLabel('단위').fill('BOX');
  await itemDialog.getByLabel('판매단가').fill('55000');
  await itemDialog.getByLabel('구매단가').fill('40000');
  await itemDialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('품목을 추가했습니다.')).toBeVisible();

  const fillDoc = async (partner: RegExp, search: string, qty: string) => {
    await page.getByRole('combobox', { name: '거래처' }).fill(search);
    await page.getByRole('option', { name: partner }).click();
    await page.getByRole('combobox', { name: '1행 품목' }).fill('토너');
    await page.getByRole('option', { name: /레이저 토너/ }).click();
    await page.getByLabel('1행 수량').fill(qty);
  };

  // ── 입고 10개 @40,000: 입고 전표 ──
  await page.goto('/sales/purchases');
  await page.getByRole('link', { name: '새 입고' }).click();
  await fillDoc(/대한물산/, '대한', '10');
  await expect(page.getByLabel('1행 단가')).toHaveValue('40,000');
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText(/입고 RC-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByRole('link', { name: /\(전기\)$/ })).toHaveCount(1);

  // ── 출고 4개: 매출원가 전표 자동생성 ──
  await page.goto('/sales/sales');
  await page.getByRole('link', { name: '새 출고' }).click();
  await fillDoc(/한빛상사/, '한빛', '4');
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText(/출고 SH-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await page.waitForURL(/\/sales\/docs\/[0-9a-f-]{36}$/);
  const shipmentUrl = page.url();
  const costLink = page.getByRole('link', { name: /\(전기\)$/ });
  await expect(costLink).toHaveCount(1);

  // ── 판매로 전환: 매출 전표 ──
  await page.getByRole('link', { name: '판매 만들기' }).click();
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText(/판매 SL-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByRole('link', { name: /\(전기\)$/ })).toHaveCount(1);

  // ── 매출원가 전표: (차) 상품매출원가 160,000 / (대) 상품 160,000 ──
  await page.goto(shipmentUrl);
  await page.getByRole('link', { name: /\(전기\)$/ }).click();
  await expect(page.getByRole('row', { name: /상품매출원가/ })).toContainText('160,000');
  await expect(page.getByRole('row', { name: /146\s*상품/ })).toContainText('160,000');

  // ── 재고금액 = 재고자산 잔액 ──
  await page.goto('/sales/inventory');
  await expect(
    page.getByRole('table', { name: '현재고' }).getByRole('row', { name: /레이저 토너/ }),
  ).toContainText('240,000');
  await page
    .getByRole('group', { name: '재고 보기' })
    .getByRole('button', { name: '장부 대사' })
    .click();
  const reconcile = page.getByRole('table', { name: '재고 장부 대사' });
  await expect(reconcile.getByRole('row', { name: /146 상품/ })).toContainText('240,000');
  await expect(reconcile.getByRole('row', { name: /146 상품/ })).toContainText('일치');
  await snap(page, 'p3-17-completion');

  // ── 합계잔액시산표 대차 일치 ──
  await page.goto('/accounting/reports/trial-balance');
  await expect(page.getByText('대차 일치')).toBeVisible();
});
