'use client';

import { formatWon } from '@wellbuddy/accounting-core';
import {
  formatBizRegNo,
  type PrintSettings,
  PrintSettingsSchema,
  PURCHASE_DOC_KINDS,
  type TradeDocKind,
} from '@wellbuddy/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { wonInWords } from '@/lib/korean-number';
import { formatQty, TRADE_DOCS_KEY, type TradeDoc } from '../../../_lib/trade';

interface Company {
  name: string;
  bizRegNo: string;
  representative: string | null;
  businessType: string | null;
  businessItem: string | null;
  address: string | null;
  phone: string | null;
}

interface PartnerInfo {
  name: string;
  bizRegNo: string | null;
  representative: string | null;
  businessType: string | null;
  businessItem: string | null;
  address: string | null;
  phone: string | null;
}

/** 인쇄할 때의 서식 이름 */
const TITLES: Partial<Record<TradeDocKind, string>> = {
  quote: '견 적 서',
  sales_order: '주 문 서',
  shipment: '거 래 명 세 서',
  sale: '거 래 명 세 서',
  sales_return: '반 품 명 세 서',
  purchase_order: '발 주 서',
  receipt: '입 고 명 세 서',
  purchase: '매 입 명 세 서',
  purchase_return: '반 품 명 세 서',
};

/** 거래 문서 인쇄(견적서·주문서·거래명세서·발주서). 화면 메뉴는 인쇄되지 않는다. */
export function DocPrint({ id }: { id: string }) {
  const doc = useQuery({
    queryKey: [...TRADE_DOCS_KEY, 'detail', id],
    queryFn: () => apiFetch<TradeDoc>(`/trade-docs/${id}`),
  });
  const company = useQuery({
    queryKey: ['company', 'current'],
    queryFn: () => apiFetch<Company>('/companies/current'),
    retry: false,
  });
  // 인쇄양식(P3-16): 못 읽으면 기본값으로 인쇄한다
  const settings = useQuery({
    queryKey: ['settings', 'print'],
    queryFn: () => apiFetch<PrintSettings>('/settings/print'),
    retry: false,
  });
  const partner = useQuery({
    queryKey: ['partners', doc.data?.partnerId],
    queryFn: () => apiFetch<PartnerInfo>(`/partners/${doc.data!.partnerId}`),
    enabled: !!doc.data?.partnerId,
    retry: false,
  });

  const d = doc.data;
  if (!d) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  // 발주·입고·구매는 거래처가 공급자, 판매 쪽은 우리 회사가 공급자
  const purchaseSide = (PURCHASE_DOC_KINDS as readonly string[]).includes(d.kind);
  const us: PartnerInfo | undefined = company.data;
  const them: PartnerInfo = partner.data ?? {
    name: d.partnerName ?? '',
    bizRegNo: d.partnerBizRegNo,
    representative: null,
    businessType: null,
    businessItem: null,
    address: null,
    phone: null,
  };
  const supplier = purchaseSide ? them : us;
  const buyer = purchaseSide ? us : them;
  const title = TITLES[d.kind] ?? d.kindLabel;
  const ps = settings.data ?? PrintSettingsSchema.parse({});
  const seal = ps.sealFileId ? `/api/files/${ps.sealFileId}/download` : undefined;
  const cols = ps.columns;
  /** 공급가액 앞까지의 열 수(No·품목·[규격]·수량·단위·[단가]) */
  const leadColumns = 4 + (cols.spec ? 1 : 0) + (cols.unitPrice ? 1 : 0);

  return (
    <div className="grid gap-4">
      <div className="flex gap-2 print:hidden">
        <Button asChild variant="outline" size="sm">
          <Link href={`/sales/docs/${d.id}`}>
            <ArrowLeft />
            문서로
          </Link>
        </Button>
        <Button size="sm" onClick={() => window.print()}>
          <Printer />
          인쇄
        </Button>
      </div>

      <article
        aria-label={title.replaceAll(' ', '')}
        className="mx-auto w-full max-w-[210mm] bg-white p-8 text-[13px] text-black shadow-sm print:max-w-none print:p-0 print:shadow-none"
      >
        {ps.logoFileId ? (
          // eslint-disable-next-line @next/next/no-img-element -- 인증 쿠키로 받는 회사 파일
          <img
            src={`/api/files/${ps.logoFileId}/download`}
            alt="회사 로고"
            className="mb-2 h-12 w-auto object-contain"
          />
        ) : null}
        <h1 className="mb-1 text-center text-2xl font-bold tracking-widest">{title}</h1>
        <p className="mb-4 text-center text-xs">
          {d.docNo} · {d.docDate}
          {d.dueDate ? ` · ${d.kind === 'quote' ? '유효기한' : '납기'} ${d.dueDate}` : ''}
        </p>

        <div className="mb-4 grid grid-cols-2 gap-3">
          <PartyBox label="공급자" party={supplier} seal={purchaseSide ? undefined : seal} />
          <PartyBox label="공급받는자" party={buyer} seal={purchaseSide ? seal : undefined} />
        </div>

        <p className="mb-2 border-y border-black py-2 text-base font-semibold">
          합계금액 {wonInWords(d.total)} (₩{formatWon(d.total)})
          <span className="ml-2 text-xs font-normal">부가세 포함</span>
        </p>
        {d.kind === 'quote' && ps.quoteNote ? (
          <p className="mb-2 text-xs">{ps.quoteNote}</p>
        ) : null}

        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="border-y border-black">
              <th className="w-8 py-1">No</th>
              <th className="py-1 text-left">품목</th>
              {cols.spec ? <th className="py-1 text-left">규격</th> : null}
              <th className="py-1 text-right">수량</th>
              <th className="py-1">단위</th>
              {cols.unitPrice ? <th className="py-1 text-right">단가</th> : null}
              <th className="py-1 text-right">공급가액</th>
              {cols.vat ? <th className="py-1 text-right">세액</th> : null}
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id} className="border-b border-gray-300">
                <td className="py-1 text-center">{l.lineNo}</td>
                <td className="py-1">{l.itemName}</td>
                {cols.spec ? <td className="py-1">{l.spec ?? ''}</td> : null}
                <td className="py-1 text-right tabular-nums">{formatQty(l.qty)}</td>
                <td className="py-1 text-center">{l.unit}</td>
                {cols.unitPrice ? (
                  <td className="py-1 text-right tabular-nums">{formatWon(l.unitPrice)}</td>
                ) : null}
                <td className="py-1 text-right tabular-nums">{formatWon(l.supply)}</td>
                {cols.vat ? <td className="py-1 text-right tabular-nums">{formatWon(l.vat)}</td> : null}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-y border-black font-semibold">
              <td colSpan={leadColumns} className="py-1 text-right">
                합계
              </td>
              <td className="py-1 text-right tabular-nums">{formatWon(d.supplyTotal)}</td>
              {cols.vat ? (
                <td className="py-1 text-right tabular-nums">{formatWon(d.vatTotal)}</td>
              ) : null}
            </tr>
          </tfoot>
        </table>

        {!purchaseSide && ps.bankInfo ? (
          <p className="mt-3 text-xs">입금 계좌: {ps.bankInfo}</p>
        ) : null}
        {d.memo ? <p className="mt-3 text-xs">비고: {d.memo}</p> : null}
        {(d.kind === 'shipment' || d.kind === 'sale') && ps.showReceiverSign ? (
          <p className="mt-8 text-right">인수자 ______________________ (인)</p>
        ) : null}
        {ps.footerNote ? (
          <p className="mt-6 border-t border-gray-300 pt-2 text-center text-xs">{ps.footerNote}</p>
        ) : null}
      </article>
    </div>
  );
}

function PartyBox({
  label,
  party,
  seal,
}: {
  label: string;
  party: PartnerInfo | undefined;
  /** 우리 회사 칸이면 상호 옆에 겹쳐 찍는 직인 이미지 */
  seal?: string;
}) {
  return (
    <table className="w-full border-collapse border border-black text-[12px]">
      <tbody>
        <tr>
          <th rowSpan={5} className="w-6 border border-black px-1 [writing-mode:vertical-rl]">
            {label}
          </th>
          <th className="w-20 border border-black px-1 text-left font-normal">등록번호</th>
          <td className="border border-black px-1 font-semibold">
            {party?.bizRegNo ? formatBizRegNo(party.bizRegNo) : ''}
          </td>
        </tr>
        <tr>
          <th className="border border-black px-1 text-left font-normal">상호</th>
          <td className="relative border border-black px-1">
            {party?.name ?? ''}
            {party?.representative ? ` (대표 ${party.representative})` : ''}
            {seal ? (
              // eslint-disable-next-line @next/next/no-img-element -- 인증 쿠키로 받는 회사 파일
              <img
                src={seal}
                alt="직인"
                className="absolute right-1 top-1/2 h-10 w-10 -translate-y-1/2 object-contain opacity-90"
              />
            ) : null}
          </td>
        </tr>
        <tr>
          <th className="border border-black px-1 text-left font-normal">주소</th>
          <td className="border border-black px-1">{party?.address ?? ''}</td>
        </tr>
        <tr>
          <th className="border border-black px-1 text-left font-normal">업태·종목</th>
          <td className="border border-black px-1">
            {[party?.businessType, party?.businessItem].filter(Boolean).join(' · ')}
          </td>
        </tr>
        <tr>
          <th className="border border-black px-1 text-left font-normal">전화</th>
          <td className="border border-black px-1">{party?.phone ?? ''}</td>
        </tr>
      </tbody>
    </table>
  );
}

