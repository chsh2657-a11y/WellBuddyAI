'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { useSession } from '@/lib/session';
import { type ApprovalDoc, DOCS_KEY, kstDateTime } from '../../../_lib/approval';
import { DocContent } from '../doc-view';

const STAMP: Record<string, string> = { approved: '승인', rejected: '반려' };

/**
 * 결재 문서 인쇄(P5-08): 결재란(직책·이름·도장·처리 일시)과 본문, 첨부 목록, 의견.
 * 브라우저 인쇄에서 "PDF로 저장"하면 PDF 가 된다.
 */
export function DocPrint({ id }: { id: string }) {
  const { data: session } = useSession();
  const doc = useQuery({
    queryKey: [...DOCS_KEY, id],
    queryFn: () => apiFetch<ApprovalDoc>(`/approval/docs/${id}`),
  });
  const d = doc.data;
  if (!d) {
    return <p className="text-sm text-muted-foreground">{doc.isError ? '문서를 볼 수 없습니다.' : '불러오는 중…'}</p>;
  }
  const deciders = d.steps.filter((s) => s.kind !== 'cc');
  const cc = d.steps.filter((s) => s.kind === 'cc');
  const comments = d.steps.filter((s) => s.comment);
  const rank = (p: { title: string | null; position: string | null }) => p.title ?? p.position ?? '';
  return (
    <div className="grid gap-4">
      <div className="flex gap-2 print:hidden">
        <Button variant="ghost" size="sm" asChild>
          <Link href={`/approval/docs/${d.id}`}>
            <ArrowLeft />
            문서로
          </Link>
        </Button>
        <Button size="sm" className="ml-auto" onClick={() => window.print()}>
          <Printer />
          인쇄
        </Button>
      </div>
      <article
        aria-label="결재 문서"
        className="mx-auto grid w-full max-w-[210mm] gap-5 bg-white p-8 text-black print:max-w-none print:p-0"
      >
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid gap-1">
            <p className="text-sm">{session?.company?.name ?? ''}</p>
            <h1 className="text-2xl font-bold">{d.form.name}</h1>
            <p className="text-sm">
              문서번호 {d.docNo} · 기안 {d.drafter.name}
              {d.department ? `(${d.department.name})` : ''} · {kstDateTime(d.submittedAt)}
            </p>
          </div>
          <table className="border-collapse text-center text-xs" aria-label="결재란">
            <tbody>
              <tr>
                <th rowSpan={3} className="w-6 border border-black px-1 [writing-mode:vertical-rl]">
                  결재
                </th>
                <td className="h-6 min-w-16 border border-black px-1">기안</td>
                {deciders.map((s) => (
                  <td key={s.id} className="h-6 min-w-16 border border-black px-1">
                    {s.kind === 'agree' ? '합의' : rank(s.approver) || '결재'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="h-14 border border-black px-1">
                  <div className="font-semibold">{d.drafter.name}</div>
                </td>
                {deciders.map((s) => (
                  <td key={s.id} className="h-14 border border-black px-1">
                    <div className="font-semibold">{s.approver.name}</div>
                    {STAMP[s.status] ? (
                      <div
                        className={
                          s.status === 'approved'
                            ? 'mx-auto mt-1 w-fit rounded-full border-2 border-red-600 px-1 text-red-600'
                            : 'mx-auto mt-1 w-fit border-2 border-black px-1'
                        }
                      >
                        {STAMP[s.status]}
                      </div>
                    ) : null}
                    {s.delegated && s.actedBy ? <div className="text-[10px]">대결 {s.actedBy.name}</div> : null}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="h-5 border border-black px-1 tabular-nums">{kstDateTime(d.submittedAt).slice(5, 10)}</td>
                {deciders.map((s) => (
                  <td key={s.id} className="h-5 border border-black px-1 tabular-nums">
                    {kstDateTime(s.actedAt).slice(5, 10)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </header>
        <section className="grid gap-1 border-y border-black py-3">
          <p>
            <b>제목</b> {d.title}
          </p>
          {cc.length ? (
            <p className="text-sm">
              <b>참조</b> {cc.map((s) => s.approver.name).join(', ')}
            </p>
          ) : null}
        </section>
        <section>
          <DocContent doc={d} />
        </section>
        {d.attachments.length ? (
          <section className="grid gap-1 text-sm">
            <b>첨부</b>
            <ul className="list-disc pl-5">
              {d.attachments.map((a) => (
                <li key={a.id}>{a.filename}</li>
              ))}
            </ul>
          </section>
        ) : null}
        {comments.length ? (
          <section className="grid gap-1 text-sm">
            <b>의견</b>
            <ul className="grid gap-1">
              {comments.map((s) => (
                <li key={s.id}>
                  {s.approver.name}({s.statusLabel}, {kstDateTime(s.actedAt)}): {s.comment}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <footer className="text-right text-xs">
          {d.status === 'approved' ? `최종 승인 ${kstDateTime(d.completedAt)}` : d.statusLabel}
        </footer>
      </article>
    </div>
  );
}
