import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

/**
 * P4-06 외주 가공: 외주처를 고른 작업지시 → 사급 자재 출고 → 가공품 입고(가공단가)
 * → 외주가공비·외상매입금 전표 → 외주 현황 → 재고 대사
 */
test('외주 가공: 사급 자재 출고 → 가공품 입고 → 외주비 전표 → 외주 현황', async ({ page }) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p4-out', '바른가구');
  const api = page.request;
  const send = async (method: 'post' | 'put', path: string, data: object) => {
    const res = await api[method](`/api/${path}`, { data });
    expect(res.status(), `${path} ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as { id: string };
  };
  const top = await send('post', 'items', { name: '책상 상판', kind: 'product' });
  const ply = await send('post', 'items', { name: '합판', kind: 'material', unit: '㎡' });
  const bolt = await send('post', 'items', { name: '볼트', kind: 'material' });
  const supplier = await send('post', 'partners', { name: '대한목재', kind: 'supplier' });
  await send('post', 'partners', { name: '한빛가공', kind: 'supplier' });
  await send('put', `production/boms/${top.id}`, {
    lines: [
      { componentItemId: ply.id, qty: 1.5 },
      { componentItemId: bolt.id, qty: 4 },
    ],
  });
  await send('post', 'trade-docs', {
    kind: 'receipt',
    docDate: today,
    partnerId: supplier.id,
    lines: [
      { itemId: ply.id, qty: 30, unitPrice: 20_000 },
      { itemId: bolt.id, qty: 200, unitPrice: 100 },
    ],
  });

  // ── 외주 작업지시 ──
  await page.goto('/production/work-orders');
  await page.getByRole('button', { name: '작업지시 추가' }).click();
  const create = page.getByRole('dialog', { name: '작업지시 추가' });
  await create.getByRole('combobox', { name: '품목' }).fill('상판');
  await page.getByRole('option', { name: /책상 상판/ }).click();
  await create.getByLabel('수량(EA)').fill('10');
  await create.getByLabel('외주처').selectOption({ label: '한빛가공' });
  await create.getByRole('button', { name: '만들기' }).click();
  await page.waitForURL(/\/production\/work-orders\/[0-9a-f-]{36}$/);
  await expect(page.getByText('외주 한빛가공')).toBeVisible();

  // ── 사급 자재 출고 ──
  await page.getByRole('button', { name: '자재출고' }).click();
  const issue = page.getByRole('dialog', { name: '자재출고' });
  await expect(issue).toContainText('외주처(한빛가공)로 보내는 사급 자재');
  await issue.getByRole('button', { name: '출고' }).click();
  await expect(page.getByText(/자재출고 MI-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('재공품 금액')).toHaveText('304,000원');

  // ── 가공품 입고: 10개 × 가공단가 5,000 ──
  await page.getByRole('button', { name: '생산입고' }).click();
  const receipt = page.getByRole('dialog', { name: '생산입고' });
  await receipt.getByLabel('가공단가(원)').fill('5000');
  await expect(receipt.getByLabel('외주가공비')).toHaveText('50,000원');
  await receipt.getByRole('button', { name: '입고' }).click();
  await expect(page.getByText(/생산입고 MR-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('재공품 금액')).toHaveText('0원');

  // 외주가공비 전표: (차) 533 외주가공비 50,000 · 135 부가세대급금 5,000 / (대) 251 외상매입금 55,000
  await page.getByRole('table', { name: '생산 문서' }).getByRole('link', { name: /^MR-/ }).click();
  await page.waitForURL(/\/sales\/docs\/[0-9a-f-]{36}$/);
  await expect(page.getByText('한빛가공').first()).toBeVisible();
  const entryLinks = page.getByRole('link', { name: /\(전기\)$/ });
  await expect(entryLinks).toHaveCount(2);
  await entryLinks.first().click();
  await expect(page.getByRole('row', { name: /533\s*외주가공비/ })).toContainText('50,000');
  await expect(page.getByRole('row', { name: /251\s*외상매입금/ })).toContainText('55,000');

  // ── 외주 현황 ──
  await page.goto('/production/outsourcing');
  await page.getByLabel('상태').selectOption({ label: '전체' });
  const row = page.getByRole('table', { name: '외주 현황' }).getByRole('row', { name: /한빛가공/ });
  await expect(row).toContainText('50,000');
  await expect(row).toContainText('10 / 10');
  await expect(row).toContainText('완료');
  await snap(page, 'p4-06-outsourcing');

  // ── 재고: 상판 = 자재 304,000 + 외주가공비 50,000, 장부 대사 일치 ──
  await page.goto('/sales/inventory');
  await expect(
    page.getByRole('table', { name: '현재고' }).getByRole('row', { name: /책상 상판/ }),
  ).toContainText('354,000');
  await page
    .getByRole('group', { name: '재고 보기' })
    .getByRole('button', { name: '장부 대사' })
    .click();
  await expect(
    page.getByRole('table', { name: '재고 장부 대사' }).getByRole('row', { name: /150 제품/ }),
  ).toContainText('일치');
});
