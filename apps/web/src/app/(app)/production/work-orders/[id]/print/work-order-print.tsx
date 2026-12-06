'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { formatQty } from '../../../../sales/_lib/trade';
import { WORK_ORDERS_KEY, type WorkOrder } from '../../../_lib/production';

const cell = 'border border-black px-2 py-1';

/** 작업지시서(P4-04) 인쇄: 지시 내용·자재 소요량·실적 기록란·결재란 */
export function WorkOrderPrint({ id }: { id: string }) {
  const wo = useQuery({
    queryKey: [...WORK_ORDERS_KEY, id],
    queryFn: () => apiFetch<WorkOrder>(`/production/work-orders/${id}`),
  });
  const company = useQuery({
    queryKey: ['company', 'current'],
    queryFn: () => apiFetch<{ name: string }>('/companies/current'),
    retry: false,
  });
  const w = wo.data;
  if (!w) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;

  return (
    <div className="grid gap-4">
      <div className="flex gap-2 print:hidden">
        <Button asChild variant="outline" size="sm">
          <Link href={`/production/work-orders/${w.id}`}>
            <ArrowLeft />
            작업지시로
          </Link>
        </Button>
        <Button size="sm" onClick={() => window.print()}>
          <Printer />
          인쇄
        </Button>
      </div>
      <article
        aria-label="작업지시서"
        className="mx-auto w-full max-w-[210mm] bg-white p-8 text-[13px] text-black shadow-sm print:max-w-none print:p-0 print:shadow-none"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-[0.5em]">작업지시서</h1>
            <p className="mt-1">{company.data?.name ?? ''}</p>
          </div>
          <table className="border-collapse text-center" aria-label="결재">
            <tbody>
              <tr>
                {['작성', '검토', '승인'].map((t) => (
                  <th key={t} className={`${cell} w-16 font-normal`}>
                    {t}
                  </th>
                ))}
              </tr>
              <tr>
                {[0, 1, 2].map((i) => (
                  <td key={i} className={`${cell} h-12`} />
                ))}
              </tr>
            </tbody>
          </table>
        </div>

        <table className="mt-4 w-full border-collapse" aria-label="지시 내용">
          <tbody>
            <tr>
              <th className={`${cell} w-24 bg-gray-100 font-normal`}>지시 번호</th>
              <td className={cell}>{w.woNo}</td>
              <th className={`${cell} w-24 bg-gray-100 font-normal`}>기간</th>
              <td className={cell}>
                {w.startDate} ~ {w.dueDate ?? ''}
              </td>
            </tr>
            <tr>
              <th className={`${cell} bg-gray-100 font-normal`}>품목</th>
              <td className={cell}>
                {w.item.code} {w.item.name}
                {w.item.spec ? ` (${w.item.spec})` : ''}
              </td>
              <th className={`${cell} bg-gray-100 font-normal`}>지시 수량</th>
              <td className={cell}>
                {formatQty(w.qty)} {w.item.unit}
              </td>
            </tr>
            <tr>
              <th className={`${cell} bg-gray-100 font-normal`}>자재 창고</th>
              <td className={cell}>{w.materialWarehouse.name}</td>
              <th className={`${cell} bg-gray-100 font-normal`}>완성품 창고</th>
              <td className={cell}>{w.warehouse.name}</td>
            </tr>
            {w.partner ? (
              <tr>
                <th className={`${cell} bg-gray-100 font-normal`}>외주처</th>
                <td className={cell} colSpan={3}>
                  {w.partner.name}
                </td>
              </tr>
            ) : null}
            <tr>
              <th className={`${cell} bg-gray-100 font-normal`}>메모</th>
              <td className={cell} colSpan={3}>
                {w.memo ?? ''}
              </td>
            </tr>
          </tbody>
        </table>

        <h2 className="mt-5 font-semibold">자재 소요</h2>
        <table className="mt-1 w-full border-collapse" aria-label="자재 소요">
          <thead>
            <tr className="bg-gray-100">
              <th className={`${cell} w-10 font-normal`}>No</th>
              <th className={`${cell} font-normal`}>자재</th>
              <th className={`${cell} w-28 font-normal`}>소요량</th>
              <th className={`${cell} w-16 font-normal`}>단위</th>
              <th className={`${cell} w-28 font-normal`}>출고 확인</th>
            </tr>
          </thead>
          <tbody>
            {w.materials.map((m, i) => (
              <tr key={m.item.id}>
                <td className={`${cell} text-center`}>{i + 1}</td>
                <td className={cell}>
                  {m.item.code} {m.item.name}
                </td>
                <td className={`${cell} text-right`}>{formatQty(m.requiredQty)}</td>
                <td className={`${cell} text-center`}>{m.item.unit}</td>
                <td className={cell} />
              </tr>
            ))}
          </tbody>
        </table>

        <h2 className="mt-5 font-semibold">작업 실적</h2>
        <table className="mt-1 w-full border-collapse" aria-label="작업 실적">
          <thead>
            <tr className="bg-gray-100">
              {['일자', '공정', '양품', '불량', '작업자', '비고'].map((t) => (
                <th key={t} className={`${cell} font-normal`}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[0, 1, 2, 3, 4].map((i) => (
              <tr key={i}>
                {[0, 1, 2, 3, 4, 5].map((j) => (
                  <td key={j} className={`${cell} h-8`} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </article>
    </div>
  );
}
