import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const kst = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(d);
const today = kst(new Date());
const due = kst(new Date(Date.now() + 30 * 86_400_000));

/**
 * P4-02 생산계획 · P4-03 MRP → 발주 제안
 * 주문서에서 계획 가져오기 → 계획 직접 추가 → MRP 순소요 → 매입처별 발주서 만들기 → 입고 예정 반영
 */
test('생산계획 → MRP 순소요 → 구매 제안으로 발주서 만들기', async ({ page }) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p4-mrp', '바른가구');
  const api = page.request;
  const post = async (path: string, data: object) => {
    const res = await api.post(`/api/${path}`, { data });
    expect(res.status(), `${path} ${await res.text()}`).toBe(201);
    return (await res.json()) as { id: string };
  };
  const desk = await post('items', { name: '사무용 책상', kind: 'product' });
  const top = await post('items', { name: '책상 상판', kind: 'product' });
  const ply = await post('items', {
    name: '합판',
    kind: 'material',
    unit: '㎡',
    safetyStock: 2,
    purchasePrice: 20_000,
  });
  const bolt = await post('items', { name: '볼트', kind: 'material', purchasePrice: 100 });
  const wood = await post('partners', { name: '대한목재', kind: 'supplier' });
  const bolts = await post('partners', { name: '한빛볼트', kind: 'supplier' });
  const customer = await post('partners', { name: '서울가구', kind: 'customer' });
  const putBom = async (itemId: string, lines: object[]) => {
    const res = await api.put(`/api/production/boms/${itemId}`, { data: { lines } });
    expect(res.status(), await res.text()).toBe(200);
  };
  await putBom(top.id, [
    { componentItemId: ply.id, qty: 1.2, lossRate: 10 },
    { componentItemId: bolt.id, qty: 4 },
  ]);
  await putBom(desk.id, [
    { componentItemId: top.id, qty: 1 },
    { componentItemId: bolt.id, qty: 8, lossRate: 5 },
  ]);
  await post('trade-docs', {
    kind: 'receipt',
    docDate: today,
    partnerId: wood.id,
    lines: [{ itemId: ply.id, qty: 4 }],
  });
  await post('trade-docs', {
    kind: 'receipt',
    docDate: today,
    partnerId: bolts.id,
    lines: [{ itemId: bolt.id, qty: 50 }],
  });
  await post('trade-docs', {
    kind: 'sales_order',
    docDate: today,
    dueDate: due,
    partnerId: customer.id,
    lines: [{ itemId: desk.id, qty: 10, unitPrice: 300_000 }],
  });

  // ── 생산계획: 주문에서 가져오기 + 직접 추가 ──
  await page.goto('/production');
  await expect(page).toHaveURL(/\/production\/plans/);
  await page.getByRole('button', { name: '주문에서 가져오기' }).click();
  await expect(page.getByText('주문서에서 생산계획 1건을 가져왔습니다.')).toBeVisible();
  const plans = page.getByRole('table', { name: '생산계획' });
  await expect(plans.getByRole('row', { name: /사무용 책상/ })).toContainText('10 EA');
  await expect(plans.getByRole('row', { name: /사무용 책상/ })).toContainText('서울가구');

  await page.getByRole('button', { name: '생산계획 추가' }).click();
  const dialog = page.getByRole('dialog', { name: '생산계획 추가' });
  await dialog.getByRole('combobox', { name: '품목' }).fill('상판');
  await page.getByRole('option', { name: /책상 상판/ }).click();
  await dialog.getByLabel('납기').fill(due);
  await dialog.getByLabel('수량(EA)').fill('3');
  await dialog.getByLabel('메모').fill('A/S 부품');
  await dialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('생산계획을 저장했습니다.')).toBeVisible();
  await expect(plans.getByRole('row', { name: /책상 상판/ })).toContainText('A/S 부품');

  // ── MRP: 책상 10 → 상판 13 → 볼트·합판 ──
  await page
    .getByRole('navigation', { name: '생산 메뉴' })
    .getByRole('link', { name: '자재소요(MRP)' })
    .click();
  const mrp = page.getByRole('table', { name: '자재소요' });
  await expect(mrp.getByRole('row', { name: /사무용 책상/ })).toContainText('10 EA');
  await expect(mrp.getByRole('row', { name: /책상 상판/ })).toContainText('13 EA');
  // 볼트: 10 × 8 × 1.05 = 84 + 13 × 4 = 52 → 136 − 50
  await expect(mrp.getByRole('row', { name: /볼트/ })).toContainText('86 EA');
  // 합판: 13 × 1.2 × 1.1 = 17.16 + 적정재고 2 − 4
  await expect(mrp.getByRole('row', { name: /합판/ })).toContainText('15.16 ㎡');
  await expect(mrp.getByRole('row', { name: /합판/ })).toContainText('대한목재');
  await snap(page, 'p4-03-mrp');

  // ── 구매 제안 → 발주서 ──
  await page
    .getByRole('region', { name: '대한목재 구매 제안' })
    .getByRole('link', { name: '발주서 만들기' })
    .click();
  await expect(page.getByRole('combobox', { name: '거래처' })).toHaveValue(/대한목재/);
  await expect(page.getByRole('combobox', { name: '1행 품목' })).toHaveValue(/합판/);
  await expect(page.getByLabel('1행 수량')).toHaveValue('15.16');
  // 거래처가 미리 정해진 제안도 단가를 불러온다(품목 구매단가)
  await expect(page.getByLabel('1행 단가')).toHaveValue('20,000');
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText(/발주서 PO-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();

  // 발주 미입고가 입고 예정으로 잡혀 합판은 충분해진다
  await page.goto('/production/mrp');
  await expect(mrp.getByRole('row', { name: /합판/ })).toContainText('충분');
  await expect(mrp.getByRole('row', { name: /합판/ })).toContainText('15.16');
  await expect(page.getByRole('region', { name: '대한목재 구매 제안' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '한빛볼트 구매 제안' })).toBeVisible();

  // ── 계획 완료 → MRP 에서 빠진다 ──
  await page.goto('/production/plans');
  for (const name of [/사무용 책상/, /책상 상판/]) {
    await plans.getByRole('row', { name }).getByRole('button', { name: '완료' }).click();
    await expect(plans.getByRole('row', { name })).toHaveCount(0);
  }
  await page.goto('/production/mrp');
  await expect(page.getByText('진행 중인 생산계획이 없습니다.', { exact: false })).toBeVisible();
});
