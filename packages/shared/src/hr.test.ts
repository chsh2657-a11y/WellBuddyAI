import { describe, expect, it } from 'vitest';
import { EmployeeInputSchema, HrActionInputSchema, maskResidentNo, parseResidentNo } from './hr.js';

describe('주민등록번호', () => {
  it('세기·성별·외국인을 뒷자리 첫 숫자로 읽는다', () => {
    expect(parseResidentNo('900101-1234567')).toEqual({
      formatted: '900101-1234567',
      birthDate: '1990-01-01',
      gender: 'M',
      foreigner: false,
    });
    expect(parseResidentNo('0502284123456')).toMatchObject({
      formatted: '050228-4123456',
      birthDate: '2005-02-28',
      gender: 'F',
    });
    expect(parseResidentNo('850315-5123456')).toMatchObject({
      birthDate: '1985-03-15',
      gender: 'M',
      foreigner: true,
    });
    expect(parseResidentNo('000229-3123456')).toMatchObject({ birthDate: '2000-02-29' });
  });

  it('없는 날짜·자릿수 오류는 거부한다', () => {
    expect(parseResidentNo('010229-3123456')).toBeNull();
    expect(parseResidentNo('901301-1234567')).toBeNull();
    expect(parseResidentNo('900101-123456')).toBeNull();
    expect(parseResidentNo('90010a-1234567')).toBeNull();
  });

  it('가린 표시는 생년월일과 성별 숫자만 남긴다', () => {
    expect(maskResidentNo('900101-1234567')).toBe('900101-1******');
  });

  it('사원 입력: 하이픈 없이 넣어도 표준 형식으로, 잘못된 번호는 안내', () => {
    const ok = EmployeeInputSchema.parse({
      name: '김하나',
      hireDate: '2026-01-02',
      residentNo: '9001011234567',
    });
    expect(ok).toMatchObject({
      residentNo: '900101-1234567',
      employmentType: 'regular',
      payType: 'monthly',
    });
    const bad = EmployeeInputSchema.safeParse({
      name: '김하나',
      hireDate: '2026-01-02',
      residentNo: '901301-1234567',
    });
    expect(bad.success).toBe(false);
    const order = EmployeeInputSchema.safeParse({
      name: '김하나',
      hireDate: '2026-01-02',
      contractStart: '2026-03-01',
      contractEnd: '2026-02-01',
    });
    expect(order.error?.issues[0]?.message).toBe('계약 종료일이 시작일보다 빠릅니다.');
  });

  it('인사발령: 부서이동은 부서, 승진은 직급이나 직책이 있어야 한다', () => {
    expect(
      HrActionInputSchema.safeParse({ actionDate: '2026-03-01', kind: 'transfer' }).success,
    ).toBe(false);
    expect(
      HrActionInputSchema.safeParse({
        actionDate: '2026-03-01',
        kind: 'promotion',
        toTitle: '팀장',
      }).success,
    ).toBe(true);
    expect(HrActionInputSchema.safeParse({ actionDate: '2026-03-01', kind: 'hire' }).success).toBe(
      false,
    );
  });
});
