'use client';

import {
  APPROVAL_STEP_KIND_LABELS,
  APPROVAL_STEP_KINDS,
  type ApprovalStepKind,
  FORM_FIELD_TYPE_LABELS,
  FORM_FIELD_TYPES,
  type FormFieldType,
  LINE_ASSIGNEE_TYPE_LABELS,
  LINE_ASSIGNEE_TYPES,
  type LineAssigneeType,
} from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { WonInput } from '@/components/won-input';
import { ApiError, apiFetch } from '@/lib/api';
import { formatWon } from '@/lib/format';
import { can, useSession } from '@/lib/session';
import {
  type ApprovalForm,
  type ApprovalRule,
  FORMS_KEY,
  type LinePreview,
  type LineTemplate,
  type Person,
  personLabel,
  RULES_KEY,
  TEMPLATES_KEY,
} from '../_lib/approval';

const useForms = () =>
  useQuery({ queryKey: FORMS_KEY, queryFn: () => apiFetch<ApprovalForm[]>('/approval/forms') });
const useTemplates = () =>
  useQuery({
    queryKey: TEMPLATES_KEY,
    queryFn: () => apiFetch<LineTemplate[]>('/approval/line-templates'),
  });
const useApprovers = () =>
  useQuery({
    queryKey: ['approval', 'approvers'],
    queryFn: () => apiFetch<Person[]>('/approval/approvers'),
  });

const errorToast = (fallback: string) => (e: unknown) =>
  toast.error(e instanceof ApiError ? e.message : fallback);

/** 전자결재 설정(P5-03·04·05): 양식·결재선 템플릿·전결 규정, 내 결재선 미리보기 */
export function SettingsView() {
  const { data: session } = useSession();
  const writable = can(session, 'approval.settings', 'write');
  return (
    <div className="grid gap-4">
      <PreviewCard />
      <RulesCard writable={writable} />
      <TemplatesCard writable={writable} />
      <FormsCard writable={writable} />
    </div>
  );
}

/** 결재선을 한 줄로: 1 결재 박팀장 → 2 결재 김대표 · 참조 이사원 */
export function StepsLine({
  steps,
}: {
  steps: { stage: number; kind: ApprovalStepKind; kindLabel: string; label: string }[];
}) {
  const stages = [...new Set(steps.map((s) => s.stage))].sort((a, b) => a - b);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {stages.map((st, i) => (
        <span key={st} className="inline-flex flex-wrap items-center gap-1">
          {i > 0 ? <span className="text-muted-foreground">→</span> : null}
          {steps
            .filter((s) => s.stage === st)
            .map((s, j) => (
              <Badge
                key={j}
                variant={s.kind === 'cc' ? 'muted' : s.kind === 'agree' ? 'warning' : 'default'}
              >
                {st} {s.kindLabel} {s.label}
              </Badge>
            ))}
        </span>
      ))}
    </span>
  );
}

function PreviewCard() {
  const forms = useForms();
  const [formId, setFormId] = useState('');
  const [amount, setAmount] = useState(0);
  const selected = formId || forms.data?.[0]?.id || '';
  const preview = useQuery({
    queryKey: ['approval', 'line-preview', selected, amount],
    queryFn: () =>
      apiFetch<LinePreview>(
        `/approval/line-preview?${new URLSearchParams({ formId: selected, amount: String(amount) })}`,
      ),
    enabled: !!selected,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">결재선 미리보기</CardTitle>
        <CardDescription>
          내가 이 양식·금액으로 기안하면 잡힐 결재선입니다(전결 규정 → 양식 기본 결재선 → 부서장).
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <FormField id="preview-form" label="양식" className="w-48">
            <Select id="preview-form" value={selected} onChange={(e) => setFormId(e.target.value)}>
              {forms.data
                ?.filter((f) => f.isActive)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
            </Select>
          </FormField>
          <FormField id="preview-amount" label="금액(원)" className="w-44">
            <WonInput id="preview-amount" value={amount} onValueChange={setAmount} />
          </FormField>
        </div>
        {preview.data ? (
          <div className="grid gap-1 text-sm" aria-label="미리 본 결재선">
            <div>
              {preview.data.steps.length ? (
                <StepsLine
                  steps={preview.data.steps.map((s) => ({ ...s, label: personLabel(s.user) }))}
                />
              ) : (
                <span className="text-danger">결재할 사람이 없습니다.</span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {preview.data.template
                ? `결재선: ${preview.data.template.name}${preview.data.rule ? ' (전결 규정)' : ' (양식 기본)'}`
                : '맞는 규정이 없어 부서장 결재로 잡았습니다.'}
              {preview.data.skipped.length
                ? ` · 빠진 단계: ${preview.data.skipped.map((s) => `${s.assigneeLabel}(${s.reason})`).join(', ')}`
                : ''}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ── 전결 규정 ────────────────────────────────────────────

function RulesCard({ writable }: { writable: boolean }) {
  const [editing, setEditing] = useState<ApprovalRule | 'new' | null>(null);
  const rules = useQuery({
    queryKey: RULES_KEY,
    queryFn: () => apiFetch<ApprovalRule[]>('/approval/rules'),
  });
  const range = (r: ApprovalRule) =>
    r.minAmount == null && r.maxAmount == null
      ? '금액 무관'
      : `${r.minAmount != null ? `${formatWon(r.minAmount)}원 이상` : ''}${
          r.minAmount != null && r.maxAmount != null ? ' ' : ''
        }${r.maxAmount != null ? `${formatWon(r.maxAmount)}원 미만` : ''}`;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">전결 규정</CardTitle>
          <CardDescription>
            양식·금액에 맞는 결재선을 자동으로 정합니다. 우선순위 숫자가 작은 규정을 먼저 봅니다.
          </CardDescription>
        </div>
        {writable ? (
          <Button className="ml-auto" onClick={() => setEditing('new')}>
            <Plus />
            규정 추가
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="전결 규정" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-28 pl-5">양식</TableHead>
              <TableHead className="min-w-48">금액</TableHead>
              <TableHead className="min-w-32">결재선</TableHead>
              <TableHead className="w-20">순위</TableHead>
              <TableHead className="min-w-24">메모</TableHead>
              <TableHead className="w-20 pr-5">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rules.data?.map((r) => (
              <TableRow
                key={r.id}
                className={writable ? 'cursor-pointer' : undefined}
                onClick={() => writable && setEditing(r)}
              >
                <TableCell className="pl-5">{r.form?.name ?? '모든 양식'}</TableCell>
                <TableCell>{range(r)}</TableCell>
                <TableCell>{r.template.name}</TableCell>
                <TableCell className="tabular-nums">{r.priority}</TableCell>
                <TableCell>{r.memo ?? ''}</TableCell>
                <TableCell className="pr-5">
                  {r.isActive ? (
                    <Badge variant="success">사용</Badge>
                  ) : (
                    <Badge variant="muted">중지</Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {rules.data && rules.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                  전결 규정이 없습니다. 규정이 없으면 양식 기본 결재선, 그것도 없으면 부서장이
                  결재합니다.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {editing ? (
        <RuleDialog
          key={editing === 'new' ? 'new' : editing.id}
          rule={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

function RuleDialog({ rule, onClose }: { rule: ApprovalRule | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const forms = useForms();
  const templates = useTemplates();
  const [formId, setFormId] = useState(rule?.form?.id ?? '');
  const [minAmount, setMinAmount] = useState(rule?.minAmount ?? 0);
  const [maxAmount, setMaxAmount] = useState(rule?.maxAmount ?? 0);
  const [templateId, setTemplateId] = useState(rule?.template.id ?? '');
  const [priority, setPriority] = useState(String(rule?.priority ?? 100));
  const [memo, setMemo] = useState(rule?.memo ?? '');
  const [isActive, setIsActive] = useState(rule?.isActive ?? true);
  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: ['approval'] });
    toast.success(message);
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        formId: formId || null,
        minAmount: minAmount || null,
        maxAmount: maxAmount || null,
        templateId,
        priority: Number(priority) || 0,
        memo,
        isActive,
      };
      return rule
        ? apiFetch(`/approval/rules/${rule.id}`, { method: 'PATCH', json: body })
        : apiFetch('/approval/rules', { method: 'POST', json: body });
    },
    onSuccess: () => done('전결 규정을 저장했습니다.'),
    onError: errorToast('저장하지 못했습니다.'),
  });
  const remove = useMutation({
    mutationFn: () => apiFetch(`/approval/rules/${rule!.id}`, { method: 'DELETE' }),
    onSuccess: () => done('전결 규정을 삭제했습니다.'),
    onError: errorToast('삭제하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{rule ? '전결 규정 수정' : '전결 규정 추가'}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="rule-form" label="양식">
              <Select id="rule-form" value={formId} onChange={(e) => setFormId(e.target.value)}>
                <option value="">모든 양식</option>
                {forms.data?.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="rule-template" label="결재선">
              <Select
                id="rule-template"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                <option value="">선택</option>
                {templates.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="rule-min" label="금액 이상(원)" hint="비우면 제한 없음">
              <WonInput id="rule-min" value={minAmount} onValueChange={setMinAmount} />
            </FormField>
            <FormField id="rule-max" label="금액 미만(원)" hint="비우면 제한 없음">
              <WonInput id="rule-max" value={maxAmount} onValueChange={setMaxAmount} />
            </FormField>
            <FormField id="rule-priority" label="우선순위">
              <Input
                id="rule-priority"
                inputMode="numeric"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              />
            </FormField>
            <FormField id="rule-memo" label="메모">
              <Input id="rule-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
            </FormField>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            사용
          </label>
          <DialogFooter className="sm:justify-between">
            {rule ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => confirm('이 규정을 삭제할까요?') && remove.mutate()}
              >
                삭제
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                닫기
              </Button>
              <Button type="submit" disabled={save.isPending}>
                저장
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── 결재선 템플릿 ────────────────────────────────────────

function TemplatesCard({ writable }: { writable: boolean }) {
  const [editing, setEditing] = useState<LineTemplate | 'new' | null>(null);
  const templates = useTemplates();
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">결재선 템플릿</CardTitle>
          <CardDescription>
            같은 단계의 결재·합의는 동시에, 단계는 차례로 진행합니다. 부서장은 기안자 기준으로
            조직도에서 찾습니다.
          </CardDescription>
        </div>
        {writable ? (
          <Button className="ml-auto" onClick={() => setEditing('new')}>
            <Plus />
            결재선 추가
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="결재선 템플릿">
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-32 pl-5">이름</TableHead>
              <TableHead className="min-w-80">단계</TableHead>
              <TableHead className="w-20 pr-5">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {templates.data?.map((t) => (
              <TableRow
                key={t.id}
                className={writable ? 'cursor-pointer' : undefined}
                onClick={() => writable && setEditing(t)}
              >
                <TableCell className="pl-5 font-medium">{t.name}</TableCell>
                <TableCell>
                  <StepsLine
                    steps={t.steps.map((s) => ({
                      ...s,
                      label: s.user ? personLabel(s.user) : s.assigneeLabel,
                    }))}
                  />
                </TableCell>
                <TableCell className="pr-5">
                  {t.isActive ? (
                    <Badge variant="success">사용</Badge>
                  ) : (
                    <Badge variant="muted">중지</Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {templates.data && templates.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="py-6 text-center text-muted-foreground">
                  결재선이 없습니다. 예: "팀장 전결"(1단계 부서장), "팀장 → 대표"(1단계 부서장,
                  2단계 대표).
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {editing ? (
        <TemplateDialog
          key={editing === 'new' ? 'new' : editing.id}
          template={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

interface StepDraft {
  stage: string;
  kind: ApprovalStepKind;
  assignee: LineAssigneeType;
  userId: string;
}

function TemplateDialog({
  template,
  onClose,
}: {
  template: LineTemplate | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const approvers = useApprovers();
  const [name, setName] = useState(template?.name ?? '');
  const [isActive, setIsActive] = useState(template?.isActive ?? true);
  const [steps, setSteps] = useState<StepDraft[]>(
    template?.steps.map((s) => ({
      stage: String(s.stage),
      kind: s.kind,
      assignee: s.assignee,
      userId: s.user?.id ?? '',
    })) ?? [{ stage: '1', kind: 'approve', assignee: 'dept_head', userId: '' }],
  );
  const update = (i: number, patch: Partial<StepDraft>) =>
    setSteps((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: ['approval'] });
    toast.success(message);
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        isActive,
        steps: steps.map((s) => ({
          stage: Number(s.stage) || 1,
          kind: s.kind,
          assignee: s.assignee,
          userId: s.assignee === 'user' ? s.userId || null : null,
        })),
      };
      return template
        ? apiFetch(`/approval/line-templates/${template.id}`, { method: 'PATCH', json: body })
        : apiFetch('/approval/line-templates', { method: 'POST', json: body });
    },
    onSuccess: () => done('결재선을 저장했습니다.'),
    onError: errorToast('저장하지 못했습니다.'),
  });
  const remove = useMutation({
    mutationFn: () => apiFetch(`/approval/line-templates/${template!.id}`, { method: 'DELETE' }),
    onSuccess: () => done('결재선을 삭제했습니다.'),
    onError: errorToast('삭제하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{template ? '결재선 수정' : '결재선 추가'}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <FormField id="tpl-name" label="이름">
            <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
          <div className="grid gap-2">
            {steps.map((s, i) => (
              <div key={i} className="grid grid-cols-[4rem_6rem_8rem_1fr_auto] items-end gap-2">
                <FormField id={`tpl-stage-${i}`} label={`${i + 1}행 단계`}>
                  <Input
                    id={`tpl-stage-${i}`}
                    inputMode="numeric"
                    value={s.stage}
                    onChange={(e) => update(i, { stage: e.target.value })}
                  />
                </FormField>
                <FormField id={`tpl-kind-${i}`} label={`${i + 1}행 종류`}>
                  <Select
                    id={`tpl-kind-${i}`}
                    value={s.kind}
                    onChange={(e) => update(i, { kind: e.target.value as ApprovalStepKind })}
                  >
                    {APPROVAL_STEP_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {APPROVAL_STEP_KIND_LABELS[k]}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField id={`tpl-assignee-${i}`} label={`${i + 1}행 결재자`}>
                  <Select
                    id={`tpl-assignee-${i}`}
                    value={s.assignee}
                    onChange={(e) => update(i, { assignee: e.target.value as LineAssigneeType })}
                  >
                    {LINE_ASSIGNEE_TYPES.map((a) => (
                      <option key={a} value={a}>
                        {LINE_ASSIGNEE_TYPE_LABELS[a]}
                      </option>
                    ))}
                  </Select>
                </FormField>
                {s.assignee === 'user' ? (
                  <FormField id={`tpl-user-${i}`} label={`${i + 1}행 사람`}>
                    <Select
                      id={`tpl-user-${i}`}
                      value={s.userId}
                      onChange={(e) => update(i, { userId: e.target.value })}
                    >
                      <option value="">선택</option>
                      {approvers.data?.map((p) => (
                        <option key={p.id} value={p.id}>
                          {personLabel(p)}
                          {p.department ? ` (${p.department})` : ''}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                ) : (
                  <span />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${i + 1}행 삭제`}
                  disabled={steps.length === 1}
                  onClick={() => setSteps((xs) => xs.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              className="justify-self-start"
              onClick={() =>
                setSteps((xs) => [
                  ...xs,
                  {
                    stage: String(Math.max(0, ...xs.map((x) => Number(x.stage) || 0)) + 1),
                    kind: 'approve',
                    assignee: 'owner',
                    userId: '',
                  },
                ])
              }
            >
              <Plus />
              단계 추가
            </Button>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            사용
          </label>
          <DialogFooter className="sm:justify-between">
            {template ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => confirm('이 결재선을 삭제할까요?') && remove.mutate()}
              >
                삭제
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                닫기
              </Button>
              <Button type="submit" disabled={save.isPending}>
                저장
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── 결재 양식 ────────────────────────────────────────────

function FormsCard({ writable }: { writable: boolean }) {
  const [editing, setEditing] = useState<ApprovalForm | 'new' | null>(null);
  const forms = useForms();
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">결재 양식</CardTitle>
          <CardDescription>
            기본 양식 5종은 결재가 끝나면 전표 초안·발주서·근태로 이어집니다. 그 밖의 문서는 사용자
            정의 양식으로 만듭니다.
          </CardDescription>
        </div>
        {writable ? (
          <Button className="ml-auto" onClick={() => setEditing('new')}>
            <Plus />
            양식 추가
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="결재 양식" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-32 pl-5">양식</TableHead>
              <TableHead className="w-28">구분</TableHead>
              <TableHead className="min-w-32">기본 결재선</TableHead>
              <TableHead className="min-w-48">설명</TableHead>
              <TableHead className="w-20 pr-5">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {forms.data?.map((f) => (
              <TableRow
                key={f.id}
                className={writable ? 'cursor-pointer' : undefined}
                onClick={() => writable && setEditing(f)}
              >
                <TableCell className="pl-5 font-medium">{f.name}</TableCell>
                <TableCell>{f.builtin ? '기본' : '사용자 정의'}</TableCell>
                <TableCell>{f.defaultTemplate?.name ?? '—'}</TableCell>
                <TableCell className="whitespace-normal text-muted-foreground">
                  {f.description ?? ''}
                </TableCell>
                <TableCell className="pr-5">
                  {f.isActive ? (
                    <Badge variant="success">사용</Badge>
                  ) : (
                    <Badge variant="muted">중지</Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      {editing ? (
        <FormDialog
          key={editing === 'new' ? 'new' : editing.id}
          form={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

interface FieldDraft {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options: string;
  isAmount: boolean;
}

function FormDialog({ form, onClose }: { form: ApprovalForm | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const templates = useTemplates();
  const custom = !form || !form.builtin;
  const [name, setName] = useState(form?.name ?? '');
  const [description, setDescription] = useState(form?.description ?? '');
  const [defaultTemplateId, setDefaultTemplateId] = useState(form?.defaultTemplate?.id ?? '');
  const [isActive, setIsActive] = useState(form?.isActive ?? true);
  const [fields, setFields] = useState<FieldDraft[]>(
    form?.fields.map((f) => ({ ...f, options: (f.options ?? []).join(', ') })) ?? [
      { key: '', label: '', type: 'text', required: true, options: '', isAmount: false },
    ],
  );
  const update = (i: number, patch: Partial<FieldDraft>) =>
    setFields((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        description,
        defaultTemplateId: defaultTemplateId || null,
        isActive,
        ...(custom
          ? {
              fields: fields.map((f) => ({
                key: f.key || null,
                label: f.label,
                type: f.type,
                required: f.required,
                isAmount: f.type === 'money' && f.isAmount,
                ...(f.type === 'select'
                  ? {
                      options: f.options
                        .split(',')
                        .map((o) => o.trim())
                        .filter(Boolean),
                    }
                  : {}),
              })),
            }
          : {}),
      };
      return form
        ? apiFetch(`/approval/forms/${form.id}`, { method: 'PATCH', json: body })
        : apiFetch('/approval/forms', { method: 'POST', json: body });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['approval'] });
      toast.success('양식을 저장했습니다.');
      onClose();
    },
    onError: errorToast('저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{form ? '양식 수정' : '양식 추가'}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="form-name" label="양식 이름">
              <Input id="form-name" value={name} onChange={(e) => setName(e.target.value)} />
            </FormField>
            <FormField id="form-template" label="기본 결재선" hint="전결 규정에 맞는 것이 없을 때">
              <Select
                id="form-template"
                value={defaultTemplateId}
                onChange={(e) => setDefaultTemplateId(e.target.value)}
              >
                <option value="">부서장 결재</option>
                {templates.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          <FormField id="form-desc" label="설명">
            <Input
              id="form-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </FormField>
          {custom ? (
            <div className="grid gap-2">
              <span className="text-sm font-medium">항목</span>
              {fields.map((f, i) => (
                <div
                  key={i}
                  className="grid grid-cols-[1fr_7rem_1fr_auto_auto_auto] items-end gap-2"
                >
                  <FormField id={`field-label-${i}`} label={`${i + 1}행 항목`}>
                    <Input
                      id={`field-label-${i}`}
                      value={f.label}
                      onChange={(e) => update(i, { label: e.target.value })}
                    />
                  </FormField>
                  <FormField id={`field-type-${i}`} label={`${i + 1}행 형식`}>
                    <Select
                      id={`field-type-${i}`}
                      value={f.type}
                      onChange={(e) => update(i, { type: e.target.value as FormFieldType })}
                    >
                      {FORM_FIELD_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {FORM_FIELD_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  {f.type === 'select' ? (
                    <FormField id={`field-options-${i}`} label={`${i + 1}행 보기(쉼표)`}>
                      <Input
                        id={`field-options-${i}`}
                        value={f.options}
                        onChange={(e) => update(i, { options: e.target.value })}
                      />
                    </FormField>
                  ) : (
                    <span />
                  )}
                  <label className="flex items-center gap-1 pb-2 text-xs">
                    <input
                      type="checkbox"
                      checked={f.required}
                      onChange={(e) => update(i, { required: e.target.checked })}
                    />
                    필수
                  </label>
                  <label className="flex items-center gap-1 pb-2 text-xs">
                    <input
                      type="checkbox"
                      checked={f.isAmount}
                      disabled={f.type !== 'money'}
                      onChange={(e) => update(i, { isAmount: e.target.checked })}
                    />
                    전결 금액
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`${i + 1}행 항목 삭제`}
                    disabled={fields.length === 1}
                    onClick={() => setFields((xs) => xs.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                className="justify-self-start"
                onClick={() =>
                  setFields((xs) => [
                    ...xs,
                    {
                      key: '',
                      label: '',
                      type: 'text',
                      required: false,
                      options: '',
                      isAmount: false,
                    },
                  ])
                }
              >
                <Plus />
                항목 추가
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">기본 양식은 정해진 항목을 씁니다.</p>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            사용
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              저장
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
