import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

/**
 * P4-04 작업지시 · P4-05 생산입고(자재 자동 소모)
 * 생산계획 → 작업지시 → 자재출고(재공품) → 부분 생산입고(재공품 → 제품 전표) → 나머지 입고로 완료
 * → 재고 대사 일치 → 작업지시서 인쇄
 */
test('작업지시: 자재출고 → 생산입고 → 재공품·제품 전표 → 완료 → 작업지시서', async ({ page }) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p4-wo', '바른가구');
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
  await send('post', 'production/plans', { itemId: top.id, planDate: today, qty: 10 });

  // ── 생산계획 → 작업지시 ──
  await page.goto('/production/plans');
  await page
    .getByRole('table', { name: '생산계획' })
    .getByRole('row', { name: /책상 상판/ })
    .getByRole('button', { name: '작업지시' })
    .click();
  const create = page.getByRole('dialog', { name: '작업지시 추가' });
  await expect(create.getByRole('combobox', { name: '품목' })).toHaveValue(/책상 상판/);
  await expect(create.getByLabel('수량(EA)')).toHaveValue('10');
  await create.getByRole('button', { name: '만들기' }).click();
  await expect(page.getByText(/작업지시 WO-\d{8}-001을\(를\) 만들었습니다\./)).toBeVisible();
  await page.waitForURL(/\/production\/work-orders\/[0-9a-f-]{36}$/);
  const detailUrl = page.url();
  const materials = page.getByRole('table', { name: '작업지시 자재' });
  await expect(materials.getByRole('row', { name: /합판/ })).toContainText('15 ㎡');
  await expect(materials.getByRole('row', { name: /볼트/ })).toContainText('40 EA');

  // ── 자재출고: 남은 소요량 전부 → 재공품 304,000 ──
  await page.getByRole('button', { name: '자재출고' }).click();
  const issue = page.getByRole('dialog', { name: '자재출고' });
  await expect(issue.getByLabel('합판 출고 수량')).toHaveValue('15');
  await issue.getByRole('button', { name: '출고' }).click();
  await expect(page.getByText(/자재출고 MI-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('재공품 금액')).toHaveText('304,000원');

  // ── 생산입고 4개: 재공품 × 4 ÷ 10 = 121,600 이 제품으로 ──
  await page.getByRole('button', { name: '생산입고' }).click();
  const receipt = page.getByRole('dialog', { name: '생산입고' });
  await receipt.getByLabel('완성 수량(EA)').fill('4');
  await expect(receipt.getByLabel(/이 입고로 작업지시 완료/)).not.toBeChecked();
  await receipt.getByRole('button', { name: '입고' }).click();
  await expect(page.getByText(/생산입고 MR-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('재공품 금액')).toHaveText('182,400원');
  await expect(page.getByLabel('생산입고 누계')).toHaveText('4 EA');

  // 원가 전표: (차) 150 제품 121,600 / (대) 169 재공품 121,600
  const docs = page.getByRole('table', { name: '생산 문서' });
  await docs
    .getByRole('row', { name: /생산입고/ })
    .getByRole('link', { name: /^\d{4}-\d{2}-\d{2}-\d+$/ })
    .click();
  await expect(page.getByRole('row', { name: /169\s*재공품/ })).toContainText('121,600');
  await expect(page.getByRole('row', { name: /150\s*제품/ })).toContainText('121,600');

  // ── 나머지 6개 입고로 완료 ──
  await page.goto(detailUrl);
  await page.getByRole('button', { name: '생산입고' }).click();
  await expect(receipt.getByLabel('완성 수량(EA)')).toHaveValue('6');
  await expect(receipt.getByLabel(/이 입고로 작업지시 완료/)).toBeChecked();
  await receipt.getByRole('button', { name: '입고' }).click();
  await expect(page.getByText(/생산입고 MR-\d{8}-002을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByText('완료', { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel('재공품 금액')).toHaveText('0원');
  await expect(page.getByRole('button', { name: '다시 열기' })).toBeVisible();
  await snap(page, 'p4-05-work-order');

  // ── 재고: 상판 10개 304,000, 장부 대사 일치 ──
  await page.goto('/sales/inventory');
  await expect(
    page.getByRole('table', { name: '현재고' }).getByRole('row', { name: /책상 상판/ }),
  ).toContainText('304,000');
  await page
    .getByRole('group', { name: '재고 보기' })
    .getByRole('button', { name: '장부 대사' })
    .click();
  const reconcile = page.getByRole('table', { name: '재고 장부 대사' });
  await expect(reconcile.getByRole('row', { name: /150 제품/ })).toContainText('일치');
  await expect(reconcile.getByRole('row', { name: /153 원재료/ })).toContainText('일치');

  // ── 작업지시서 인쇄 ──
  await page.goto(`${detailUrl}/print`);
  const sheet = page.getByRole('article', { name: '작업지시서' });
  await expect(sheet).toContainText(/WO-\d{8}-001/);
  await expect(sheet.getByRole('table', { name: '자재 소요' })).toContainText('합판');
  await expect(sheet.getByRole('table', { name: '자재 소요' })).toContainText('15');
});
