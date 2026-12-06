import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

/**
 * P4-07 공정별 진행관리: 공정 마스터 → 품목 공정 순서(라우팅) → 작업지시 공정 → 공정 실적(앞 공정 제한)
 * → 진행 보드 → 마지막 공정 양품으로 생산입고
 */
test('공정 마스터 → 라우팅 → 공정 실적 → 진행 보드 → 생산입고', async ({ page }) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p4-proc', '바른가구');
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

  // ── 공정 마스터 ──
  await page.goto('/production/processes');
  for (const name of ['재단', '조립']) {
    await page.getByRole('button', { name: '공정 추가' }).click();
    const dialog = page.getByRole('dialog', { name: '공정 추가' });
    await dialog.getByLabel('공정명').fill(name);
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByText('공정을 저장했습니다.').first()).toBeVisible();
    await expect(dialog).toHaveCount(0);
  }
  const master = page.getByRole('table', { name: '공정 마스터' });
  await expect(master.getByRole('row', { name: /재단/ })).toContainText('P01');
  await expect(master.getByRole('row', { name: /조립/ })).toContainText('P02');

  // ── 품목 공정 순서(라우팅): BOM 화면 ──
  await page.goto(`/production/boms/${top.id}`);
  const routing = page.getByRole('table', { name: '공정 순서' });
  await expect(routing).toBeVisible();
  await page.getByRole('button', { name: '공정 추가' }).click();
  await page.getByRole('button', { name: '공정 추가' }).click();
  await page.getByLabel('1번째 공정', { exact: true }).selectOption({ label: 'P01 재단' });
  await page.getByLabel('2번째 공정', { exact: true }).selectOption({ label: 'P02 조립' });
  await page.getByRole('button', { name: '공정 순서 저장' }).click();
  await expect(page.getByText('공정 순서를 저장했습니다.')).toBeVisible();

  // ── 작업지시: 공정이 복사된다 ──
  const wo = await send('post', 'production/work-orders', {
    itemId: top.id,
    qty: 10,
    startDate: today,
  });
  await page.goto(`/production/work-orders/${wo.id}`);
  const stepsTable = page.getByRole('table', { name: '작업지시 공정' });
  await expect(stepsTable.getByRole('row', { name: /재단/ })).toContainText('대기');
  await expect(stepsTable.getByRole('row', { name: /조립/ })).toContainText('대기');

  // 재단 10(불량 1)
  await stepsTable
    .getByRole('row', { name: /재단/ })
    .getByRole('button', { name: '실적 등록' })
    .click();
  let dialog = page.getByRole('dialog', { name: '재단 실적 등록' });
  await dialog.getByLabel('양품').fill('10');
  await dialog.getByLabel('불량').fill('1');
  await dialog.getByLabel('작업자').fill('김재단');
  await dialog.getByRole('button', { name: '등록' }).click();
  await expect(page.getByText('재단 실적을 등록했습니다.')).toBeVisible();
  await expect(stepsTable.getByRole('row', { name: /재단/ })).toContainText('완료');
  await expect(stepsTable.getByRole('row', { name: /재단/ })).toContainText('1 (9.1%)');

  // 조립: 앞 공정 양품보다 많이는 안 된다
  await stepsTable
    .getByRole('row', { name: /조립/ })
    .getByRole('button', { name: '실적 등록' })
    .click();
  dialog = page.getByRole('dialog', { name: '조립 실적 등록' });
  await expect(dialog.getByLabel('양품')).toHaveValue('10');
  await dialog.getByLabel('양품').fill('12');
  await dialog.getByRole('button', { name: '등록' }).click();
  await expect(
    page.getByText('앞 공정(재단) 양품 10개보다 많이 진행할 수 없습니다.'),
  ).toBeVisible();
  await dialog.getByLabel('양품').fill('6');
  await dialog.getByRole('button', { name: '등록' }).click();
  await expect(page.getByText('조립 실적을 등록했습니다.')).toBeVisible();
  await expect(stepsTable.getByRole('row', { name: /조립/ })).toContainText('진행');
  await expect(page.getByRole('table', { name: '공정 실적' })).toContainText('김재단');

  // ── 진행 보드 ──
  await page.goto('/production/processes');
  const board = page.getByRole('table', { name: '공정 진행 보드' });
  await expect(board.getByLabel('재단 완료 10EA')).toBeVisible();
  await expect(board.getByLabel('조립 진행 6EA')).toBeVisible();
  await snap(page, 'p4-07-process');

  // ── 마지막 공정 양품(6)이 생산입고 기본 수량 ──
  await page.goto(`/production/work-orders/${wo.id}`);
  await page.getByRole('button', { name: '생산입고' }).click();
  const receipt = page.getByRole('dialog', { name: '생산입고' });
  await expect(receipt.getByLabel('완성 수량(EA)')).toHaveValue('6');
  await expect(receipt).toContainText('마지막 공정(조립) 양품 중 입고하지 않은 수량 6EA');
  await expect(receipt.getByLabel(/이 입고로 작업지시 완료/)).not.toBeChecked();
  await receipt.getByRole('button', { name: '입고' }).click();
  await expect(page.getByText(/생산입고 MR-\d{8}-001을\(를\) 저장했습니다\./)).toBeVisible();
  await expect(page.getByLabel('생산입고 누계')).toHaveText('6 EA');
});
