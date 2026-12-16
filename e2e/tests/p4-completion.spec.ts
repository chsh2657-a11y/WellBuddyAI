import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

/**
 * P4-09 단계 완료 기준(화면만으로): 거래처·품목 → 3단계 BOM(책상 ← 상판 ← 합판, 볼트는 두 단계)
 * → 생산계획 → MRP 구매 제안으로 발주·입고 → 반제품·완제품 작업지시(자재출고·생산입고·자동 소모)
 * → 재공품·제품 전표 → 노무비 전표 → 원가 계산 → 제조원가명세서 → 재고 대사 → 시산표
 */
test('P4 완료 기준: BOM → MRP 발주·입고 → 반제품·완제품 생산 → 원가 계산 → 명세서 → 재고 대사', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signupWithCompany(page, 'p4-done', '바른가구');
  const today = await page.evaluate(() =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()),
  );
  const month = today.slice(0, 7);

  // ── 거래처·품목 ──
  await page.goto('/accounting/partners');
  await page.getByRole('button', { name: '거래처 추가' }).click();
  await page.getByRole('dialog').getByLabel('거래처명').fill('대한자재');
  await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();
  await expect(page.getByRole('cell', { name: '대한자재', exact: true })).toBeVisible();

  await page.goto('/sales/items');
  for (const [name, kind, unit, price] of [
    ['사무용 책상', '제품', 'EA', ''],
    ['책상 상판', '제품', 'EA', ''],
    ['합판', '원재료', '㎡', '20000'],
    ['볼트', '원재료', 'EA', '100'],
  ] as const) {
    await page.getByRole('button', { name: '품목 추가' }).click();
    const dialog = page.getByRole('dialog', { name: '품목 추가' });
    await dialog.getByLabel('품목명').fill(name);
    await dialog.getByLabel('구분', { exact: true }).selectOption({ label: kind });
    await dialog.getByLabel('단위').fill(unit);
    if (price) await dialog.getByLabel('구매단가').fill(price);
    await dialog.getByRole('button', { name: '저장' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }

  // ── 3단계 BOM: 상판 ← 합판 1.5㎡·볼트 4, 책상 ← 상판 1·볼트 8 ──
  const line = async (n: number, search: string, name: RegExp, qty: string) => {
    await page.getByRole('combobox', { name: `${n}행 부품` }).fill(search);
    await page.getByRole('option', { name }).click();
    await page.getByLabel(`${n}행 수량`).fill(qty);
  };
  const bom = async (search: string, name: RegExp, lines: [string, RegExp, string][]) => {
    await page.goto('/production/boms');
    await page.getByRole('combobox', { name: 'BOM 만들 품목' }).fill(search);
    await page.getByRole('option', { name }).click();
    await expect(page).toHaveURL(/\/production\/boms\/[0-9a-f-]{36}$/);
    for (const [i, [s, n, q]] of lines.entries()) {
      if (i > 0) await page.getByRole('button', { name: '줄 추가' }).click();
      await line(i + 1, s, n, q);
    }
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('BOM 을 저장했습니다.')).toBeVisible();
  };
  await bom('상판', /책상 상판/, [
    ['합판', /합판/, '1.5'],
    ['볼트', /볼트/, '4'],
  ]);
  await bom('책상', /사무용 책상/, [
    ['상판', /책상 상판/, '1'],
    ['볼트', /볼트/, '8'],
  ]);
  await page.getByLabel('생산 수량(EA)').fill('10');
  const totals = page.getByRole('table', { name: '자재 합계' });
  // 볼트: 책상 10 × 8 + 상판 10 × 4
  await expect(totals.getByRole('row', { name: /볼트/ })).toContainText('120 EA');
  await expect(totals.getByRole('row', { name: /합판/ })).toContainText('15 ㎡');

  // ── 생산계획 → MRP → 구매 제안으로 발주서 → 입고 ──
  await page.goto('/production/plans');
  await page.getByRole('button', { name: '생산계획 추가' }).click();
  const planDialog = page.getByRole('dialog', { name: '생산계획 추가' });
  await planDialog.getByRole('combobox', { name: '품목' }).fill('책상');
  await page.getByRole('option', { name: /사무용 책상/ }).click();
  await planDialog.getByLabel('납기').fill(today);
  await planDialog.getByLabel('수량(EA)').fill('10');
  await planDialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('생산계획을 저장했습니다.')).toBeVisible();

  await page
    .getByRole('navigation', { name: '생산 메뉴' })
    .getByRole('link', { name: '자재소요(MRP)' })
    .click();
  const mrp = page.getByRole('table', { name: '자재소요' });
  await expect(mrp.getByRole('row', { name: /사무용 책상/ })).toContainText('10 EA');
  await expect(mrp.getByRole('row', { name: /책상 상판/ })).toContainText('10 EA');
  await expect(mrp.getByRole('row', { name: /볼트/ })).toContainText('120 EA');
  await expect(mrp.getByRole('row', { name: /합판/ })).toContainText('15 ㎡');
  await page
    .getByRole('region', { name: '매입처 미정 구매 제안' })
    .getByRole('link', { name: '발주서 만들기' })
    .click();
  await page.getByRole('combobox', { name: '거래처' }).fill('대한');
  await page.getByRole('option', { name: /대한자재/ }).click();
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText(/발주서 PO-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  // 구매 제안의 단가가 품목 구매단가로 채워졌다: 합판 15 × 20,000 + 볼트 120 × 100
  await expect(page.getByRole('table', { name: '문서 줄' }).locator('tfoot')).toContainText(
    '312,000',
  );
  await page.getByRole('link', { name: '입고 만들기' }).click();
  await expect(page.getByText(/발주서 PO-\d{8}-001에서 만듭니다/)).toBeVisible();
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText(/입고 RC-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await page.goto('/production/mrp');
  await expect(mrp.getByRole('row', { name: /합판/ })).toContainText('충분');
  await expect(mrp.getByRole('row', { name: /볼트/ })).toContainText('충분');

  // ── 반제품(상판) 작업지시: 자재출고 → 생산입고 10 으로 완료 ──
  await page.goto('/production/work-orders');
  await page.getByRole('button', { name: '작업지시 추가' }).click();
  const create = page.getByRole('dialog', { name: '작업지시 추가' });
  await create.getByRole('combobox', { name: '품목' }).fill('상판');
  await page.getByRole('option', { name: /책상 상판/ }).click();
  await create.getByLabel('수량(EA)').fill('10');
  await create.getByRole('button', { name: '만들기' }).click();
  await expect(page.getByText(/작업지시 WO-\d{8}-001을\(를\) 만들었습니다\./)).toBeVisible();
  await page.waitForURL(/\/production\/work-orders\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: '자재출고' }).click();
  await page
    .getByRole('dialog', { name: '자재출고' })
    .getByRole('button', { name: '출고' })
    .click();
  await expect(page.getByText(/자재출고 MI-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  // 합판 15 × 20,000 + 볼트 40 × 100
  await expect(page.getByLabel('재공품 금액')).toHaveText('304,000원');
  await page.getByRole('button', { name: '생산입고' }).click();
  const receipt = page.getByRole('dialog', { name: '생산입고' });
  await expect(receipt.getByLabel('완성 수량(EA)')).toHaveValue('10');
  await expect(receipt.getByLabel(/이 입고로 작업지시 완료/)).toBeChecked();
  await receipt.getByRole('button', { name: '입고' }).click();
  await expect(page.getByText(/생산입고 MR-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('재공품 금액')).toHaveText('0원');
  // 재공품 → 제품 전표
  await page
    .getByRole('table', { name: '생산 문서' })
    .getByRole('row', { name: /생산입고/ })
    .getByRole('link', { name: /^\d{4}-\d{2}-\d{2}-\d+$/ })
    .click();
  await expect(page.getByRole('row', { name: /169\s*재공품/ })).toContainText('304,000');
  await expect(page.getByRole('row', { name: /150\s*제품/ })).toContainText('304,000');

  // ── 완제품(책상) 작업지시: 생산계획에서, 출고 없이 생산입고(자동 소모) 4 → 6 ──
  await page.goto('/production/plans');
  await page
    .getByRole('table', { name: '생산계획' })
    .getByRole('row', { name: /사무용 책상/ })
    .getByRole('button', { name: '작업지시' })
    .click();
  await expect(create.getByLabel('수량(EA)')).toHaveValue('10');
  await create.getByRole('button', { name: '만들기' }).click();
  await expect(page.getByText(/작업지시 WO-\d{8}-002을\(를\) 만들었습니다\./)).toBeVisible();
  await page.waitForURL(/\/production\/work-orders\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: '생산입고' }).click();
  await receipt.getByLabel('완성 수량(EA)').fill('4');
  await receipt.getByRole('button', { name: '입고' }).click();
  await expect(page.getByText(/생산입고 MR-\d{8}-002을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('생산입고 누계')).toHaveText('4 EA');
  await page.getByRole('button', { name: '생산입고' }).click();
  await expect(receipt.getByLabel('완성 수량(EA)')).toHaveValue('6');
  await receipt.getByRole('button', { name: '입고' }).click();
  await expect(page.getByText(/생산입고 MR-\d{8}-003을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('재공품 금액')).toHaveText('0원');
  await expect(page.getByRole('button', { name: '다시 열기' })).toBeVisible();

  // ── 노무비(504 임금 100,000)를 일반전표로 ──
  await page.goto('/accounting/journals/new');
  const account1 = page.getByRole('combobox', { name: '1행 계정과목', exact: true });
  await account1.fill('504');
  await account1.press('Enter');
  await expect(account1).toHaveValue('504 임금');
  await page.getByLabel('1행 차변').fill('100000');
  await page.getByLabel('1행 차변').press('Enter');
  await page.getByLabel('1행 적요').fill('생산직 임금');
  await page.getByLabel('1행 적요').press('Enter');
  const account2 = page.getByRole('combobox', { name: '2행 계정과목', exact: true });
  await expect(page.getByLabel('2행 대변')).toHaveValue('100,000');
  await account2.fill('101');
  await account2.press('Enter');
  await expect(account2).toHaveValue('101 현금');
  await page.getByLabel('2행 대변').press('Control+Enter');
  await expect(page.getByText(/전표를 전기했습니다\./)).toBeVisible();

  // ── 원가 계산(생산 수량 기준): 상판 10·책상 4·책상 6 → 20개에 5,000씩 ──
  await page.goto('/production/costing');
  await expect(page.getByLabel('월', { exact: true })).toHaveValue(month);
  await expect(
    page.getByRole('table', { name: '가공비' }).getByRole('row', { name: /504 임금/ }),
  ).toContainText('100,000');
  await page.getByLabel('배부 기준').selectOption({ label: '생산 수량' });
  await page.getByRole('button', { name: '원가 계산 실행' }).click();
  await expect(page.getByText(`${month} 원가 계산을 마쳤습니다.`)).toBeVisible();
  await expect(page.getByText('계산됨')).toBeVisible();
  const products = page.getByRole('table', { name: '제품별 원가' });
  // 상판 (304,000 + 50,000) ÷ 10, 책상 (상판 354,000 + 볼트 8,000 + 50,000) ÷ 10
  await expect(products.getByRole('row', { name: /책상 상판/ })).toContainText('35,400');
  await expect(products.getByRole('row', { name: /사무용 책상/ })).toContainText('412,000');
  await expect(products.getByRole('row', { name: /사무용 책상/ })).toContainText('41,200');
  await snap(page, 'p4-09-costing');

  // ── 제조원가명세서 ──
  await page.goto(`/production/costing/statement?from=${month}&to=${month}`);
  const sheet = page.getByRole('article', { name: '제조원가명세서' });
  // 합판 300,000 + 볼트 4,000 + 볼트 8,000
  await expect(sheet.getByRole('row', { name: /Ⅰ\. 재료비/ })).toContainText('312,000');
  await expect(sheet.getByRole('row', { name: /Ⅱ\. 노무비/ })).toContainText('100,000');
  await expect(sheet.getByRole('row', { name: /Ⅳ\. 당기총제조비용/ })).toContainText('412,000');
  await expect(sheet.getByRole('row', { name: /Ⅵ\. 반제품 투입/ })).toContainText('354,000');
  await expect(sheet.getByRole('row', { name: /Ⅸ\. 당기제품제조원가/ })).toContainText('766,000');
  await expect(page.getByRole('alert').filter({ hasText: '대체하지 않은 가공비' })).toHaveCount(0);

  // ── 재고 대사: 제품 412,000 이 장부와 같고, 원재료는 MRP 가 꼭 필요한 만큼만 사서 남지 않았다 ──
  await page.goto('/sales/inventory');
  await expect(
    page.getByRole('table', { name: '현재고' }).getByRole('row', { name: /사무용 책상/ }),
  ).toContainText('412,000');
  await page
    .getByRole('group', { name: '재고 보기' })
    .getByRole('button', { name: '장부 대사' })
    .click();
  const reconcile = page.getByRole('table', { name: '재고 장부 대사' });
  await expect(reconcile.getByRole('row', { name: /150 제품/ })).toContainText('412,000');
  await expect(reconcile.getByRole('row', { name: /150 제품/ })).toContainText('일치');
  await expect(reconcile.getByRole('row', { name: /153 원재료/ })).toHaveCount(0);
  await expect(reconcile.getByRole('row', { name: /169 재공품/ })).toContainText('일치');
  await expect(page.getByText('차이 있음')).toHaveCount(0);
  await snap(page, 'p4-09-completion');

  // ── 합계잔액시산표 대차 일치 ──
  await page.goto('/accounting/reports/trial-balance');
  await expect(page.getByText('대차 일치')).toBeVisible();
});
