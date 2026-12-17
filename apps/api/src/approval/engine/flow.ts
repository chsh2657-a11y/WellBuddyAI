import type { ApprovalStepKind, ApprovalStepStatus } from '@wellbuddy/shared';

export interface FlowStep {
  id: string;
  stage: number;
  kind: ApprovalStepKind;
  status: ApprovalStepStatus;
}

export interface FlowResult {
  /** 바뀐 단계 상태 */
  changes: Map<string, ApprovalStepStatus>;
  /** 진행 중이면 지금 단계, 끝났으면 null */
  currentStage: number | null;
  outcome: 'in_progress' | 'approved' | 'rejected';
  /** 새로 결재할 차례가 된 단계(알림) */
  nowPending: string[];
  /** 새로 참조로 알릴 단계 */
  nowCc: string[];
}

const decides = (s: FlowStep) => s.kind !== 'cc';

/** 한 단계를 연다: 결재·합의는 차례, 참조는 알림 */
function openStage(steps: FlowStep[], stage: number, changes: Map<string, ApprovalStepStatus>) {
  const nowPending: string[] = [];
  const nowCc: string[] = [];
  for (const s of steps) {
    if (s.stage !== stage) continue;
    if (decides(s)) {
      changes.set(s.id, 'pending');
      nowPending.push(s.id);
    } else if (s.status === 'waiting') {
      changes.set(s.id, 'done');
      nowCc.push(s.id);
    }
  }
  return { nowPending, nowCc };
}

/** 결재·합의가 있는 다음 단계(없으면 null) */
function nextDecisionStage(steps: FlowStep[], after: number): number | null {
  const stages = steps.filter((s) => decides(s) && s.stage > after).map((s) => s.stage);
  return stages.length ? Math.min(...stages) : null;
}

/** 상신: 첫 결재 단계를 연다 */
export function startFlow(steps: FlowStep[]): FlowResult {
  const changes = new Map<string, ApprovalStepStatus>();
  for (const s of steps) changes.set(s.id, 'waiting');
  const first = nextDecisionStage(steps, 0);
  if (first === null) throw new Error('결재·합의 단계가 없습니다');
  // 첫 단계보다 앞의 참조도 함께 알린다
  const nowCc: string[] = [];
  for (const s of steps) {
    if (!decides(s) && s.stage < first) {
      changes.set(s.id, 'done');
      nowCc.push(s.id);
    }
  }
  const opened = openStage(
    steps.map((s) => ({ ...s, status: 'waiting' })),
    first,
    changes,
  );
  return {
    changes,
    currentStage: first,
    outcome: 'in_progress',
    nowPending: opened.nowPending,
    nowCc: [...nowCc, ...opened.nowCc],
  };
}

/**
 * 승인: 그 단계의 결재·합의가 모두 끝나면 다음 단계를 연다. 마지막이면 최종 승인하고
 * 아직 알리지 않은 참조를 모두 알린다.
 */
export function approveStep(steps: FlowStep[], stepId: string): FlowResult {
  const target = steps.find((s) => s.id === stepId);
  if (!target || target.status !== 'pending' || !decides(target)) {
    throw new Error('결재할 차례가 아닌 단계입니다');
  }
  const changes = new Map<string, ApprovalStepStatus>([[stepId, 'approved']]);
  const after = steps.map((s) => (s.id === stepId ? { ...s, status: 'approved' as const } : s));
  const stageOpen = after.some(
    (s) => s.stage === target.stage && decides(s) && s.status === 'pending',
  );
  if (stageOpen) {
    return {
      changes,
      currentStage: target.stage,
      outcome: 'in_progress',
      nowPending: [],
      nowCc: [],
    };
  }
  const next = nextDecisionStage(after, target.stage);
  if (next !== null) {
    const opened = openStage(after, next, changes);
    return { changes, currentStage: next, outcome: 'in_progress', ...opened };
  }
  const nowCc: string[] = [];
  for (const s of after) {
    if (!decides(s) && s.status === 'waiting') {
      changes.set(s.id, 'done');
      nowCc.push(s.id);
    }
  }
  return { changes, currentStage: null, outcome: 'approved', nowPending: [], nowCc };
}

/** 반려: 문서를 끝내고 남은 결재·합의는 건너뛴다(참조도 더 알리지 않는다) */
export function rejectStep(steps: FlowStep[], stepId: string): FlowResult {
  const target = steps.find((s) => s.id === stepId);
  if (!target || target.status !== 'pending' || !decides(target)) {
    throw new Error('결재할 차례가 아닌 단계입니다');
  }
  const changes = new Map<string, ApprovalStepStatus>([[stepId, 'rejected']]);
  for (const s of steps) {
    if (s.id !== stepId && (s.status === 'pending' || s.status === 'waiting')) {
      changes.set(s.id, 'skipped');
    }
  }
  return { changes, currentStage: null, outcome: 'rejected', nowPending: [], nowCc: [] };
}
