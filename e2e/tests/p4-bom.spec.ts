import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

/**
 * P4-01 다단계 BOM: 생산 메뉴 → BOM 만들기(부품·수량·로스율) → 반제품을 쓰는 상위 BOM
 * → 다단계 전개(소요량·자재 합계) → 순환 참조 거부 → 역전개
 */
test('다단계 BOM: 반제품·로스율 전개, 순환 참조 거부, 역전개', async ({ page }) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p4-bom', '바른가구');
  const api = page.request;
  for (const [name, kind, unit] of [
    ['사무용 책상', 'product', 'EA'],
    ['책상 상판', 'product', 'EA'],
    ['합판', 'material', '㎡'],
    ['볼트', 'material', 'EA'],
  ]) {
    const res = await api.post('/api/items', { data: { name, kind, unit } });
    expect(res.status(), await res.text()).toBe(201);
  }

  // ── 메뉴: 생산이 열려 있다 ──
  await page.goto('/dashboard');
  await page
    .getByRole('navigation', { name: '주 메뉴' })
    .getByRole('link', { name: '생산' })
    .click();
  await expect(page).toHaveURL(/\/production\/plans/);
  await page
    .getByRole('navigation', { name: '생산 메뉴' })
    .getByRole('link', { name: 'BOM', exact: true })
    .click();
  await expect(page).toHaveURL(/\/production\/boms/);
  await expect(page.getByText('BOM 이 없습니다.', { exact: false })).toBeVisible();

  const line = async (n: number, search: string, name: RegExp, qty: string, loss?: string) => {
    await page.getByRole('combobox', { name: `${n}행 부품` }).fill(search);
    await page.getByRole('option', { name }).click();
    await page.getByLabel(`${n}행 수량`).fill(qty);
    if (loss) await page.getByLabel(`${n}행 로스율`).fill(loss);
  };
  const pick = async (search: string, name: RegExp) => {
    await page.goto('/production/boms');
    await page.getByRole('combobox', { name: 'BOM 만들 품목' }).fill(search);
    await page.getByRole('option', { name }).click();
    await expect(page).toHaveURL(/\/production\/boms\/[0-9a-f-]{36}$/);
  };

  // ── 반제품 BOM: 책상 상판 ← 합판 1.2㎡(로스 10%)·볼트 4 ──
  await pick('상판', /책상 상판/);
  await line(1, '합판', /합판/, '1.2', '10');
  await page.getByRole('button', { name: '줄 추가' }).click();
  await line(2, '볼트', /볼트/, '4');
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('BOM 을 저장했습니다.')).toBeVisible();

  // ── 완제품 BOM: 사무용 책상 ← 책상 상판 1·볼트 8(로스 5%) ──
  await pick('책상', /사무용 책상/);
  await line(1, '상판', /책상 상판/, '1');
  await page.getByRole('button', { name: '줄 추가' }).click();
  await line(2, '볼트', /볼트/, '8', '5');
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('BOM 을 저장했습니다.')).toBeVisible();

  // ── 다단계 전개: 10대 ──
  await page.getByLabel('생산 수량(EA)').fill('10');
  const tree = page.getByRole('table', { name: 'BOM 전개' });
  await expect(tree.getByRole('row', { name: /합판/ })).toContainText('13.2 ㎡');
  await expect(tree.getByRole('row', { name: /책상 상판/ })).toContainText('10 EA');
  const totals = page.getByRole('table', { name: '자재 합계' });
  // 볼트: 상판 10 × 4 = 40 + 책상 10 × 8 × 1.05 = 84
  await expect(totals.getByRole('row', { name: /볼트/ })).toContainText('124 EA');
  await expect(totals.getByRole('row', { name: /책상 상판/ })).toContainText('반제품');
  await snap(page, 'p4-01-bom');

  // ── 순환 참조: 합판의 부품으로 사무용 책상을 넣으면 거부 ──
  await pick('합판', /합판/);
  await line(1, '책상', /사무용 책상/, '1');
  await page.getByRole('button', { name: '저장' }).click();
  await expect(
    page.getByText('순환 참조가 생깁니다: 합판 → 사무용 책상 → 책상 상판 → 합판'),
  ).toBeVisible();
  // 역전개: 합판을 쓰는 상위 품목
  const used = page.getByRole('table', { name: '상위 품목' });
  await expect(used.getByRole('row', { name: /^1 책상 상판/ })).toContainText(
    /합판 1\.2\s*㎡ \/ 1\s*EA/,
  );
  await expect(used.getByRole('row', { name: /^2 사무용 책상/ })).toContainText(
    /책상 상판 1\s*EA \/ 1\s*EA/,
  );

  // ── 목록: 반제품 표시 ──
  await page.getByRole('link', { name: 'BOM 목록' }).click();
  const list = page.getByRole('table', { name: 'BOM 목록' });
  await expect(list.getByRole('row', { name: /책상 상판/ })).toContainText('반제품');
  await expect(list.getByRole('row', { name: /사무용 책상/ })).not.toContainText('반제품');
  await expect(list.getByRole('row')).toHaveCount(3);
});
