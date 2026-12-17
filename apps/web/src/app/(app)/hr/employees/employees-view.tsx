'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { EMPLOYEE_STATUS_LABELS, EMPLOYEE_STATUSES, type EmployeeStatus } from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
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
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import {
  type Employee,
  type EmployeeRow,
  EMPLOYEES_KEY,
  flattenDepartments,
  type OrgChart,
  ORG_KEY,
  rankLabel,
} from '../_lib/hr';

export const STATUS_BADGE: Record<EmployeeStatus, 'success' | 'warning' | 'muted'> = {
  active: 'success',
  on_leave: 'warning',
  resigned: 'muted',
};

/** 사원 목록(P5-01): 상태·검색, 사원 추가 */
export function EmployeesView() {
  const { data: session } = useSession();
  const writable = can(session, 'hr', 'write');
  const [status, setStatus] = useState<EmployeeStatus | 'all'>('active');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: [...EMPLOYEES_KEY, status, q],
    queryFn: () =>
      apiFetch<EmployeeRow[]>(
        `/hr/employees?${new URLSearchParams({ status, ...(q ? { q } : {}) })}`,
      ),
  });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-end gap-3">
        <FormField id="emp-status" label="상태" className="w-32">
          <Select
            id="emp-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as EmployeeStatus | 'all')}
          >
            <option value="all">전체</option>
            {EMPLOYEE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {EMPLOYEE_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="emp-q" label="검색" className="w-56">
          <Input
            id="emp-q"
            placeholder="이름·사번"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </FormField>
        {writable ? (
          <Button className="ml-auto" onClick={() => setAdding(true)}>
            <Plus />
            사원 추가
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <Table aria-label="사원 목록" className="whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead className="w-24 pl-5">사번</TableHead>
              <TableHead className="min-w-24">이름</TableHead>
              <TableHead className="min-w-28">부서</TableHead>
              <TableHead className="min-w-28">직급·직책</TableHead>
              <TableHead className="w-20">상태</TableHead>
              <TableHead className="w-28">입사일</TableHead>
              <TableHead className="min-w-32">연락처</TableHead>
              <TableHead className="w-24 pr-5">로그인</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="pl-5 tabular-nums">{e.empNo}</TableCell>
                <TableCell>
                  <Link
                    href={`/hr/employees/${e.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {e.name}
                  </Link>
                </TableCell>
                <TableCell>{e.department?.name ?? '—'}</TableCell>
                <TableCell>{rankLabel(e) || '—'}</TableCell>
                <TableCell>
                  <Badge variant={STATUS_BADGE[e.status]}>{e.statusLabel}</Badge>
                </TableCell>
                <TableCell className="tabular-nums">{e.hireDate}</TableCell>
                <TableCell>
                  {e.phone ?? ''}
                  {e.email ? <div className="text-xs text-muted-foreground">{e.email}</div> : null}
                </TableCell>
                <TableCell className="pr-5">
                  {e.linked ? (
                    <Badge>연결됨</Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {list.data && list.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                  사원이 없습니다.{writable ? ' [사원 추가]로 인사카드를 만드세요.' : ''}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </CardContent>
      {adding ? <AddEmployeeDialog onClose={() => setAdding(false)} /> : null}
    </Card>
  );
}

function AddEmployeeDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [hireDate, setHireDate] = useState(todayInKorea());
  const [departmentId, setDepartmentId] = useState('');
  const [position, setPosition] = useState('');
  const [title, setTitle] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const org = useQuery({ queryKey: ORG_KEY, queryFn: () => apiFetch<OrgChart>('/hr/org') });
  const save = useMutation({
    mutationFn: () =>
      apiFetch<Employee>('/hr/employees', {
        method: 'POST',
        json: { name, hireDate, departmentId, position, title, email, phone },
      }),
    onSuccess: async (e) => {
      await queryClient.invalidateQueries({ queryKey: ['hr'] });
      toast.success(`사원 ${e.name}(${e.empNo})을(를) 등록했습니다.`);
      router.push(`/hr/employees/${e.id}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>사원 추가</DialogTitle>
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
            <FormField id="new-emp-name" label="이름">
              <Input id="new-emp-name" value={name} onChange={(e) => setName(e.target.value)} />
            </FormField>
            <FormField id="new-emp-hire" label="입사일">
              <Input
                id="new-emp-hire"
                type="date"
                value={hireDate}
                onChange={(e) => setHireDate(e.target.value)}
              />
            </FormField>
            <FormField id="new-emp-dept" label="부서">
              <Select
                id="new-emp-dept"
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
              >
                <option value="">부서 없음</option>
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
            <div className="grid grid-cols-2 gap-4">
              <FormField id="new-emp-position" label="직급">
                <Input
                  id="new-emp-position"
                  placeholder="사원·대리…"
                  value={position}
                  onChange={(e) => setPosition(e.target.value)}
                />
              </FormField>
              <FormField id="new-emp-title" label="직책">
                <Input
                  id="new-emp-title"
                  placeholder="팀장…"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </FormField>
            </div>
            <FormField id="new-emp-email" label="이메일" hint="로그인 초대에 씁니다.">
              <Input
                id="new-emp-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </FormField>
            <FormField id="new-emp-phone" label="휴대전화">
              <Input id="new-emp-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </FormField>
          </div>
          <p className="text-xs text-muted-foreground">
            주민등록번호·급여 계좌·근로계약은 인사카드에서 이어서 입력합니다.
          </p>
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
