import type { ApprovalStepKind, LineAssigneeType, LineStep } from '@wellbuddy/shared';

/** 결재선을 사람으로 바꾸는 데 필요한 조직 정보 */
export interface OrgSnapshot {
  /** 부서: 상위 부서와 부서장(로그인 사용자 id, 없으면 null) */
  departments: ReadonlyMap<string, { parentId: string | null; headUserId: string | null }>;
  /** 대표 관리자 */
  ownerUserId: string | null;
}

export interface Drafter {
  userId: string;
  /** 기안자의 부서(사원 인사카드). 없으면 부서장을 찾지 못한다 */
  departmentId: string | null;
}

export interface ResolvedStep {
  stage: number;
  kind: ApprovalStepKind;
  userId: string;
  assignee: LineAssigneeType;
}

export interface LineResolution {
  steps: ResolvedStep[];
  /** 사람을 찾지 못해 빠진 단계(화면 안내용) */
  skipped: { stage: number; kind: ApprovalStepKind; assignee: LineAssigneeType; reason: string }[];
}

/**
 * 기안자 부서에서 위로 올라가며 만나는 부서장(기안자 본인·중복 제외).
 * [0] 이 "부서장", [1] 이 "상위 부서장"이다. 기안자가 부서장이면 자연히 한 단계 위가 부서장이 된다.
 */
export function headChain(org: OrgSnapshot, drafter: Drafter): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let cur = drafter.departmentId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const d = org.departments.get(cur);
    if (!d) break;
    if (d.headUserId && d.headUserId !== drafter.userId && !chain.includes(d.headUserId)) {
      chain.push(d.headUserId);
    }
    cur = d.parentId;
  }
  return chain;
}

const SKIP_REASON: Record<LineAssigneeType, string> = {
  dept_head: '부서장이 없습니다',
  parent_dept_head: '상위 부서장이 없습니다',
  owner: '대표 관리자가 없거나 기안자 본인입니다',
  user: '지정한 사람이 기안자 본인이거나 결재할 수 없습니다',
};

/**
 * 결재선 템플릿을 기안자 기준으로 사람에게 배정한다.
 * - 기안자 본인은 결재선에 넣지 않는다.
 * - 같은 사람이 결재·합의에 여러 번 나오면 마지막(가장 높은) 단계에만 남긴다.
 * - 결재·합의를 맡은 사람은 참조에서 뺀다. 참조끼리 겹치면 하나만 남긴다.
 * - 사람이 없어 빈 단계는 빼고 단계 번호를 1부터 다시 붙인다.
 * @param eligible 결재할 수 있는 사용자(회사 구성원). 없으면 검사하지 않는다
 */
export function resolveLine(
  template: readonly LineStep[],
  drafter: Drafter,
  org: OrgSnapshot,
  eligible?: ReadonlySet<string>,
): LineResolution {
  const chain = headChain(org, drafter);
  const skipped: LineResolution['skipped'] = [];
  const raw: ResolvedStep[] = [];
  for (const s of [...template].sort((a, b) => a.stage - b.stage)) {
    const userId =
      s.assignee === 'dept_head'
        ? chain[0]
        : s.assignee === 'parent_dept_head'
          ? chain[1]
          : s.assignee === 'owner'
            ? org.ownerUserId
            : s.userId;
    if (!userId || userId === drafter.userId || (eligible && !eligible.has(userId))) {
      skipped.push({
        stage: s.stage,
        kind: s.kind,
        assignee: s.assignee,
        reason: SKIP_REASON[s.assignee],
      });
      continue;
    }
    raw.push({ stage: s.stage, kind: s.kind, userId, assignee: s.assignee });
  }
  // 결재·합의: 같은 사람은 마지막 단계에만
  const deciders = raw.filter((s) => s.kind !== 'cc');
  const lastStage = new Map<string, number>();
  for (const s of deciders)
    lastStage.set(s.userId, Math.max(lastStage.get(s.userId) ?? 0, s.stage));
  const kept = new Set<string>();
  const decided: ResolvedStep[] = [];
  for (const s of deciders) {
    if (lastStage.get(s.userId) !== s.stage || kept.has(s.userId)) continue;
    kept.add(s.userId);
    decided.push(s);
  }
  const cc: ResolvedStep[] = [];
  for (const s of raw.filter((x) => x.kind === 'cc')) {
    if (kept.has(s.userId) || cc.some((c) => c.userId === s.userId)) continue;
    cc.push(s);
  }
  // 빈 단계를 빼고 1부터 다시 번호를 붙인다(참조만 남은 단계는 앞 단계와 함께 알린다)
  const decisionStages = [...new Set(decided.map((s) => s.stage))].sort((a, b) => a - b);
  const renumber = new Map(decisionStages.map((st, i) => [st, i + 1]));
  const steps = decided.map((s) => ({ ...s, stage: renumber.get(s.stage)! }));
  for (const c of cc) {
    // 참조는 그 단계 이하의 마지막 결재 단계에 붙인다(없으면 1단계)
    const at = decisionStages.filter((st) => st <= c.stage).at(-1);
    steps.push({ ...c, stage: at ? renumber.get(at)! : 1 });
  }
  steps.sort((a, b) => a.stage - b.stage || Number(a.kind === 'cc') - Number(b.kind === 'cc'));
  return { steps, skipped };
}

export interface RuleLike {
  id: string;
  formId: string | null;
  minAmount: number | null;
  maxAmount: number | null;
  priority: number;
  isActive: boolean;
}

/**
 * 전결 규정 고르기: 양식(비면 모든 양식)과 금액 범위(이상·미만)가 맞는 규정 중
 * 우선순위가 작은 것 → 같은 우선순위면 양식을 정한 규정 → 하한이 큰 규정(더 좁은 범위).
 */
export function pickRule<T extends RuleLike>(
  rules: readonly T[],
  formId: string,
  amount: number,
): T | null {
  const hits = rules.filter(
    (r) =>
      r.isActive &&
      (r.formId === null || r.formId === formId) &&
      (r.minAmount === null || amount >= r.minAmount) &&
      (r.maxAmount === null || amount < r.maxAmount),
  );
  hits.sort(
    (a, b) =>
      a.priority - b.priority ||
      Number(b.formId !== null) - Number(a.formId !== null) ||
      (b.minAmount ?? -1) - (a.minAmount ?? -1),
  );
  return hits[0] ?? null;
}
