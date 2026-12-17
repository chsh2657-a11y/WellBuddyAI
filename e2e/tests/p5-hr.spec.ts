import { expect, test } from '@playwright/test';
import { signupWithCompany, snap } from './helpers.js';

test.describe.configure({ mode: 'serial' });

/**
 * P5-01 인사카드 · P5-02 조직도·인사발령
 * 메뉴 → 조직(본부 ← 팀) → 사원 추가 → 주민번호·계좌 입력(가린 값 → 원문 보기) → 부양가족
 * → 부서이동 발령 → 발령 대장 → 부서장 지정
 */
test('인사: 조직도 → 사원 인사카드(개인정보 암호화) → 부양가족 → 인사발령 → 부서장', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signupWithCompany(page, 'p5-hr', '바른가구');

  // ── 메뉴: 인사·그룹웨어가 열려 있다 ──
  await page.goto('/dashboard');
  await page
    .getByRole('navigation', { name: '주 메뉴' })
    .getByRole('link', { name: '인사·그룹웨어' })
    .click();
  await expect(page).toHaveURL(/\/hr\/employees/);
  await expect(page.getByText('사원이 없습니다.', { exact: false })).toBeVisible();

  // ── 조직: 경영지원본부 ← 영업팀 ──
  await page
    .getByRole('navigation', { name: '인사 메뉴' })
    .getByRole('link', { name: '조직도' })
    .click();
  const addDept = async (name: string, parent?: string) => {
    await page.getByRole('button', { name: '부서 추가' }).click();
    const dialog = page.getByRole('dialog', { name: '부서 추가' });
    await dialog.getByLabel('부서명').fill(name);
    if (parent) await dialog.getByLabel('상위 부서').selectOption({ label: parent });
    await dialog.getByRole('button', { name: '저장' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('listitem', { name })).toBeVisible();
  };
  await addDept('경영지원본부');
  await addDept('영업팀', '경영지원본부');
  await expect(page.getByRole('listitem', { name: '영업팀' })).toContainText('D02');

  // ── 사원 추가 → 인사카드 ──
  await page
    .getByRole('navigation', { name: '인사 메뉴' })
    .getByRole('link', { name: '사원' })
    .click();
  await page.getByRole('button', { name: '사원 추가' }).click();
  const add = page.getByRole('dialog', { name: '사원 추가' });
  await add.getByLabel('이름').fill('박팀장');
  await add.getByLabel('부서').selectOption({ label: '　영업팀' });
  await add.getByLabel('직급').fill('과장');
  await add.getByLabel('직책').fill('팀장');
  await add.getByLabel('이메일').fill('park@p5-hr.local');
  await add.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('사원 박팀장(E0001)을(를) 등록했습니다.')).toBeVisible();
  await page.waitForURL(/\/hr\/employees\/[0-9a-f-]{36}$/);
  const cardUrl = page.url();
  await expect(page.getByRole('heading', { name: /박팀장/ })).toBeVisible();

  // ── 주민번호·계좌: 저장 후 가린 값, [원문 보기]로 원문 ──
  await page.getByRole('button', { name: '인사카드 수정' }).click();
  const edit = page.getByRole('dialog', { name: '인사카드 수정' });
  await edit.getByLabel('주민등록번호').fill('8803151234567');
  await edit.getByLabel('은행').fill('국민은행');
  await edit.getByLabel('계좌번호').fill('123-45-678901');
  await edit.getByLabel('고용 형태').selectOption({ label: '정규직' });
  await edit.getByLabel('월 기본급(원)').fill('4200000');
  await edit.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('인사카드를 저장했습니다.')).toBeVisible();
  await expect(page.getByLabel('주민등록번호', { exact: true })).toHaveText('880315-1******');
  await expect(page.getByLabel('계좌번호', { exact: true })).toHaveText('****8901');
  await expect(page.getByText('1988-03-15 · 남')).toBeVisible();
  await expect(page.getByText('4,200,000원')).toBeVisible();
  await page.getByRole('button', { name: '원문 보기' }).click();
  await expect(page.getByLabel('주민등록번호', { exact: true })).toHaveText('880315-1234567');
  await expect(page.getByLabel('계좌번호', { exact: true })).toHaveText('123-45-678901');
  await page.getByRole('button', { name: '가리기' }).click();
  await expect(page.getByLabel('주민등록번호', { exact: true })).toHaveText('880315-1******');

  // ── 부양가족 ──
  await page.getByRole('button', { name: '가족 추가' }).click();
  const dep = page.getByRole('dialog', { name: '부양가족 추가' });
  await dep.getByLabel('관계').selectOption({ label: '자녀' });
  await dep.getByLabel('이름').fill('박아이');
  await dep.getByLabel('주민등록번호').fill('1505054123456');
  await dep.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('부양가족을 추가했습니다.')).toBeVisible();
  const deps = page.getByRole('table', { name: '부양가족' });
  await expect(deps.getByRole('row', { name: /박아이/ })).toContainText('150505-4******');
  await expect(deps.getByRole('row', { name: /박아이/ })).toContainText('2015-05-05');

  // ── 인사발령: 영업팀 → 경영지원본부 ──
  await page.getByRole('button', { name: '발령 등록' }).click();
  const action = page.getByRole('dialog', { name: '발령 등록' });
  await action.getByLabel('발령 구분').selectOption({ label: '부서이동' });
  await action.getByLabel('옮길 부서').selectOption({ label: '경영지원본부' });
  await action.getByRole('button', { name: '등록' }).click();
  await expect(page.getByText('부서이동 발령을 등록했습니다.')).toBeVisible();
  const history = page.getByRole('table', { name: '발령 이력' });
  await expect(history.getByRole('row', { name: /부서이동/ })).toContainText(
    '영업팀 → 경영지원본부',
  );
  await expect(page.getByText(/경영지원본부 · 과장 · 팀장/)).toBeVisible();
  await snap(page, 'p5-01-employee-card');

  // 발령 대장
  await page
    .getByRole('navigation', { name: '인사 메뉴' })
    .getByRole('link', { name: '인사발령' })
    .click();
  const book = page.getByRole('table', { name: '인사발령 대장' });
  await expect(book.getByRole('row', { name: /부서이동/ })).toContainText('박팀장');
  await expect(book.getByRole('row', { name: /입사/ })).toContainText('박팀장');

  // ── 조직도: 경영지원본부 부서장 = 박팀장 ──
  await page
    .getByRole('navigation', { name: '인사 메뉴' })
    .getByRole('link', { name: '조직도' })
    .click();
  const hq = page.getByRole('listitem', { name: '경영지원본부' });
  await hq.getByRole('button', { name: '수정' }).click();
  const deptDialog = page.getByRole('dialog', { name: '부서 수정' });
  await deptDialog.getByLabel('부서장').selectOption({ label: '박팀장 (경영지원본부)' });
  await deptDialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('부서를 저장했습니다.').last()).toBeVisible();
  await expect(hq).toContainText('부서장');
  await expect(hq.getByRole('link', { name: /박팀장/ })).toBeVisible();
  await snap(page, 'p5-02-org');

  // 인사카드에서 다시 확인
  await page.goto(cardUrl);
  await expect(page.getByText('경영지원본부 · 과장 · 팀장')).toBeVisible();
});
