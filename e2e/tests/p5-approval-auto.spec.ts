import { expect, test } from '@playwright/test';
import { inviteMember, signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
const daysAgo = (n: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

/**
 * P5-10 증빙센터 원클릭 지출결의 → P5-09 결재 후 자동 처리
 * 대표가 카드 승인 줄의 [지출결의] → 계정 고르고 상신 → 팀장 승인 → 검토함에 계정·근거가 들어간다
 */
test('증빙센터 [지출결의] → 상신 → 팀장 승인 → 검토함 추천', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  await signupWithCompany(page, 'p5-auto', '바른가구');
  const lead = await inviteMember(
    page,
    async () => (await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage(),
    '박팀장',
    `park-${stamp}@wellbuddy.test`,
    '결재자',
  );

  // ── 준비(API): 조직(영업팀 ← 대표, 팀장 박팀장), 법인카드 승인 내역 ──
  const api = page.request;
  const send = async (method: 'post' | 'patch', path: string, data: object) => {
    const res = await api[method](`/api/${path}`, { data });
    expect(res.status(), `${path} ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as { id: string };
  };
  const members = (await (await api.get('/api/hr/members')).json()) as {
    userId: string;
    email: string;
  }[];
  const userOf = (prefix: string) => members.find((m) => m.email.startsWith(prefix))!.userId;
  const sales = await send('post', 'hr/departments', { name: '영업팀' });
  await send('post', 'hr/employees', {
    name: '김대표',
    hireDate: '2020-01-02',
    userId: userOf('p5-auto'),
    departmentId: sales.id,
  });
  const park = await send('post', 'hr/employees', {
    name: '박팀장',
    hireDate: '2021-01-04',
    userId: userOf('park'),
    departmentId: sales.id,
    title: '팀장',
  });
  await send('patch', `hr/departments/${sales.id}`, { headEmployeeId: park.id });
  const accounts = (await (await api.get('/api/accounts')).json()) as {
    id: string;
    code: string;
  }[];
  const card = await send('post', 'corporate-cards', {
    cardCompany: '0306',
    alias: '법인카드',
    cardNo: '4518123456789012',
    ledgerAccountId: accounts.find((a) => a.code === '253')!.id,
  });
  const upload = await api.post('/api/evidence/uploads/commit', {
    multipart: {
      options: JSON.stringify({ kind: 'card', sourceId: card.id }),
      file: {
        name: 'card.csv',
        mimeType: 'text/csv',
        buffer: csv([
          ['승인일자', '승인시간', '가맹점명', '업종', '승인금액', '승인번호', '승인구분'],
          [daysAgo(2), '19:00', '고깃집 강남점', '일반음식점', '"132,000"', '30010003', '승인'],
        ]),
      },
    },
  });
  expect(upload.status(), await upload.text()).toBe(200);

  // ── 대표: 수집 내역 > 카드 → [지출결의] → 초안(가맹점·금액·증빙) ──
  await page.goto('/evidence/records');
  await page
    .getByRole('group', { name: '증빙 종류' })
    .getByRole('button', { name: '카드' })
    .click();
  const cards = page.getByRole('table', { name: '카드 승인' });
  await cards.getByRole('button', { name: '고깃집 강남점 지출결의' }).click();
  await expect(page.getByText('지출결의서 초안을 만들었습니다.', { exact: false })).toBeVisible();
  await page.waitForURL(/\/approval\/new\?docId=/);
  await expect(page.getByLabel('제목')).toHaveValue(`고깃집 강남점 ${daysAgo(2)}`);
  await expect(page.getByLabel('1행 내용')).toHaveValue('고깃집 강남점');
  await expect(page.getByLabel('1행 금액')).toHaveValue('132,000');
  await expect(page.getByText('증빙 연결됨(카드 승인)')).toBeVisible();
  await page.getByLabel('1행 계정').selectOption({ label: '811 복리후생비' });
  await expect(page.getByLabel('자동 결재선')).toContainText('박팀장');
  await snap(page, 'p5-10-expense-from-card');
  await page.getByRole('button', { name: '상신' }).click();
  await expect(page.getByText(/AP-\d{8}-001 문서를 상신했습니다\./)).toBeVisible();
  await page.waitForURL(/\/approval\/docs\/[0-9a-f-]{36}$/);
  const docNo = (/AP-\d{8}-001/.exec(
    await page
      .getByText(/AP-\d{8}-001/)
      .first()
      .innerText(),
  ) ?? [''])[0];

  // 수집 내역에는 진행 중인 지출결의가 표시되고, 다시 기안할 수 없다
  await page.goto('/evidence/records');
  await page
    .getByRole('group', { name: '증빙 종류' })
    .getByRole('button', { name: '카드' })
    .click();
  await expect(cards.getByRole('link', { name: `지출결의 ${docNo}` })).toContainText('진행 중');
  await expect(cards.getByRole('button', { name: '고깃집 강남점 지출결의' })).toHaveCount(0);

  // ── 박팀장: 결재함 → 승인 → 자동 처리(검토함에 계정과 함께) ──
  await lead.goto('/approval/inbox');
  await lead
    .getByRole('table', { name: '결재함' })
    .getByRole('link', { name: `고깃집 강남점 ${daysAgo(2)}` })
    .click();
  await lead.getByRole('button', { name: '승인' }).click();
  await lead.getByRole('dialog', { name: '승인' }).getByRole('button', { name: '승인' }).click();
  await expect(lead.getByText('승인했습니다. 결재가 끝났습니다.')).toBeVisible();
  await expect(lead.getByLabel('자동 처리 결과')).toContainText(
    '검토함에 카드·현금영수증 1건을 계정과 함께 올렸습니다.',
  );

  // ── 대표: 검토함에 지출결의가 정한 계정·근거 ──
  await page.goto('/evidence/review');
  await expect(page.getByText(`지출결의 ${docNo} 승인`)).toBeVisible();
  await expect(page.getByRole('combobox', { name: /고깃집 강남점.*계정/ })).toHaveValue(
    '811 복리후생비',
  );
  await snap(page, 'p5-09-review-from-approval');
});
