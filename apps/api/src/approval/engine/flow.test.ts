import { describe, expect, it } from 'vitest';
import { approveStep, type FlowResult, type FlowStep, rejectStep, startFlow } from './flow.js';

/** 1단계: 합의 a·b(병렬)+참조 c, 2단계: 결재 d, 3단계: 결재 e + 참조 f */
const line: FlowStep[] = [
  { id: 'a', stage: 1, kind: 'agree', status: 'waiting' },
  { id: 'b', stage: 1, kind: 'agree', status: 'waiting' },
  { id: 'c', stage: 1, kind: 'cc', status: 'waiting' },
  { id: 'd', stage: 2, kind: 'approve', status: 'waiting' },
  { id: 'e', stage: 3, kind: 'approve', status: 'waiting' },
  { id: 'f', stage: 3, kind: 'cc', status: 'waiting' },
];
const apply = (steps: FlowStep[], r: FlowResult) =>
  steps.map((s) => ({ ...s, status: r.changes.get(s.id) ?? s.status }));
const state = (steps: FlowStep[]) => steps.map((s) => `${s.id}:${s.status}`).join(' ');

describe('결재 진행', () => {
  it('상신 → 병렬 합의 → 순차 결재 → 최종 승인, 참조는 단계에 이르면 알린다', () => {
    let r = startFlow(line);
    let s = apply(line, r);
    expect(state(s)).toBe('a:pending b:pending c:done d:waiting e:waiting f:waiting');
    expect([r.nowPending, r.nowCc]).toEqual([['a', 'b'], ['c']]);

    r = approveStep(s, 'a');
    s = apply(s, r);
    // b 가 남아 1단계 그대로
    expect([r.currentStage, r.nowPending]).toEqual([1, []]);
    r = approveStep(s, 'b');
    s = apply(s, r);
    expect([r.currentStage, r.nowPending]).toEqual([2, ['d']]);
    r = approveStep(s, 'd');
    s = apply(s, r);
    expect([r.currentStage, r.nowPending, r.nowCc]).toEqual([3, ['e'], ['f']]);
    r = approveStep(s, 'e');
    s = apply(s, r);
    expect(r.outcome).toBe('approved');
    expect(state(s)).toBe('a:approved b:approved c:done d:approved e:approved f:done');
  });

  it('반려하면 남은 결재·합의·참조를 건너뛴다', () => {
    let s = apply(line, startFlow(line));
    const r = rejectStep(s, 'b');
    s = apply(s, r);
    expect(r.outcome).toBe('rejected');
    expect(state(s)).toBe('a:skipped b:rejected c:done d:skipped e:skipped f:skipped');
  });

  it('차례가 아닌 단계·참조는 처리할 수 없다', () => {
    const s = apply(line, startFlow(line));
    expect(() => approveStep(s, 'd')).toThrow();
    expect(() => approveStep(s, 'c')).toThrow();
    expect(() => rejectStep(s, 'e')).toThrow();
    expect(() => startFlow([{ id: 'x', stage: 1, kind: 'cc', status: 'waiting' }])).toThrow();
  });

  it('마지막 단계 뒤의 참조는 최종 승인 때 알린다', () => {
    const steps: FlowStep[] = [
      { id: 'a', stage: 1, kind: 'approve', status: 'waiting' },
      { id: 'z', stage: 2, kind: 'cc', status: 'waiting' },
    ];
    const s = apply(steps, startFlow(steps));
    expect(state(s)).toBe('a:pending z:waiting');
    const r = approveStep(s, 'a');
    expect([r.outcome, r.nowCc]).toEqual(['approved', ['z']]);
    expect(state(apply(s, r))).toBe('a:approved z:done');
  });
});
