import type { LineStep } from '@wellbuddy/shared';
import { describe, expect, it } from 'vitest';
import { headChain, type OrgSnapshot, pickRule, resolveLine } from './line.js';

/** 대표(ceo) ← 본부(hq, 본부장 kim) ← 영업팀(sales, 팀장 park) ← 사원 lee, 회계팀(acct, 부서장 없음) */
const org: OrgSnapshot = {
  departments: new Map([
    ['top', { parentId: null, headUserId: 'ceo' }],
    ['hq', { parentId: 'top', headUserId: 'kim' }],
    ['sales', { parentId: 'hq', headUserId: 'park' }],
    ['acct', { parentId: 'hq', headUserId: null }],
  ]),
  ownerUserId: 'ceo',
};
const step = (
  stage: number,
  kind: LineStep['kind'],
  assignee: LineStep['assignee'],
  userId?: string,
) => ({ stage, kind, assignee, userId: userId ?? null }) as LineStep;
const brief = (r: ReturnType<typeof resolveLine>) =>
  r.steps.map((s) => `${s.stage}:${s.kind}:${s.userId}`);

describe('결재선 배정', () => {
  it('부서장 사슬: 기안자가 부서장이면 한 단계 위가 부서장, 빈 부서장은 건너뛴다', () => {
    expect(headChain(org, { userId: 'lee', departmentId: 'sales' })).toEqual([
      'park',
      'kim',
      'ceo',
    ]);
    expect(headChain(org, { userId: 'park', departmentId: 'sales' })).toEqual(['kim', 'ceo']);
    expect(headChain(org, { userId: 'choi', departmentId: 'acct' })).toEqual(['kim', 'ceo']);
    expect(headChain(org, { userId: 'x', departmentId: null })).toEqual([]);
  });

  it('부서장 → 상위 부서장 → 대표, 참조', () => {
    const tpl = [
      step(1, 'approve', 'dept_head'),
      step(2, 'approve', 'parent_dept_head'),
      step(3, 'approve', 'owner'),
      step(3, 'cc', 'user', 'hr'),
    ];
    expect(brief(resolveLine(tpl, { userId: 'lee', departmentId: 'sales' }, org))).toEqual([
      '1:approve:park',
      '2:approve:kim',
      '3:approve:ceo',
      '3:cc:hr',
    ]);
  });

  it('팀장이 기안하면 본부장·대표로 올라가고, 같은 사람은 마지막 단계에만 남는다', () => {
    const tpl = [
      step(1, 'approve', 'dept_head'),
      step(2, 'approve', 'parent_dept_head'),
      step(3, 'approve', 'owner'),
    ];
    // park: 부서장=kim, 상위=ceo, 대표=ceo → ceo 는 3단계에만
    const r = resolveLine(tpl, { userId: 'park', departmentId: 'sales' }, org);
    expect(brief(r)).toEqual(['1:approve:kim', '2:approve:ceo']);
  });

  it('병렬 합의와 빈 단계 번호 다시 붙이기, 결재자는 참조에서 뺀다', () => {
    const tpl = [
      step(1, 'agree', 'user', 'acct-lead'),
      step(1, 'agree', 'user', 'legal'),
      step(2, 'approve', 'user', 'lee'), // 기안자 본인 → 빠짐
      step(3, 'approve', 'dept_head'),
      step(3, 'cc', 'dept_head'),
      step(4, 'cc', 'user', 'hr'),
    ];
    const r = resolveLine(tpl, { userId: 'lee', departmentId: 'sales' }, org);
    expect(brief(r)).toEqual(['1:agree:acct-lead', '1:agree:legal', '2:approve:park', '2:cc:hr']);
    expect(r.skipped).toEqual([
      {
        stage: 2,
        kind: 'approve',
        assignee: 'user',
        reason: '지정한 사람이 기안자 본인이거나 결재할 수 없습니다',
      },
    ]);
  });

  it('부서가 없거나 결재할 수 없는 사람은 건너뛰고 이유를 남긴다', () => {
    const tpl = [step(1, 'approve', 'dept_head'), step(2, 'approve', 'user', 'gone')];
    const r = resolveLine(tpl, { userId: 'x', departmentId: null }, org, new Set(['ceo']));
    expect(r.steps).toEqual([]);
    expect(r.skipped.map((s) => s.reason)).toEqual([
      '부서장이 없습니다',
      '지정한 사람이 기안자 본인이거나 결재할 수 없습니다',
    ]);
  });
});

describe('전결 규정 고르기', () => {
  const rules = [
    {
      id: 'all-small',
      formId: null,
      minAmount: null,
      maxAmount: 1_000_000,
      priority: 100,
      isActive: true,
    },
    {
      id: 'all-big',
      formId: null,
      minAmount: 1_000_000,
      maxAmount: null,
      priority: 100,
      isActive: true,
    },
    {
      id: 'exp-big',
      formId: 'expense',
      minAmount: 1_000_000,
      maxAmount: null,
      priority: 100,
      isActive: true,
    },
    {
      id: 'exp-huge',
      formId: 'expense',
      minAmount: 10_000_000,
      maxAmount: null,
      priority: 100,
      isActive: true,
    },
    { id: 'off', formId: null, minAmount: null, maxAmount: null, priority: 0, isActive: false },
  ];
  it('금액은 이상·미만, 양식을 정한 규정·좁은 범위를 먼저', () => {
    expect(pickRule(rules, 'expense', 999_999)?.id).toBe('all-small');
    expect(pickRule(rules, 'expense', 1_000_000)?.id).toBe('exp-big');
    expect(pickRule(rules, 'expense', 10_000_000)?.id).toBe('exp-huge');
    expect(pickRule(rules, 'proposal', 5_000_000)?.id).toBe('all-big');
    // 상한은 미만: 100만 원 정확히는 "100만 원 미만" 규정에 들지 않는다
    expect(pickRule([rules[0]!], 'expense', 1_000_000)).toBeNull();
    expect(pickRule([rules[0]!], 'expense', 999_999)?.id).toBe('all-small');
    // 하한은 이상
    expect(pickRule([rules[1]!], 'expense', 999_999)).toBeNull();
  });
  it('우선순위가 먼저, 사용중지 규정은 보지 않는다', () => {
    const urgent = {
      id: 'urgent',
      formId: null,
      minAmount: null,
      maxAmount: null,
      priority: 1,
      isActive: true,
    };
    expect(pickRule([...rules, urgent], 'expense', 10_000_000)?.id).toBe('urgent');
    expect(pickRule([rules[4]!], 'expense', 0)).toBeNull();
  });
});
