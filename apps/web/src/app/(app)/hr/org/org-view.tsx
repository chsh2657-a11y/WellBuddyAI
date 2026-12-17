'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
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
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import {
  type EmployeeBrief,
  EMPLOYEES_KEY,
  type EmployeeRow,
  flattenDepartments,
  type OrgChart,
  type OrgDepartment,
  ORG_KEY,
  rankLabel,
} from '../_lib/hr';

function Person({ e, head = false }: { e: EmployeeBrief; head?: boolean }) {
  return (
    <Link
      href={`/hr/employees/${e.id}`}
      className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm hover:bg-surface-muted"
    >
      <span className="font-medium">{e.name}</span>
      {rankLabel(e) ? <span className="text-xs text-muted-foreground">{rankLabel(e)}</span> : null}
      {head ? <Badge className="ml-1">부서장</Badge> : null}
    </Link>
  );
}

/** 조직도(P5-02): 부서 계층과 부서장·소속 사원. 결재선의 부서장이 여기서 정해진다 */
export function OrgView() {
  const { data: session } = useSession();
  const writable = can(session, 'hr', 'write');
  const [editing, setEditing] = useState<OrgDepartment | 'new' | null>(null);
  const org = useQuery({ queryKey: ORG_KEY, queryFn: () => apiFetch<OrgChart>('/hr/org') });
  const rows = flattenDepartments(org.data?.departments ?? []);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">조직도</CardTitle>
          <CardDescription>
            부서장은 전자결재 결재선의 "부서장·상위 부서장"으로 쓰입니다. 부서는 회계의 부서별
            손익과 같은 목록입니다.
          </CardDescription>
        </div>
        {writable ? (
          <Button className="ml-auto" onClick={() => setEditing('new')}>
            <Plus />
            부서 추가
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <ul className="grid gap-2" aria-label="부서 트리">
          {rows.map((d) => (
            <li
              key={d.id}
              aria-label={d.name}
              className="grid gap-2 rounded-lg border p-3"
              style={{ marginLeft: `${d.depth * 1.5}rem` }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{d.name}</span>
                <span className="text-xs text-muted-foreground">{d.code}</span>
                {!d.isActive ? <Badge variant="muted">사용중지</Badge> : null}
                <span className="text-xs text-muted-foreground">{d.employees.length}명</span>
                {writable ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto"
                    onClick={() => setEditing(d)}
                  >
                    수정
                  </Button>
                ) : null}
              </div>
              {d.employees.length || d.head ? (
                <div className="flex flex-wrap gap-2">
                  {d.head && !d.employees.some((e) => e.id === d.head!.id) ? (
                    <Person e={d.head} head />
                  ) : null}
                  {d.employees.map((e) => (
                    <Person key={e.id} e={e} head={e.id === d.head?.id} />
                  ))}
                </div>
              ) : null}
            </li>
          ))}
          {org.data && org.data.unassigned.length ? (
            <li aria-label="부서 없음" className="grid gap-2 rounded-lg border border-dashed p-3">
              <span className="font-semibold text-muted-foreground">부서 없음</span>
              <div className="flex flex-wrap gap-2">
                {org.data.unassigned.map((e) => (
                  <Person key={e.id} e={e} />
                ))}
              </div>
            </li>
          ) : null}
          {org.data && rows.length === 0 && org.data.unassigned.length === 0 ? (
            <li className="py-6 text-center text-sm text-muted-foreground">
              부서가 없습니다. [부서 추가]로 조직을 만드세요.
            </li>
          ) : null}
        </ul>
      </CardContent>
      {editing ? (
        <DepartmentDialog
          key={editing === 'new' ? 'new' : editing.id}
          department={editing === 'new' ? null : editing}
          all={org.data?.departments ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

function DepartmentDialog({
  department: d,
  all,
  onClose,
}: {
  department: OrgDepartment | null;
  all: OrgDepartment[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(d?.name ?? '');
  const [code, setCode] = useState(d?.code ?? '');
  const [parentId, setParentId] = useState(d?.parentId ?? '');
  const [headEmployeeId, setHeadEmployeeId] = useState(d?.head?.id ?? '');
  const [sortOrder, setSortOrder] = useState(String(d?.sortOrder ?? 0));
  const [isActive, setIsActive] = useState(d?.isActive ?? true);
  const people = useQuery({
    queryKey: [...EMPLOYEES_KEY, 'active-for-head'],
    queryFn: () => apiFetch<EmployeeRow[]>('/hr/employees?status=active'),
  });
  // 자기 자신과 하위 부서는 상위로 고를 수 없다
  const descendants = new Set<string>();
  if (d) {
    const walk = (id: string) => {
      descendants.add(id);
      for (const c of all.filter((x) => x.parentId === id)) walk(c.id);
    };
    walk(d.id);
  }
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        code,
        parentId: parentId || null,
        headEmployeeId: headEmployeeId || null,
        sortOrder: Number(sortOrder) || 0,
        isActive,
      };
      return d
        ? apiFetch(`/hr/departments/${d.id}`, { method: 'PATCH', json: body })
        : apiFetch('/hr/departments', { method: 'POST', json: body });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['hr'] });
      toast.success('부서를 저장했습니다.');
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{d ? '부서 수정' : '부서 추가'}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <FormField id="dept-name" label="부서명">
              <Input id="dept-name" value={name} onChange={(e) => setName(e.target.value)} />
            </FormField>
            <FormField id="dept-code" label="코드">
              <Input
                id="dept-code"
                placeholder="자동"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </FormField>
            <FormField id="dept-parent" label="상위 부서">
              <Select
                id="dept-parent"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
              >
                <option value="">없음(최상위)</option>
                {flattenDepartments(all)
                  .filter((x) => !descendants.has(x.id))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {'　'.repeat(x.depth)}
                      {x.name}
                    </option>
                  ))}
              </Select>
            </FormField>
            <FormField id="dept-order" label="순서">
              <Input
                id="dept-order"
                inputMode="numeric"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
            </FormField>
          </div>
          <FormField id="dept-head" label="부서장">
            <Select
              id="dept-head"
              value={headEmployeeId}
              onChange={(e) => setHeadEmployeeId(e.target.value)}
            >
              <option value="">없음</option>
              {people.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.department ? ` (${p.department.name})` : ''}
                </option>
              ))}
            </Select>
          </FormField>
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
