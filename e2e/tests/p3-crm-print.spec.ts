import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
/** 1×1 PNG */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('영업 거래처(미수금·영업 이력·일정) → 인쇄양식(로고·입금계좌·열) → 거래명세서', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p3-crm', '영업상사');
  const api = page.request;
  const post = async (path: string, data: object) => {
    const res = await api.post(`/api/${path}`, { data });
    expect(res.status(), `${path} ${await res.text()}`).toBe(201);
    return (await res.json()) as { id: string };
  };
  const customer = await post('partners', { name: '한빛상사', kind: 'customer' });
  const supplier = await post('partners', { name: '대한물산', kind: 'supplier' });
  const toner = await post('items', {
    name: '레이저 토너',
    spec: 'TN-2480',
    unit: 'BOX',
    salesPrice: 55_000,
  });
  await post('trade-docs', {
    kind: 'receipt',
    docDate: today,
    partnerId: supplier.id,
    lines: [{ itemId: toner.id, qty: 10, unitPrice: 40_000 }],
  });
  const sale = await post('trade-docs', {
    kind: 'sale',
    docDate: today,
    partnerId: customer.id,
    lines: [{ itemId: toner.id, qty: 3 }],
  });

  // ── 영업 거래처: 미수금·올해 매출 ──
  await page.goto('/sales');
  await page
    .getByRole('navigation', { name: '영업 메뉴' })
    .getByRole('link', { name: '거래처', exact: true })
    .click();
  const row = page.getByRole('table', { name: '매출처' }).getByRole('row', { name: /한빛상사/ });
  await expect(row).toContainText('181,500'); // 미수금(부가세 포함)
  await expect(row).toContainText('165,000'); // 올해 매출(공급가액)
  await expect(page.getByRole('table', { name: '매출처' })).not.toContainText('대한물산');

  // ── 영업 활동 기록 → 대시보드 일정 → 완료 ──
  await row.getByRole('link', { name: '한빛상사' }).click();
  await page.getByRole('button', { name: '영업 활동 기록' }).click();
  const dialog = page.getByRole('dialog', { name: '영업 활동 기록' });
  await dialog.getByLabel('제목').fill('견적 설명');
  await dialog.getByLabel('다음 할 일', { exact: true }).fill('수정 견적 회신');
  await dialog.getByLabel('다음 할 일 날짜').fill(today);
  await dialog.getByRole('button', { name: '기록' }).click();
  await expect(page.getByText('영업 활동을 기록했습니다.')).toBeVisible();
  await expect(page.getByRole('list', { name: '영업 이력' })).toContainText('견적 설명');
  await snap(page, 'p3-15-customer');

  await page.goto('/dashboard');
  await expect(page.getByText('오늘까지 할 영업 일정')).toBeVisible();
  await expect(page.getByText('수정 견적 회신')).toBeVisible();
  await page.getByRole('link', { name: '한빛상사' }).click();
  await page.getByLabel('수정 견적 회신 완료').click();
  await expect(page.getByLabel('수정 견적 회신 완료')).toBeChecked();
  await expect
    .poll(async () => ((await (await api.get('/api/sales/activities/due')).json()) as []).length)
    .toBe(0);

  // 새 견적서는 거래처가 미리 골라져 있다
  await page.getByRole('link', { name: '새 견적서' }).click();
  await expect(page.getByRole('combobox', { name: '거래처' })).toHaveValue(/한빛상사/);

  // ── 인쇄양식: 로고·입금계좌, 규격 열 끄기 ──
  await page.goto('/settings/print');
  await page.getByLabel('로고 파일').setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: PNG,
  });
  await expect(page.getByRole('img', { name: '로고' })).toBeVisible();
  await page.getByLabel('입금 계좌').fill('국민은행 123-45-6789 예금주 영업상사');
  await page.getByLabel('하단 안내문').fill('항상 감사드립니다.');
  await page.getByLabel('규격 열').click();
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('인쇄양식을 저장했습니다.')).toBeVisible();

  // ── 거래명세서에 반영 ──
  await page.goto(`/sales/docs/${sale.id}/print`);
  const sheet = page.getByRole('article', { name: '거래명세서' });
  await expect(sheet).toContainText('입금 계좌: 국민은행 123-45-6789 예금주 영업상사');
  await expect(sheet).toContainText('항상 감사드립니다.');
  await expect(sheet.getByRole('columnheader', { name: '규격' })).toHaveCount(0);
  await expect(sheet).not.toContainText('TN-2480');
  const logo = sheet.getByRole('img', { name: '회사 로고' });
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await snap(page, 'p3-16-print');
});
