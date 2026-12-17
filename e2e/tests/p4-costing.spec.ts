import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
const month = today.slice(0, 7);

/**
 * P4-08 제조원가 계산: 생산입고 → 노무비 전표 → 원가 계산(가공비 배부) → 제품별 원가·원가 대체 전표
 * → 제조원가명세서 → 재고 대사 일치
 */
test('원가 계산: 가공비 배부 → 원가 대체 전표 → 제조원가명세서 → 재고 대사', async ({ page }) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p4-cost', '바른가구');
  const api = page.request;
  const send = async (method: 'post' | 'put', path: string, data: object) => {
    const res = await api[method](`/api/${path}`, { data });
    expect(res.status(), `${path} ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as { id: string };
  };
  const top = await send('post', 'items', { name: '책상 상판', kind: 'product' });
  const ply = await send('post', 'items', { name: '합판', kind: 'material', unit: '㎡' });
  const supplier = await send('post', 'partners', { name: '대한목재', kind: 'supplier' });
  await send('put', `production/boms/${top.id}`, {
    lines: [{ componentItemId: ply.id, qty: 1.5 }],
  });
  await send('post', 'trade-docs', {
    kind: 'receipt',
    docDate: today,
    partnerId: supplier.id,
    lines: [{ itemId: ply.id, qty: 30, unitPrice: 20_000 }],
  });
  const wo = await send('post', 'production/work-orders', {
    itemId: top.id,
    qty: 10,
    startDate: today,
  });
  await send('post', `production/work-orders/${wo.id}/receipts`, {
    docDate: today,
    qty: 10,
    complete: true,
  });
  const accounts = (await (await api.get('/api/accounts')).json()) as {
    id: string;
    code: string;
  }[];
  const acc = (code: string) => accounts.find((a) => a.code === code)!.id;
  await send('post', 'journals', {
    entry: {
      entryDate: today,
      description: '생산직 급여',
      lines: [
        { accountId: acc('503'), debit: 100_000, credit: 0 },
        { accountId: acc('101'), debit: 0, credit: 100_000 },
      ],
    },
    status: 'posted',
  });

  // ── 원가계산 탭 ──
  await page.goto('/production');
  await page
    .getByRole('navigation', { name: '생산 메뉴' })
    .getByRole('link', { name: '원가계산' })
    .click();
  await expect(page.getByLabel('월', { exact: true })).toHaveValue(month);
  await expect(
    page.getByRole('table', { name: '가공비' }).getByRole('row', { name: /503 급여\(제조\)/ }),
  ).toContainText('100,000');
  const receipts = page.getByRole('table', { name: '생산입고 원가' });
  await expect(receipts.getByRole('row', { name: /책상 상판/ })).toContainText('300,000');
  await expect(page.getByText('미계산')).toBeVisible();

  await page.getByRole('button', { name: '원가 계산 실행' }).click();
  await expect(page.getByText(`${month} 원가 계산을 마쳤습니다.`)).toBeVisible();
  await expect(page.getByText('계산됨')).toBeVisible();
  await expect(receipts.getByRole('row', { name: /책상 상판/ })).toContainText('400,000');
  const products = page.getByRole('table', { name: '제품별 원가' });
  await expect(products.getByRole('row', { name: /책상 상판/ })).toContainText('40,000');
  await snap(page, 'p4-08-costing');

  // ── 원가 대체 전표: (차) 169 재공품 / (대) 503 급여(제조) ──
  await page.getByRole('link', { name: /^원가 대체 전표/ }).click();
  await expect(page.getByRole('row', { name: /169\s*재공품/ })).toContainText('100,000');
  await expect(page.getByRole('row', { name: /503\s*급여\(제조\)/ })).toContainText('100,000');

  // ── 제조원가명세서 ──
  await page.goto(`/production/costing/statement?from=${month}&to=${month}`);
  const sheet = page.getByRole('article', { name: '제조원가명세서' });
  await expect(sheet.getByRole('row', { name: /Ⅰ\. 재료비/ })).toContainText('300,000');
  await expect(sheet.getByRole('row', { name: /Ⅱ\. 노무비/ })).toContainText('100,000');
  await expect(sheet.getByRole('row', { name: /Ⅳ\. 당기총제조비용/ })).toContainText('400,000');
  await expect(sheet.getByRole('row', { name: /당기제품제조원가/ })).toContainText('400,000');
  await expect(page.getByRole('alert').filter({ hasText: '대체하지 않은 가공비' })).toHaveCount(0);

  // ── 재고 대사: 제품 400,000 = 장부, 재공품도 장부와 같다 ──
  await page.goto('/sales/inventory');
  await page
    .getByRole('group', { name: '재고 보기' })
    .getByRole('button', { name: '장부 대사' })
    .click();
  const reconcile = page.getByRole('table', { name: '재고 장부 대사' });
  await expect(reconcile.getByRole('row', { name: /150 제품/ })).toContainText('400,000');
  await expect(reconcile.getByRole('row', { name: /150 제품/ })).toContainText('일치');
  await expect(page.getByText('차이 있음')).toHaveCount(0);
});
