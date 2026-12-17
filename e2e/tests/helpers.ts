import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'abcd1234';

export async function snap(page: Page, name: string) {
  await page.screenshot({ path: `test-results/screens/${name}.png`, fullPage: true });
}

/** 새 사용자로 가입하고 회사를 만든 뒤 대시보드까지 들어간다. */
export async function signupWithCompany(page: Page, prefix: string, company: string) {
  const email = `${prefix}-${Date.now()}@wellbuddy.test`;
  await page.goto('/signup');
  await page.getByLabel('이름').fill('김경리');
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.getByRole('button', { name: '가입하기' }).click();
  await expect(page).toHaveURL(/\/onboarding\/company/);
  await page.getByLabel('회사명').fill(company);
  await page.getByLabel('사업자등록번호').fill('124-81-00998');
  await page.getByRole('button', { name: '회사 만들고 시작하기' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  return email;
}

/**
 * 대표가 화면에서 구성원을 초대하고, 새 브라우저 창에서 그 사람이 가입·수락한다(E2E 훅으로 초대 메일을 읽는다).
 * 돌려주는 page 는 초대받은 사람으로 로그인한 상태다.
 */
export async function inviteMember(
  owner: Page,
  newPage: () => Promise<Page>,
  name: string,
  email: string,
  roleLabel: string,
) {
  await owner.goto('/settings/users');
  await owner.locator('#invite-email').fill(email);
  await owner.locator('#invite-role').selectOption({ label: roleLabel });
  await owner.getByRole('button', { name: '초대 보내기' }).click();
  await expect(owner.getByText(`${email}에 초대 메일을 보냈습니다.`)).toBeVisible();
  let token = '';
  await expect
    .poll(async () => {
      const res = await owner.request.get(`/api/_test/mails?to=${encodeURIComponent(email)}`);
      const mails = (await res.json()) as { text: string }[];
      token = /\/invite\/([\w-]+)/.exec(mails.at(-1)?.text ?? '')?.[1] ?? '';
      return token;
    })
    .not.toBe('');
  const page = await newPage();
  await page.goto('/signup');
  await page.getByLabel('이름').fill(name);
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.getByRole('button', { name: '가입하기' }).click();
  await expect(page).toHaveURL(/\/onboarding\/company/);
  await page.goto(`/invite/${token}`);
  await page.getByRole('button', { name: '초대 수락하기' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  return page;
}
