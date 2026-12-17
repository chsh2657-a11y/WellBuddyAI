'use client';

import { todayInKorea } from '@wellbuddy/accounting-core';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { formatWon } from '@/lib/format';
import { cn } from '@/lib/utils';
import { COSTING_KEY } from '../../_lib/production';

interface Line {
  code: string;
  name: string;
  amount: number;
}

interface Statement {
  from: string;
  to: string;
  material: { consumed: number; accounts: Line[]; total: number };
  labor: { accounts: Line[]; total: number };
  overhead: { accounts: Line[]; outsourcing: number; total: number };
  totalManufacturing: number;
  openingWip: number;
  semiConsumed: number;
  subtotal: number;
  closingWip: number;
  otherTransfer: number;
  completed: number;
  unallocated: number;
}

/** 제조원가명세서(P4-08): 재료비·노무비·경비 → 당기총제조비용 → 당기제품제조원가 */
export function StatementView({
  initialFrom,
  initialTo,
}: {
  initialFrom?: string;
  initialTo?: string;
}) {
  const thisMonth = todayInKorea().slice(0, 7);
  const [from, setFrom] = useState(initialFrom ?? thisMonth);
  const [to, setTo] = useState(initialTo ?? thisMonth);
  const valid = /^\d{4}-\d{2}$/.test(from) && /^\d{4}-\d{2}$/.test(to) && from <= to;
  const statement = useQuery({
    queryKey: [...COSTING_KEY, 'statement', from, to],
    queryFn: () =>
      apiFetch<Statement>(`/production/cost-statement?${new URLSearchParams({ from, to })}`),
    enabled: valid,
  });
  const s = statement.data;

  const row = (
    label: string,
    amount: number,
    opts: { indent?: boolean; strong?: boolean } = {},
  ) => (
    <tr key={label} className={cn(opts.strong && 'font-semibold')}>
      <td className={cn('border-b px-2 py-1.5', opts.indent && 'pl-8 text-gray-600')}>{label}</td>
      <td className="border-b px-2 py-1.5 text-right tabular-nums">{formatWon(amount)}</td>
    </tr>
  );

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <Button asChild variant="outline" size="sm">
          <Link href="/production/costing">
            <ArrowLeft />
            원가계산
          </Link>
        </Button>
        <FormField id="statement-from" label="시작 월" className="w-40">
          <Input
            id="statement-from"
            type="month"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </FormField>
        <FormField id="statement-to" label="끝 월" className="w-40">
          <Input
            id="statement-to"
            type="month"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </FormField>
        <Button size="sm" onClick={() => window.print()}>
          <Printer />
          인쇄
        </Button>
      </div>
      {s && s.unallocated !== 0 ? (
        <p
          role="alert"
          className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-warning print:hidden"
        >
          아직 재공품으로 대체하지 않은 가공비 {formatWon(s.unallocated)}원이 있습니다. 원가계산에서
          그 달 원가 계산을 실행하세요.
        </p>
      ) : null}
      <article
        aria-label="제조원가명세서"
        className="mx-auto w-full max-w-[210mm] bg-white p-8 text-[13px] text-black shadow-sm print:max-w-none print:p-0 print:shadow-none"
      >
        <h1 className="text-center text-2xl font-bold tracking-[0.3em]">제조원가명세서</h1>
        <p className="mt-1 text-center">
          {from} ~ {to}
        </p>
        {s ? (
          <table className="mt-6 w-full border-collapse" aria-label="제조원가 항목">
            <tbody>
              {row('Ⅰ. 재료비', s.material.total, { strong: true })}
              {row('원재료 소모', s.material.consumed, { indent: true })}
              {s.material.accounts.map((a) =>
                row(`${a.code} ${a.name}`, a.amount, { indent: true }),
              )}
              {row('Ⅱ. 노무비', s.labor.total, { strong: true })}
              {s.labor.accounts.map((a) => row(`${a.code} ${a.name}`, a.amount, { indent: true }))}
              {row('Ⅲ. 경비', s.overhead.total, { strong: true })}
              {s.overhead.accounts.map((a) =>
                row(`${a.code} ${a.name}`, a.amount, { indent: true }),
              )}
              {s.overhead.outsourcing
                ? row('외주가공비(생산입고)', s.overhead.outsourcing, { indent: true })
                : null}
              {row('Ⅳ. 당기총제조비용', s.totalManufacturing, { strong: true })}
              {row('Ⅴ. 기초재공품원가', s.openingWip, { strong: true })}
              {row('Ⅵ. 반제품 투입(타계정에서 대체)', s.semiConsumed, { strong: true })}
              {row('Ⅶ. 합계', s.subtotal, { strong: true })}
              {row('Ⅷ. 기말재공품원가', s.closingWip, { strong: true })}
              {s.otherTransfer
                ? row('Ⅸ. 타계정으로 대체', s.otherTransfer, { strong: true })
                : null}
              {row(s.otherTransfer ? 'Ⅹ. 당기제품제조원가' : 'Ⅸ. 당기제품제조원가', s.completed, {
                strong: true,
              })}
            </tbody>
          </table>
        ) : (
          <p className="mt-6 text-center text-gray-500">
            {valid ? '불러오는 중…' : '기간을 확인하세요.'}
          </p>
        )}
      </article>
    </div>
  );
}
