'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import {
  APPROVAL_STEP_KIND_LABELS,
  APPROVAL_STEP_KINDS,
  type ApprovalStepKind,
  LEAVE_TYPE_LABELS,
  LEAVE_TYPES,
  type LeaveType,
  OVERTIME_KIND_LABELS,
  OVERTIME_KINDS,
  type OvertimeKind,
} from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { WonInput } from '@/components/won-input';
import { AttachmentsField } from '@/app/(app)/accounting/journals/_components/attachments-field';
import type { AttachedFile } from '@/app/(app)/accounting/journals/_components/types';
import { ApiError, apiFetch } from '@/lib/api';
import { formatWon } from '@/lib/format';
import {
  type ApprovalDoc,
  type ApprovalForm,
  DOCS_KEY,
  FORMS_KEY,
  type LinePreview,
  type Lookups,
  type Person,
  personLabel,
} from '../_lib/approval';
import { StepsLine } from '../settings/settings-view';

/** 기안하기(P5-06): 양식 고르기 → 내용 → 결재선(자동, 직접 고치기) → 임시 저장·상신 */
export function DraftForm({ formId, docId }: { formId?: string; docId?: string }) {
  const forms = useQuery({
    queryKey: FORMS_KEY,
    queryFn: () => apiFetch<ApprovalForm[]>('/approval/forms'),
  });
  const doc = useQuery({
    queryKey: [...DOCS_KEY, docId],
    queryFn: () => apiFetch<ApprovalDoc>(`/approval/docs/${docId}`),
    enabled: !!docId,
  });
  const [picked, setPicked] = useState<string | null>(formId ?? null);
  if (docId && !doc.data) {
    return (
      <p className="text-sm text-muted-foreground">
        {doc.isError ? '문서를 불러오지 못했습니다.' : '불러오는 중…'}
      </p>
    );
  }
  const form = forms.data?.find((f) => f.id === (doc.data?.form.id ?? picked));
  if (!form) {
    return (
      <div className="grid gap-3">
        <h2 className="text-base font-semibold">양식 고르기</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="결재 양식">
          {forms.data
            ?.filter((f) => f.isActive)
            .map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setPicked(f.id)}
                className="grid gap-1 rounded-lg border bg-surface p-4 text-left hover:border-primary"
              >
                <span className="font-semibold">{f.name}</span>
                <span className="text-xs text-muted-foreground">{f.description ?? ''}</span>
              </button>
            ))}
        </div>
      </div>
    );
  }
  return (
    <Editor form={form} doc={doc.data ?? null} onBack={doc.data ? null : () => setPicked(null)} />
  );
}

interface ExpenseLine {
  date: string;
  description: string;
  accountId: string;
  amount: number;
  evidence: { kind: string; id: string } | null;
}
interface PurchaseLine {
  itemId: string;
  qty: string;
  memo: string;
}
interface LineRow {
  stage: string;
  kind: ApprovalStepKind;
  userId: string;
}

const str = (v: unknown) => (v == null ? '' : String(v));
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);

/** 기간 일수(양 끝 포함) */
function daysBetween(start: string, end: string) {
  if (!start || !end || end < start) return 0;
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
}

function Editor({
  form,
  doc,
  onBack,
}: {
  form: ApprovalForm;
  doc: ApprovalDoc | null;
  onBack: (() => void) | null;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const today = todayInKorea();
  const c = (doc?.content ?? {}) as Record<string, unknown>;
  const lookups = useQuery({
    queryKey: ['approval', 'lookups'],
    queryFn: () => apiFetch<Lookups>('/approval/lookups'),
  });
  const approvers = useQuery({
    queryKey: ['approval', 'approvers'],
    queryFn: () => apiFetch<Person[]>('/approval/approvers'),
  });
  const [title, setTitle] = useState(doc?.title ?? '');
  // 지출결의
  const [expenseLines, setExpenseLines] = useState<ExpenseLine[]>(
    ((c.lines as ExpenseLine[] | undefined) ?? []).length && form.kind === 'expense'
      ? (c.lines as ExpenseLine[]).map((l) => ({
          date: l.date,
          description: l.description,
          accountId: str(l.accountId),
          amount: l.amount,
          evidence: l.evidence ?? null,
        }))
      : [{ date: today, description: '', accountId: '', amount: 0, evidence: null }],
  );
  const [memo, setMemo] = useState(str(c.memo));
  // 품의서
  const [body, setBody] = useState(str(c.body));
  const [proposalAmount, setProposalAmount] = useState(num(c.amount));
  // 휴가
  const [leaveType, setLeaveType] = useState<LeaveType>((c.leaveType as LeaveType) ?? 'annual');
  const [startDate, setStartDate] = useState(str(c.startDate) || today);
  const [endDate, setEndDate] = useState(str(c.endDate) || today);
  const [days, setDays] = useState(c.days != null ? String(c.days) : '1');
  const [reason, setReason] = useState(str(c.reason));
  // 구매요청
  const [partnerId, setPartnerId] = useState(str(c.partnerId));
  const [neededBy, setNeededBy] = useState(str(c.neededBy));
  const [purchaseLines, setPurchaseLines] = useState<PurchaseLine[]>(
    form.kind === 'purchase_request' && Array.isArray(c.lines)
      ? (c.lines as { itemId: string; qty: number; memo?: string }[]).map((l) => ({
          itemId: l.itemId,
          qty: String(l.qty),
          memo: l.memo ?? '',
        }))
      : [{ itemId: '', qty: '1', memo: '' }],
  );
  // 연장근무
  const [workDate, setWorkDate] = useState(str(c.workDate) || today);
  const [overtimeKind, setOvertimeKind] = useState<OvertimeKind>(
    (c.kind as OvertimeKind) ?? 'overtime',
  );
  const [hours, setHours] = useState(c.hours != null ? String(c.hours) : '2');
  // 사용자 정의
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(
      Object.entries((c.values as Record<string, unknown>) ?? {}).map(([k, v]) => [k, str(v)]),
    ),
  );
  const [files, setFiles] = useState<AttachedFile[]>(doc?.attachments ?? []);
  // 결재선 직접 정하기
  const [manual, setManual] = useState(!!doc?.manualLine);
  const [lineRows, setLineRows] = useState<LineRow[]>(
    doc?.manualLine?.map((s) => ({ stage: String(s.stage), kind: s.kind, userId: s.user.id })) ??
      [],
  );

  const price = new Map(lookups.data?.items.map((i) => [i.id, i.purchasePrice ?? 0]));
  const amount =
    form.kind === 'expense'
      ? expenseLines.reduce((s, l) => s + (l.amount || 0), 0)
      : form.kind === 'proposal'
        ? proposalAmount
        : form.kind === 'purchase_request'
          ? purchaseLines.reduce(
              (s, l) => s + Math.round((Number(l.qty) || 0) * (price.get(l.itemId) ?? 0)),
              0,
            )
          : form.kind === 'custom'
            ? Number(values[form.fields.find((f) => f.isAmount)?.key ?? ''] ?? 0) || 0
            : 0;

  const preview = useQuery({
    queryKey: ['approval', 'line-preview', form.id, amount],
    queryFn: () =>
      apiFetch<LinePreview>(
        `/approval/line-preview?${new URLSearchParams({ formId: form.id, amount: String(amount) })}`,
      ),
  });

  const content = () => {
    switch (form.kind) {
      case 'expense':
        return {
          lines: expenseLines.map((l) => ({
            date: l.date,
            description: l.description,
            accountId: l.accountId || null,
            amount: l.amount,
            evidence: l.evidence,
          })),
          memo,
        };
      case 'proposal':
        return { body, amount: proposalAmount || null };
      case 'leave':
        return { leaveType, startDate, endDate, days: Number(days), reason };
      case 'purchase_request':
        return {
          partnerId: partnerId || null,
          neededBy,
          lines: purchaseLines.map((l) => ({ itemId: l.itemId, qty: Number(l.qty), memo: l.memo })),
          reason,
        };
      case 'overtime':
        return { workDate, kind: overtimeKind, hours: Number(hours), reason };
      default:
        return {
          values: Object.fromEntries(
            form.fields.map((f) => [
              f.key,
              values[f.key] === undefined || values[f.key] === ''
                ? null
                : f.type === 'money' || f.type === 'number'
                  ? Number(String(values[f.key]).replace(/,/g, ''))
                  : values[f.key]!,
            ]),
          ),
        };
    }
  };
  const line = () =>
    manual
      ? lineRows.map((r) => ({ stage: Number(r.stage) || 1, kind: r.kind, userId: r.userId }))
      : null;

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      if (!doc) {
        return apiFetch<ApprovalDoc>('/approval/docs', {
          method: 'POST',
          json: {
            formId: form.id,
            title,
            content: content(),
            line: line(),
            attachmentIds: files.map((f) => f.id),
            submit,
          },
        });
      }
      const saved = await apiFetch<ApprovalDoc>(`/approval/docs/${doc.id}`, {
        method: 'PATCH',
        json: {
          title,
          content: content(),
          line: line(),
          attachmentIds: files.map((f) => f.id),
        },
      });
      return submit
        ? apiFetch<ApprovalDoc>(`/approval/docs/${doc.id}/submit`, { method: 'POST' })
        : saved;
    },
    onSuccess: async (d, submit) => {
      await queryClient.invalidateQueries({ queryKey: ['approval'] });
      if (submit) {
        toast.success(`${d.docNo} 문서를 상신했습니다.`);
        router.push(`/approval/docs/${d.id}`);
      } else {
        toast.success(`${d.docNo} 문서를 임시 저장했습니다.`);
        if (!doc) router.replace(`/approval/new?docId=${d.id}`);
      }
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const remove = useMutation({
    mutationFn: () => apiFetch(`/approval/docs/${doc!.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['approval'] });
      toast.success('임시 저장한 문서를 지웠습니다.');
      router.push('/approval/inbox?box=drafts');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '지우지 못했습니다.'),
  });

  const accounts = lookups.data?.accounts ?? [];
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(true);
      }}
    >
      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-3">
          <div className="grid gap-1">
            <CardTitle className="text-base">
              {form.name}
              {doc ? (
                <span className="ml-2 text-sm font-normal text-muted-foreground">{doc.docNo}</span>
              ) : null}
            </CardTitle>
            <CardDescription>{form.description ?? ''}</CardDescription>
          </div>
          {onBack ? (
            <Button type="button" variant="ghost" className="ml-auto" onClick={onBack}>
              양식 다시 고르기
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="grid gap-4">
          <FormField id="doc-title" label="제목">
            <Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </FormField>

          {form.kind === 'expense' ? (
            <div className="grid gap-2">
              {expenseLines.map((l, i) => {
                const set = (patch: Partial<ExpenseLine>) =>
                  setExpenseLines((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div
                    key={i}
                    className="grid grid-cols-[9rem_1fr_12rem_9rem_auto] items-end gap-2"
                  >
                    <FormField id={`exp-date-${i}`} label={`${i + 1}행 일자`}>
                      <Input
                        id={`exp-date-${i}`}
                        type="date"
                        value={l.date}
                        onChange={(e) => set({ date: e.target.value })}
                      />
                    </FormField>
                    <FormField id={`exp-desc-${i}`} label={`${i + 1}행 내용`}>
                      <Input
                        id={`exp-desc-${i}`}
                        value={l.description}
                        onChange={(e) => set({ description: e.target.value })}
                      />
                    </FormField>
                    <FormField id={`exp-account-${i}`} label={`${i + 1}행 계정`}>
                      <Select
                        id={`exp-account-${i}`}
                        value={l.accountId}
                        onChange={(e) => set({ accountId: e.target.value })}
                      >
                        <option value="">나중에(회계 담당)</option>
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} {a.name}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                    <FormField id={`exp-amount-${i}`} label={`${i + 1}행 금액`}>
                      <WonInput
                        id={`exp-amount-${i}`}
                        value={l.amount}
                        onValueChange={(v) => set({ amount: v })}
                      />
                    </FormField>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${i + 1}행 삭제`}
                      disabled={expenseLines.length === 1}
                      onClick={() => setExpenseLines((xs) => xs.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                    {l.evidence ? (
                      <p className="col-span-5 -mt-1 text-xs text-muted-foreground">
                        증빙 연결됨(
                        {l.evidence.kind === 'card'
                          ? '카드 승인'
                          : l.evidence.kind === 'receipt'
                            ? '영수증'
                            : '현금영수증'}
                        )
                      </p>
                    ) : null}
                  </div>
                );
              })}
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    setExpenseLines((xs) => [
                      ...xs,
                      { date: today, description: '', accountId: '', amount: 0, evidence: null },
                    ])
                  }
                >
                  <Plus />줄 추가
                </Button>
                <span className="ml-auto text-sm">
                  합계 <b aria-label="지출 합계">{formatWon(amount)}</b>원
                </span>
              </div>
              <FormField id="exp-memo" label="메모">
                <Input id="exp-memo" value={memo} onChange={(e) => setMemo(e.target.value)} />
              </FormField>
            </div>
          ) : null}

          {form.kind === 'proposal' ? (
            <>
              <FormField id="proposal-body" label="품의 내용">
                <textarea
                  id="proposal-body"
                  rows={8}
                  className="rounded-md border bg-surface p-3 text-sm"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </FormField>
              <FormField id="proposal-amount" label="금액(원)" className="w-48">
                <WonInput
                  id="proposal-amount"
                  value={proposalAmount}
                  onValueChange={setProposalAmount}
                />
              </FormField>
            </>
          ) : null}

          {form.kind === 'leave' ? (
            <div className="grid gap-4 sm:grid-cols-4">
              <FormField id="leave-type" label="휴가 종류">
                <Select
                  id="leave-type"
                  value={leaveType}
                  onChange={(e) => {
                    const t = e.target.value as LeaveType;
                    setLeaveType(t);
                    if (t.startsWith('half')) {
                      setEndDate(startDate);
                      setDays('0.5');
                    } else {
                      setDays(String(daysBetween(startDate, endDate)));
                    }
                  }}
                >
                  {LEAVE_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {LEAVE_TYPE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id="leave-start" label="시작일">
                <Input
                  id="leave-start"
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    if (leaveType.startsWith('half')) setEndDate(e.target.value);
                    else setDays(String(daysBetween(e.target.value, endDate)));
                  }}
                />
              </FormField>
              <FormField id="leave-end" label="종료일">
                <Input
                  id="leave-end"
                  type="date"
                  value={endDate}
                  disabled={leaveType.startsWith('half')}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setDays(String(daysBetween(startDate, e.target.value)));
                  }}
                />
              </FormField>
              <FormField id="leave-days" label="일수">
                <Input
                  id="leave-days"
                  inputMode="decimal"
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                />
              </FormField>
              <FormField id="leave-reason" label="사유" className="sm:col-span-4">
                <Input
                  id="leave-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </FormField>
            </div>
          ) : null}

          {form.kind === 'purchase_request' ? (
            <div className="grid gap-2">
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField
                  id="pr-partner"
                  label="거래처"
                  hint="정하면 승인 때 발주서를 바로 만듭니다."
                >
                  <Select
                    id="pr-partner"
                    value={partnerId}
                    onChange={(e) => setPartnerId(e.target.value)}
                  >
                    <option value="">정하지 않음</option>
                    {lookups.data?.partners.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField id="pr-needed" label="필요일">
                  <Input
                    id="pr-needed"
                    type="date"
                    value={neededBy}
                    onChange={(e) => setNeededBy(e.target.value)}
                  />
                </FormField>
              </div>
              {purchaseLines.map((l, i) => {
                const set = (patch: Partial<PurchaseLine>) =>
                  setPurchaseLines((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div key={i} className="grid grid-cols-[1fr_7rem_1fr_auto] items-end gap-2">
                    <FormField id={`pr-item-${i}`} label={`${i + 1}행 품목`}>
                      <Select
                        id={`pr-item-${i}`}
                        value={l.itemId}
                        onChange={(e) => set({ itemId: e.target.value })}
                      >
                        <option value="">선택</option>
                        {lookups.data?.items.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.name} ({it.unit})
                          </option>
                        ))}
                      </Select>
                    </FormField>
                    <FormField id={`pr-qty-${i}`} label={`${i + 1}행 수량`}>
                      <Input
                        id={`pr-qty-${i}`}
                        inputMode="decimal"
                        value={l.qty}
                        onChange={(e) => set({ qty: e.target.value })}
                      />
                    </FormField>
                    <FormField id={`pr-memo-${i}`} label={`${i + 1}행 메모`}>
                      <Input
                        id={`pr-memo-${i}`}
                        value={l.memo}
                        onChange={(e) => set({ memo: e.target.value })}
                      />
                    </FormField>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${i + 1}행 삭제`}
                      disabled={purchaseLines.length === 1}
                      onClick={() => setPurchaseLines((xs) => xs.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                );
              })}
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    setPurchaseLines((xs) => [...xs, { itemId: '', qty: '1', memo: '' }])
                  }
                >
                  <Plus />줄 추가
                </Button>
                <span className="ml-auto text-sm">
                  예상 금액 <b>{formatWon(amount)}</b>원(구매단가 기준)
                </span>
              </div>
              <FormField id="pr-reason" label="사유">
                <Input id="pr-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              </FormField>
            </div>
          ) : null}

          {form.kind === 'overtime' ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField id="ot-date" label="근무일">
                <Input
                  id="ot-date"
                  type="date"
                  value={workDate}
                  onChange={(e) => setWorkDate(e.target.value)}
                />
              </FormField>
              <FormField id="ot-kind" label="구분">
                <Select
                  id="ot-kind"
                  value={overtimeKind}
                  onChange={(e) => setOvertimeKind(e.target.value as OvertimeKind)}
                >
                  {OVERTIME_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {OVERTIME_KIND_LABELS[k]}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id="ot-hours" label="시간">
                <Input
                  id="ot-hours"
                  inputMode="decimal"
                  value={hours}
                  onChange={(e) => setHours(e.target.value)}
                />
              </FormField>
              <FormField id="ot-reason" label="사유" className="sm:col-span-3">
                <Input id="ot-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              </FormField>
            </div>
          ) : null}

          {form.kind === 'custom' ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {form.fields.map((f) => {
                const id = `field-${f.key}`;
                const v = values[f.key] ?? '';
                const set = (x: string) => setValues((s) => ({ ...s, [f.key]: x }));
                return (
                  <FormField
                    key={f.key}
                    id={id}
                    label={`${f.label}${f.required ? ' *' : ''}`}
                    className={f.type === 'textarea' ? 'sm:col-span-2' : undefined}
                  >
                    {f.type === 'textarea' ? (
                      <textarea
                        id={id}
                        rows={5}
                        className="rounded-md border bg-surface p-3 text-sm"
                        value={v}
                        onChange={(e) => set(e.target.value)}
                      />
                    ) : f.type === 'select' ? (
                      <Select id={id} value={v} onChange={(e) => set(e.target.value)}>
                        <option value="">선택</option>
                        {f.options?.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </Select>
                    ) : f.type === 'money' ? (
                      <WonInput
                        id={id}
                        value={Number(v) || 0}
                        onValueChange={(n) => set(n ? String(n) : '')}
                      />
                    ) : (
                      <Input
                        id={id}
                        type={f.type === 'date' ? 'date' : 'text'}
                        inputMode={f.type === 'number' ? 'decimal' : undefined}
                        value={v}
                        onChange={(e) => set(e.target.value)}
                      />
                    )}
                  </FormField>
                );
              })}
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <span className="text-sm font-medium">첨부</span>
            <AttachmentsField
              files={files}
              onAdd={(added) => setFiles((xs) => [...xs, ...added])}
              onRemove={(f) => setFiles((xs) => xs.filter((x) => x.id !== f.id))}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-3">
          <div className="grid gap-1">
            <CardTitle className="text-base">결재선</CardTitle>
            <CardDescription>
              {manual
                ? '직접 정한 결재선으로 상신합니다. 같은 단계의 결재·합의는 동시에 진행합니다.'
                : '전결 규정에 따라 자동으로 잡힙니다. 상신할 때의 조직도로 다시 확인합니다.'}
            </CardDescription>
          </div>
          <label className="ml-auto flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={manual}
              onChange={(e) => {
                setManual(e.target.checked);
                if (e.target.checked && !lineRows.length) {
                  setLineRows(
                    preview.data?.steps.map((s) => ({
                      stage: String(s.stage),
                      kind: s.kind,
                      userId: s.user.id,
                    })) ?? [{ stage: '1', kind: 'approve', userId: '' }],
                  );
                }
              }}
            />
            결재선 직접 정하기
          </label>
        </CardHeader>
        <CardContent>
          {manual ? (
            <div className="grid gap-2">
              {lineRows.map((r, i) => {
                const set = (patch: Partial<LineRow>) =>
                  setLineRows((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div key={i} className="grid grid-cols-[5rem_7rem_1fr_auto] items-end gap-2">
                    <FormField id={`line-stage-${i}`} label={`${i + 1}번 단계`}>
                      <Input
                        id={`line-stage-${i}`}
                        inputMode="numeric"
                        value={r.stage}
                        onChange={(e) => set({ stage: e.target.value })}
                      />
                    </FormField>
                    <FormField id={`line-kind-${i}`} label={`${i + 1}번 종류`}>
                      <Select
                        id={`line-kind-${i}`}
                        value={r.kind}
                        onChange={(e) => set({ kind: e.target.value as ApprovalStepKind })}
                      >
                        {APPROVAL_STEP_KINDS.map((k) => (
                          <option key={k} value={k}>
                            {APPROVAL_STEP_KIND_LABELS[k]}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                    <FormField id={`line-user-${i}`} label={`${i + 1}번 결재자`}>
                      <Select
                        id={`line-user-${i}`}
                        value={r.userId}
                        onChange={(e) => set({ userId: e.target.value })}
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
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${i + 1}번 결재자 빼기`}
                      onClick={() => setLineRows((xs) => xs.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                );
              })}
              <Button
                type="button"
                variant="outline"
                className="justify-self-start"
                onClick={() =>
                  setLineRows((xs) => [
                    ...xs,
                    {
                      stage: String(Math.max(0, ...xs.map((x) => Number(x.stage) || 0)) + 1),
                      kind: 'approve',
                      userId: '',
                    },
                  ])
                }
              >
                <Plus />
                결재자 추가
              </Button>
            </div>
          ) : preview.data ? (
            <div className="grid gap-1 text-sm" aria-label="자동 결재선">
              {preview.data.steps.length ? (
                <StepsLine
                  steps={preview.data.steps.map((s) => ({ ...s, label: personLabel(s.user) }))}
                />
              ) : (
                <span className="text-danger">
                  결재할 사람이 없습니다. 결재선을 직접 정하거나 조직도의 부서장을 확인해 주세요.
                </span>
              )}
              {preview.data.template ? (
                <span className="text-xs text-muted-foreground">
                  결재선: {preview.data.template.name}
                </span>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2">
        {doc ? (
          <Button
            type="button"
            variant="ghost"
            className="text-danger"
            onClick={() => confirm('임시 저장한 문서를 지울까요?') && remove.mutate()}
          >
            삭제
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="ml-auto"
          disabled={save.isPending}
          onClick={() => save.mutate(false)}
        >
          임시 저장
        </Button>
        <Button type="submit" disabled={save.isPending}>
          상신
        </Button>
      </div>
    </form>
  );
}
