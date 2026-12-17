'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import {
  DEPENDENT_RELATION_LABELS,
  DEPENDENT_RELATIONS,
  type DependentRelation,
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  GENDER_LABELS,
  HR_ACTION_INPUT_KINDS,
  HR_ACTION_KIND_LABELS,
  HR_INVITABLE_ROLES,
  PAY_TYPE_LABELS,
  PAY_TYPES,
  ROLE_LABELS,
} from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Eye, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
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
  type Employee,
  type EmployeeBrief,
  EMPLOYEES_KEY,
  flattenDepartments,
  type OrgChart,
  ORG_KEY,
  rankLabel,
} from '../../_lib/hr';
import { STATUS_BADGE } from '../employees-view';

interface Sensitive {
  residentNo: string | null;
  bankAccount: string | null;
  dependents: { id: string; residentNo: string | null }[];
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children || '—'}</dd>
    </div>
  );
}

/** 인사카드(P5-01): 기본·개인정보·근로계약·부양가족·인사발령 */
export function EmployeeCard({ id }: { id: string }) {
  const { data: session } = useSession();
  const writable = can(session, 'hr', 'write');
  const queryClient = useQueryClient();
  const key = [...EMPLOYEES_KEY, 'detail', id];
  const emp = useQuery({ queryKey: key, queryFn: () => apiFetch<Employee>(`/hr/employees/${id}`) });
  const [editing, setEditing] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [dependentOpen, setDependentOpen] = useState(false);
  const [actionOpen, setActionOpen] = useState(false);
  const [secret, setSecret] = useState<Sensitive | null>(null);

  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: ['hr'] });
    toast.success(message);
  };
  const reveal = useMutation({
    mutationFn: () => apiFetch<Sensitive>(`/hr/employees/${id}/sensitive`),
    onSuccess: setSecret,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '불러오지 못했습니다.'),
  });
  const removeDependent = useMutation({
    mutationFn: (dependentId: string) =>
      apiFetch(`/hr/employees/${id}/dependents/${dependentId}`, { method: 'DELETE' }),
    onSuccess: () => done('부양가족을 삭제했습니다.'),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '삭제하지 못했습니다.'),
  });
  const cancelAction = useMutation({
    mutationFn: (actionId: string) =>
      apiFetch(`/hr/employees/${id}/actions/${actionId}`, { method: 'DELETE' }),
    onSuccess: () => done('인사발령을 취소했습니다.'),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '취소하지 못했습니다.'),
  });

  const e = emp.data;
  if (!e) {
    return (
      <p className="text-sm text-muted-foreground">
        {emp.isError ? '인사카드를 불러오지 못했습니다.' : '불러오는 중…'}
      </p>
    );
  }
  const lastAction = e.actions[0];
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/hr/employees">
            <ArrowLeft />
            사원 목록
          </Link>
        </Button>
        <h2 className="text-lg font-semibold">
          {e.name} <span className="text-sm font-normal text-muted-foreground">{e.empNo}</span>
        </h2>
        <Badge variant={STATUS_BADGE[e.status]}>{e.statusLabel}</Badge>
        <span className="text-sm text-muted-foreground">
          {[e.department?.name, rankLabel(e)].filter(Boolean).join(' · ')}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {writable && !e.linked && e.status !== 'resigned' ? (
            <Button variant="outline" onClick={() => setInviting(true)}>
              로그인 초대
            </Button>
          ) : null}
          {writable ? <Button onClick={() => setEditing(true)}>인사카드 수정</Button> : null}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">기본 정보</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-4">
            <Info label="입사일">{e.hireDate}</Info>
            <Info label="퇴사일">{e.resignDate}</Info>
            <Info label="휴대전화">{e.phone}</Info>
            <Info label="이메일">{e.email}</Info>
            <Info label="로그인 사용자">
              {e.user ? `${e.user.name} (${e.user.email})` : '연결 안 됨'}
            </Info>
            {!e.restricted ? (
              <>
                <Info label="생년월일·성별">
                  {e.birthDate
                    ? `${e.birthDate}${e.gender ? ` · ${GENDER_LABELS[e.gender]}` : ''}`
                    : ''}
                </Info>
                <Info label="주소">{e.address}</Info>
                <Info label="메모">{e.memo}</Info>
              </>
            ) : null}
          </dl>
          {e.restricted ? (
            <p className="mt-4 text-xs text-muted-foreground">
              개인정보·근로계약은 인사 담당자와 본인만 볼 수 있습니다.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {!e.restricted ? (
        <>
          <Card>
            <CardHeader className="flex-row flex-wrap items-center gap-3">
              <div className="grid gap-1">
                <CardTitle className="text-base">개인정보·급여 계좌</CardTitle>
                <CardDescription>
                  주민등록번호·계좌번호는 암호화해 저장합니다. 원문을 보면 감사로그에 남습니다.
                </CardDescription>
              </div>
              {writable ? (
                <Button
                  variant="outline"
                  className="ml-auto"
                  onClick={() => (secret ? setSecret(null) : reveal.mutate())}
                >
                  <Eye />
                  {secret ? '가리기' : '원문 보기'}
                </Button>
              ) : null}
            </CardHeader>
            <CardContent>
              <dl className="grid gap-4 sm:grid-cols-4">
                <Info label="주민등록번호">
                  <span aria-label="주민등록번호" className="tabular-nums">
                    {secret?.residentNo ?? e.residentNoMasked}
                  </span>
                </Info>
                <Info label="은행">{e.bankName}</Info>
                <Info label="계좌번호">
                  <span aria-label="계좌번호" className="tabular-nums">
                    {secret?.bankAccount ?? e.bankAccountMasked}
                  </span>
                </Info>
                <Info label="예금주">{e.accountHolder}</Info>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">근로계약</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-4 sm:grid-cols-4">
                <Info label="고용 형태">
                  {e.employmentType ? EMPLOYMENT_TYPE_LABELS[e.employmentType] : ''}
                </Info>
                <Info label="계약 기간">
                  {e.contractStart || e.contractEnd
                    ? `${e.contractStart ?? ''} ~ ${e.contractEnd ?? ''}`
                    : ''}
                </Info>
                <Info label={e.payType === 'hourly' ? '시급' : '월 기본급'}>
                  {e.baseSalary != null ? `${formatWon(e.baseSalary)}원` : ''}
                </Info>
                <Info label="주 소정근로시간">
                  {e.weeklyHours != null ? `${e.weeklyHours}시간` : ''}
                </Info>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row flex-wrap items-center gap-3">
              <div className="grid gap-1">
                <CardTitle className="text-base">부양가족</CardTitle>
                <CardDescription>급여의 가족공제(인적공제)에 씁니다.</CardDescription>
              </div>
              {writable ? (
                <Button
                  variant="outline"
                  className="ml-auto"
                  onClick={() => setDependentOpen(true)}
                >
                  <Plus />
                  가족 추가
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="overflow-x-auto px-0 pb-2">
              <Table aria-label="부양가족" className="whitespace-nowrap">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-24 pl-5">관계</TableHead>
                    <TableHead className="min-w-24">이름</TableHead>
                    <TableHead className="w-40">주민등록번호</TableHead>
                    <TableHead className="w-28">생년월일</TableHead>
                    <TableHead className="w-24">장애·동거</TableHead>
                    <TableHead className="w-16 pr-5" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {e.dependents.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="pl-5">{d.relationLabel}</TableCell>
                      <TableCell>{d.name}</TableCell>
                      <TableCell className="tabular-nums">
                        {secret?.dependents.find((x) => x.id === d.id)?.residentNo ??
                          d.residentNoMasked ??
                          '—'}
                      </TableCell>
                      <TableCell className="tabular-nums">{d.birthDate ?? '—'}</TableCell>
                      <TableCell>
                        {[d.disabled ? '장애' : null, d.livesTogether ? '동거' : null]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </TableCell>
                      <TableCell className="pr-5">
                        {writable ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`${d.name} 삭제`}
                            onClick={() =>
                              confirm(`${d.name}을(를) 부양가족에서 뺄까요?`) &&
                              removeDependent.mutate(d.id)
                            }
                          >
                            <Trash2 />
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                  {e.dependents.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                        부양가족이 없습니다.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">휴가·연장근무</CardTitle>
              <CardDescription>
                전자결재에서 승인된 휴가신청·연장근무신청이 자동으로 쌓입니다.
              </CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto px-0 pb-2">
              <Table aria-label="휴가·연장근무" className="whitespace-nowrap">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-24 pl-5">구분</TableHead>
                    <TableHead className="w-48">기간</TableHead>
                    <TableHead className="w-24 text-right">일수·시간</TableHead>
                    <TableHead className="min-w-32">사유</TableHead>
                    <TableHead className="w-40 pr-5">결재 문서</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {e.attendance.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell className="pl-5">
                        {a.kind === 'leave' ? '휴가' : '연장근무'} · {a.label}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {a.startDate === a.endDate ? a.startDate : `${a.startDate} ~ ${a.endDate}`}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {a.days != null ? `${a.days}일` : a.hours != null ? `${a.hours}시간` : ''}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{a.memo ?? ''}</TableCell>
                      <TableCell className="pr-5">
                        {a.sourceDocId ? (
                          <Link
                            href={`/approval/docs/${a.sourceDocId}`}
                            className="text-primary hover:underline"
                          >
                            {a.sourceDocNo}
                          </Link>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                  {e.attendance.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                        승인된 휴가·연장근무가 없습니다.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      ) : null}

      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-3">
          <div className="grid gap-1">
            <CardTitle className="text-base">인사발령</CardTitle>
            <CardDescription>
              부서·직급·직책·재직 상태는 발령으로 바뀝니다. 발령일이 오늘 이후면 그날 반영합니다.
            </CardDescription>
          </div>
          {writable && e.status !== 'resigned' ? (
            <Button variant="outline" className="ml-auto" onClick={() => setActionOpen(true)}>
              <Plus />
              발령 등록
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="overflow-x-auto px-0 pb-2">
          <ActionsTable
            label="발령 이력"
            actions={e.actions}
            cancellable={
              writable && lastAction && lastAction.kind !== 'hire' ? lastAction.id : null
            }
            onCancel={(actionId) =>
              confirm('마지막 발령을 취소하고 이전 값으로 되돌릴까요?') &&
              cancelAction.mutate(actionId)
            }
          />
        </CardContent>
      </Card>

      {editing ? <EditDialog employee={e} onClose={() => setEditing(false)} onDone={done} /> : null}
      {inviting ? (
        <InviteDialog employee={e} onClose={() => setInviting(false)} onDone={done} />
      ) : null}
      {dependentOpen ? (
        <DependentDialog employeeId={e.id} onClose={() => setDependentOpen(false)} onDone={done} />
      ) : null}
      {actionOpen ? (
        <ActionDialog employee={e} onClose={() => setActionOpen(false)} onDone={done} />
      ) : null}
    </div>
  );
}

/** 발령 표(인사카드·발령 대장이 함께 쓴다) */
export function ActionsTable({
  label,
  actions,
  showEmployee = false,
  cancellable = null,
  onCancel,
}: {
  label: string;
  actions: Employee['actions'];
  showEmployee?: boolean;
  cancellable?: string | null;
  onCancel?: (id: string) => void;
}) {
  const change = (from: string | null, to: string | null) =>
    from === to ? (to ?? '') : `${from ?? '없음'} → ${to ?? '없음'}`;
  return (
    <Table aria-label={label} className="whitespace-nowrap">
      <TableHeader>
        <TableRow>
          <TableHead className="w-28 pl-5">발령일</TableHead>
          {showEmployee ? <TableHead className="min-w-28">사원</TableHead> : null}
          <TableHead className="w-24">구분</TableHead>
          <TableHead className="min-w-40">부서</TableHead>
          <TableHead className="min-w-32">직급</TableHead>
          <TableHead className="min-w-32">직책</TableHead>
          <TableHead className="min-w-24">메모</TableHead>
          <TableHead className="w-24 pr-5" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {actions.map((a) => (
          <TableRow key={a.id}>
            <TableCell className="pl-5 tabular-nums">{a.actionDate}</TableCell>
            {showEmployee ? (
              <TableCell>
                <Link
                  href={`/hr/employees/${a.employee.id}`}
                  className="font-medium text-primary hover:underline"
                >
                  {a.employee.name}
                </Link>
              </TableCell>
            ) : null}
            <TableCell>
              {a.kindLabel}
              {!a.applied ? (
                <Badge variant="warning" className="ml-1">
                  예정
                </Badge>
              ) : null}
            </TableCell>
            <TableCell>
              {change(a.fromDepartment?.name ?? null, a.toDepartment?.name ?? null)}
            </TableCell>
            <TableCell>{change(a.fromPosition, a.toPosition)}</TableCell>
            <TableCell>{change(a.fromTitle, a.toTitle)}</TableCell>
            <TableCell>{a.memo ?? ''}</TableCell>
            <TableCell className="pr-5 text-right">
              {cancellable === a.id && onCancel ? (
                <Button variant="ghost" size="sm" onClick={() => onCancel(a.id)}>
                  발령 취소
                </Button>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
        {actions.length === 0 ? (
          <TableRow>
            <TableCell
              colSpan={showEmployee ? 8 : 7}
              className="py-6 text-center text-muted-foreground"
            >
              발령이 없습니다.
            </TableCell>
          </TableRow>
        ) : null}
      </TableBody>
    </Table>
  );
}

type Done = (message: string) => Promise<void>;

function EditDialog({
  employee: e,
  onClose,
  onDone,
}: {
  employee: Employee;
  onClose: () => void;
  onDone: Done;
}) {
  const [name, setName] = useState(e.name);
  const [empNo, setEmpNo] = useState(e.empNo);
  const [hireDate, setHireDate] = useState(e.hireDate);
  const [phone, setPhone] = useState(e.phone ?? '');
  const [email, setEmail] = useState(e.email ?? '');
  const [address, setAddress] = useState(e.address ?? '');
  const [residentNo, setResidentNo] = useState('');
  const [bankName, setBankName] = useState(e.bankName ?? '');
  const [bankAccount, setBankAccount] = useState('');
  const [accountHolder, setAccountHolder] = useState(e.accountHolder ?? '');
  const [employmentType, setEmploymentType] = useState(e.employmentType ?? 'regular');
  const [contractStart, setContractStart] = useState(e.contractStart ?? '');
  const [contractEnd, setContractEnd] = useState(e.contractEnd ?? '');
  const [payType, setPayType] = useState(e.payType ?? 'monthly');
  const [baseSalary, setBaseSalary] = useState(e.baseSalary ?? 0);
  const [weeklyHours, setWeeklyHours] = useState(
    e.weeklyHours != null ? String(e.weeklyHours) : '',
  );
  const [userId, setUserId] = useState(e.user?.id ?? '');
  const [memo, setMemo] = useState(e.memo ?? '');
  const members = useQuery({
    queryKey: ['hr', 'members'],
    queryFn: () =>
      apiFetch<{ userId: string; name: string; email: string; employee: EmployeeBrief | null }[]>(
        '/hr/members',
      ),
  });
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/hr/employees/${e.id}`, {
        method: 'PATCH',
        json: {
          name,
          empNo,
          hireDate,
          phone,
          email,
          address,
          // 비워 두면 그대로 둔다
          ...(residentNo.trim() ? { residentNo } : {}),
          ...(bankAccount.trim() ? { bankAccount } : {}),
          bankName,
          accountHolder,
          employmentType,
          contractStart,
          contractEnd,
          payType,
          baseSalary: baseSalary || null,
          weeklyHours: weeklyHours === '' ? null : Number(weeklyHours),
          userId: userId || null,
          memo,
        },
      }),
    onSuccess: async () => {
      await onDone('인사카드를 저장했습니다.');
      onClose();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>인사카드 수정</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField id="edit-name" label="이름">
              <Input id="edit-name" value={name} onChange={(ev) => setName(ev.target.value)} />
            </FormField>
            <FormField id="edit-empno" label="사번">
              <Input id="edit-empno" value={empNo} onChange={(ev) => setEmpNo(ev.target.value)} />
            </FormField>
            <FormField id="edit-hire" label="입사일">
              <Input
                id="edit-hire"
                type="date"
                value={hireDate}
                onChange={(ev) => setHireDate(ev.target.value)}
              />
            </FormField>
            <FormField id="edit-phone" label="휴대전화">
              <Input id="edit-phone" value={phone} onChange={(ev) => setPhone(ev.target.value)} />
            </FormField>
            <FormField id="edit-email" label="이메일">
              <Input
                id="edit-email"
                type="email"
                value={email}
                onChange={(ev) => setEmail(ev.target.value)}
              />
            </FormField>
            <FormField id="edit-user" label="로그인 사용자">
              <Select id="edit-user" value={userId} onChange={(ev) => setUserId(ev.target.value)}>
                <option value="">연결 안 함</option>
                {members.data
                  ?.filter((m) => !m.employee || m.employee.id === e.id)
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name} ({m.email})
                    </option>
                  ))}
              </Select>
            </FormField>
          </div>
          <FormField id="edit-address" label="주소">
            <Input
              id="edit-address"
              value={address}
              onChange={(ev) => setAddress(ev.target.value)}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-4">
            <FormField
              id="edit-rrn"
              label="주민등록번호"
              hint={e.residentNoMasked ? `현재 ${e.residentNoMasked}, 비우면 그대로` : undefined}
            >
              <Input
                id="edit-rrn"
                placeholder="900101-1234567"
                autoComplete="off"
                value={residentNo}
                onChange={(ev) => setResidentNo(ev.target.value)}
              />
            </FormField>
            <FormField id="edit-bank" label="은행">
              <Input
                id="edit-bank"
                value={bankName}
                onChange={(ev) => setBankName(ev.target.value)}
              />
            </FormField>
            <FormField
              id="edit-account"
              label="계좌번호"
              hint={e.bankAccountMasked ? `현재 ${e.bankAccountMasked}, 비우면 그대로` : undefined}
            >
              <Input
                id="edit-account"
                autoComplete="off"
                value={bankAccount}
                onChange={(ev) => setBankAccount(ev.target.value)}
              />
            </FormField>
            <FormField id="edit-holder" label="예금주">
              <Input
                id="edit-holder"
                value={accountHolder}
                onChange={(ev) => setAccountHolder(ev.target.value)}
              />
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField id="edit-employment" label="고용 형태">
              <Select
                id="edit-employment"
                value={employmentType}
                onChange={(ev) => setEmploymentType(ev.target.value as typeof employmentType)}
              >
                {EMPLOYMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {EMPLOYMENT_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="edit-contract-start" label="계약 시작일">
              <Input
                id="edit-contract-start"
                type="date"
                value={contractStart}
                onChange={(ev) => setContractStart(ev.target.value)}
              />
            </FormField>
            <FormField id="edit-contract-end" label="계약 종료일">
              <Input
                id="edit-contract-end"
                type="date"
                value={contractEnd}
                onChange={(ev) => setContractEnd(ev.target.value)}
              />
            </FormField>
            <FormField id="edit-pay-type" label="급여 형태">
              <Select
                id="edit-pay-type"
                value={payType}
                onChange={(ev) => setPayType(ev.target.value as typeof payType)}
              >
                {PAY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {PAY_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="edit-salary" label={payType === 'hourly' ? '시급(원)' : '월 기본급(원)'}>
              <WonInput id="edit-salary" value={baseSalary} onValueChange={setBaseSalary} />
            </FormField>
            <FormField id="edit-hours" label="주 소정근로시간">
              <Input
                id="edit-hours"
                inputMode="decimal"
                value={weeklyHours}
                onChange={(ev) => setWeeklyHours(ev.target.value)}
              />
            </FormField>
          </div>
          <FormField id="edit-memo" label="메모">
            <Input id="edit-memo" value={memo} onChange={(ev) => setMemo(ev.target.value)} />
          </FormField>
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

function InviteDialog({
  employee: e,
  onClose,
  onDone,
}: {
  employee: Employee;
  onClose: () => void;
  onDone: Done;
}) {
  const [role, setRole] = useState<(typeof HR_INVITABLE_ROLES)[number]>('employee');
  const invite = useMutation({
    mutationFn: () =>
      apiFetch<{ result: 'linked' | 'invited'; email: string }>(`/hr/employees/${e.id}/invite`, {
        method: 'POST',
        json: { role },
      }),
    onSuccess: async (r) => {
      await onDone(
        r.result === 'linked'
          ? `이미 가입한 구성원(${r.email})과 연결했습니다.`
          : `${r.email}로 초대 메일을 보냈습니다. 수락하면 이 인사카드와 연결됩니다.`,
      );
      onClose();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : '보내지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>로그인 초대</DialogTitle>
        </DialogHeader>
        <p className="text-sm">
          {e.email ? (
            <>
              <b>{e.email}</b>로 초대 메일을 보냅니다. 전자결재·근태를 쓰려면 로그인이 필요합니다.
            </>
          ) : (
            '인사카드에 이메일을 먼저 입력해 주세요.'
          )}
        </p>
        <FormField id="invite-role" label="역할">
          <Select
            id="invite-role"
            value={role}
            onChange={(ev) => setRole(ev.target.value as typeof role)}
          >
            {HR_INVITABLE_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </FormField>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Button disabled={!e.email || invite.isPending} onClick={() => invite.mutate()}>
            초대 보내기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DependentDialog({
  employeeId,
  onClose,
  onDone,
}: {
  employeeId: string;
  onClose: () => void;
  onDone: Done;
}) {
  const [relation, setRelation] = useState<DependentRelation>('child');
  const [name, setName] = useState('');
  const [residentNo, setResidentNo] = useState('');
  const [disabled, setDisabled] = useState(false);
  const [livesTogether, setLivesTogether] = useState(true);
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/hr/employees/${employeeId}/dependents`, {
        method: 'POST',
        json: { relation, name, residentNo, disabled, livesTogether },
      }),
    onSuccess: async () => {
      await onDone('부양가족을 추가했습니다.');
      onClose();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>부양가족 추가</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField id="dep-relation" label="관계">
              <Select
                id="dep-relation"
                value={relation}
                onChange={(ev) => setRelation(ev.target.value as DependentRelation)}
              >
                {DEPENDENT_RELATIONS.map((r) => (
                  <option key={r} value={r}>
                    {DEPENDENT_RELATION_LABELS[r]}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="dep-name" label="이름">
              <Input id="dep-name" value={name} onChange={(ev) => setName(ev.target.value)} />
            </FormField>
            <FormField id="dep-rrn" label="주민등록번호">
              <Input
                id="dep-rrn"
                autoComplete="off"
                value={residentNo}
                onChange={(ev) => setResidentNo(ev.target.value)}
              />
            </FormField>
          </div>
          <div className="flex gap-6 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={disabled}
                onChange={(ev) => setDisabled(ev.target.checked)}
              />
              장애인
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={livesTogether}
                onChange={(ev) => setLivesTogether(ev.target.checked)}
              />
              동거
            </label>
          </div>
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

function ActionDialog({
  employee: e,
  onClose,
  onDone,
}: {
  employee: Employee;
  onClose: () => void;
  onDone: Done;
}) {
  const [actionDate, setActionDate] = useState(todayInKorea());
  const [kind, setKind] = useState<(typeof HR_ACTION_INPUT_KINDS)[number]>('transfer');
  const [toDepartmentId, setToDepartmentId] = useState('');
  const [toPosition, setToPosition] = useState('');
  const [toTitle, setToTitle] = useState('');
  const [memo, setMemo] = useState('');
  const org = useQuery({ queryKey: ORG_KEY, queryFn: () => apiFetch<OrgChart>('/hr/org') });
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/hr/employees/${e.id}/actions`, {
        method: 'POST',
        json: { actionDate, kind, toDepartmentId, toPosition, toTitle, memo },
      }),
    onSuccess: async () => {
      await onDone(`${HR_ACTION_KIND_LABELS[kind]} 발령을 등록했습니다.`);
      onClose();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : '저장하지 못했습니다.'),
  });
  const changes = kind === 'transfer' || kind === 'promotion';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>발령 등록</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="action-date" label="발령일">
              <Input
                id="action-date"
                type="date"
                value={actionDate}
                onChange={(ev) => setActionDate(ev.target.value)}
              />
            </FormField>
            <FormField id="action-kind" label="발령 구분">
              <Select
                id="action-kind"
                value={kind}
                onChange={(ev) => setKind(ev.target.value as typeof kind)}
              >
                {HR_ACTION_INPUT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {HR_ACTION_KIND_LABELS[k]}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          {changes ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField
                id="action-dept"
                label="옮길 부서"
                hint={`지금 ${e.department?.name ?? '부서 없음'}`}
              >
                <Select
                  id="action-dept"
                  value={toDepartmentId}
                  onChange={(ev) => setToDepartmentId(ev.target.value)}
                >
                  <option value="">그대로</option>
                  {flattenDepartments(org.data?.departments.filter((d) => d.isActive) ?? []).map(
                    (d) => (
                      <option key={d.id} value={d.id}>
                        {'　'.repeat(d.depth)}
                        {d.name}
                      </option>
                    ),
                  )}
                </Select>
              </FormField>
              <FormField id="action-position" label="새 직급" hint={`지금 ${e.position ?? '없음'}`}>
                <Input
                  id="action-position"
                  value={toPosition}
                  onChange={(ev) => setToPosition(ev.target.value)}
                />
              </FormField>
              <FormField id="action-title" label="새 직책" hint={`지금 ${e.title ?? '없음'}`}>
                <Input
                  id="action-title"
                  value={toTitle}
                  onChange={(ev) => setToTitle(ev.target.value)}
                />
              </FormField>
            </div>
          ) : null}
          <FormField id="action-memo" label="메모">
            <Input id="action-memo" value={memo} onChange={(ev) => setMemo(ev.target.value)} />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              닫기
            </Button>
            <Button type="submit" disabled={save.isPending}>
              등록
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
