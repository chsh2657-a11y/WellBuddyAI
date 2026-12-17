import { VAT_TYPES } from '@wellbuddy/accounting-core';
import { z } from 'zod';
import { WonSchema } from './journal.js';

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullish());
const optionalUuid = z.preprocess(emptyToNull, z.uuid().nullish());
const optionalWon = z.preprocess(emptyToNull, WonSchema.nullish());

// ── 수량 ─────────────────────────────────────────────────

/** 수량은 소수 셋째 자리까지(kg·m 등). DB 는 numeric(15,3) */
export const QUANTITY_MAX = 999_999_999_999;

const hasThreeDecimals = (v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6;

export const QuantitySchema = z
  .number({ error: '수량을 숫자로 입력해 주세요.' })
  .gt(0, { error: '수량은 0보다 커야 합니다.' })
  .max(QUANTITY_MAX)
  .refine(hasThreeDecimals, { error: '수량은 소수 셋째 자리까지 입력할 수 있습니다.' });

/** 0 이상 수량(적정재고 등) */
export const NonNegativeQuantitySchema = z
  .number({ error: '수량을 숫자로 입력해 주세요.' })
  .min(0, { error: '수량은 0 이상입니다.' })
  .max(QUANTITY_MAX)
  .refine(hasThreeDecimals, { error: '수량은 소수 셋째 자리까지 입력할 수 있습니다.' });

// ── 품목 ─────────────────────────────────────────────────

export const ITEM_KINDS = ['goods', 'product', 'material', 'service'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const ITEM_KIND_LABELS: Record<ItemKind, string> = {
  goods: '상품',
  product: '제품',
  material: '원재료',
  service: '서비스',
};

/**
 * 품목 구분별 기본 계정 코드. 품목마다 매출·매입 계정을 따로 정할 수 있다.
 * - inventory: 재고자산(서비스는 재고를 두지 않는다)
 * - revenue: 판매할 때 매출 계정
 * - cogs: 출고할 때 매출원가 계정
 * - purchase: 서비스를 살 때 비용 계정(재고 품목은 재고자산으로 받는다)
 */
export const ITEM_KIND_ACCOUNTS: Record<
  ItemKind,
  { inventory: string | null; revenue: string; cogs: string | null; purchase: string }
> = {
  goods: { inventory: '146', revenue: '401', cogs: '451', purchase: '146' },
  product: { inventory: '150', revenue: '404', cogs: '455', purchase: '150' },
  material: { inventory: '153', revenue: '401', cogs: '451', purchase: '153' },
  service: { inventory: null, revenue: '411', cogs: null, purchase: '831' },
};

/** 재고를 관리하는 품목인가(서비스가 아니면 재고를 둔다) */
export const isStockItem = (kind: ItemKind) => kind !== 'service';

const ItemCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{1,30}$/, { error: '품목코드는 영문·숫자 30자 이내입니다.' });
const BarcodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{4,64}$/, { error: '바코드는 영문·숫자·- 4~64자입니다.' });

/** 기본값이 없는 품목 필드(수정은 보낸 필드만 바꾼다: zod 4 는 partial 안의 기본값도 채운다) */
const ItemFields = z.object({
  /** 비우면 자동 부여 */
  code: z.preprocess(emptyToNull, ItemCodeSchema.nullish()),
  name: z.string().trim().min(1, { error: '품목명을 입력해 주세요.' }).max(100),
  kind: z.enum(ITEM_KINDS, { error: '품목 구분을 선택해 주세요.' }),
  /** 규격 */
  spec: optionalText(100),
  unit: z.string().trim().min(1, { error: '단위를 입력해 주세요.' }).max(10),
  barcode: z.preprocess(emptyToNull, BarcodeSchema.nullish()),
  vatType: z.enum(VAT_TYPES),
  /** 기본 판매·구매 단가(원). 거래처별 단가가 있으면 그것을 먼저 쓴다 */
  salesPrice: optionalWon,
  purchasePrice: optionalWon,
  /** 비우면 구분별 기본 계정(ITEM_KIND_ACCOUNTS) */
  salesAccountId: optionalUuid,
  purchaseAccountId: optionalUuid,
  /** 적정재고(이 수량 아래로 내려가면 알림) */
  safetyStock: z.preprocess(emptyToNull, NonNegativeQuantitySchema.nullish()),
  trackLot: z.boolean(),
  trackSerial: z.boolean(),
  memo: optionalText(500),
  isActive: z.boolean(),
});

const serviceRule = (v: {
  kind?: ItemKind;
  trackLot?: boolean;
  trackSerial?: boolean;
  safetyStock?: number | null;
}) => v.kind !== 'service' || (!v.trackLot && !v.trackSerial && v.safetyStock == null);
const SERVICE_RULE = {
  error: '서비스 품목은 재고를 두지 않아 LOT·시리얼·적정재고를 쓸 수 없습니다.',
  path: ['kind'],
};

export const ItemInputSchema = ItemFields.extend({
  kind: ItemFields.shape.kind.default('goods'),
  unit: z.preprocess(emptyToNull, z.string().trim().max(10).nullish()).transform((v) => v ?? 'EA'),
  vatType: ItemFields.shape.vatType.default('taxable'),
  trackLot: z.boolean().default(false),
  trackSerial: z.boolean().default(false),
  isActive: z.boolean().default(true),
}).refine(serviceRule, SERVICE_RULE);
export type ItemInput = z.infer<typeof ItemInputSchema>;

export const ItemUpdateSchema = ItemFields.partial().refine(serviceRule, SERVICE_RULE);
export type ItemUpdateInput = z.infer<typeof ItemUpdateSchema>;

export const ITEM_PRICE_SIDES = ['sales', 'purchase'] as const;
export type ItemPriceSide = (typeof ITEM_PRICE_SIDES)[number];

// ── 창고 ─────────────────────────────────────────────────

const WarehouseFields = z.object({
  /** 비우면 자동 부여(W01, W02 …) */
  code: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,20}$/, { error: '창고코드는 영문·숫자 20자 이내입니다.' })
      .nullish(),
  ),
  name: z.string().trim().min(1, { error: '창고명을 입력해 주세요.' }).max(50),
  address: optionalText(200),
  memo: optionalText(500),
  isActive: z.boolean(),
});

export const WarehouseInputSchema = WarehouseFields.extend({
  isActive: z.boolean().default(true),
});
export type WarehouseInput = z.infer<typeof WarehouseInputSchema>;
export const WarehouseUpdateSchema = WarehouseFields.partial();
export type WarehouseUpdateInput = z.infer<typeof WarehouseUpdateSchema>;

// ── 거래처별 단가 ────────────────────────────────────────

export const PartnerPriceInputSchema = z
  .object({
    partnerId: z.uuid({ error: '거래처를 선택해 주세요.' }),
    itemId: z.uuid({ error: '품목을 선택해 주세요.' }),
    salesPrice: optionalWon,
    purchasePrice: optionalWon,
    memo: optionalText(200),
  })
  .refine((v) => v.salesPrice != null || v.purchasePrice != null, {
    error: '판매단가나 구매단가 중 하나는 입력해 주세요.',
    path: ['salesPrice'],
  });
export type PartnerPriceInput = z.infer<typeof PartnerPriceInputSchema>;

// ── 거래 문서 ────────────────────────────────────────────

/**
 * 거래 문서 종류. 판매: 견적서 → 주문서 → 출고 → 판매(→ 판매반품), 구매: 발주서 → 입고 → 구매(→ 구매반품).
 * 창고 이동·재고 조정·기초재고는 재고만 움직인다.
 * 자재출고·생산입고(P4)는 작업지시에서만 만든다.
 */
export const TRADE_DOC_KINDS = [
  'quote',
  'sales_order',
  'shipment',
  'sale',
  'sales_return',
  'purchase_order',
  'receipt',
  'purchase',
  'purchase_return',
  'transfer',
  'adjustment',
  'opening',
  'production_issue',
  'production_receipt',
] as const;
export type TradeDocKind = (typeof TRADE_DOC_KINDS)[number];

export const TRADE_DOC_KIND_LABELS: Record<TradeDocKind, string> = {
  quote: '견적서',
  sales_order: '주문서',
  shipment: '출고',
  sale: '판매',
  sales_return: '판매반품',
  purchase_order: '발주서',
  receipt: '입고',
  purchase: '구매',
  purchase_return: '구매반품',
  transfer: '창고이동',
  adjustment: '재고조정',
  opening: '기초재고',
  production_issue: '자재출고',
  production_receipt: '생산입고',
};

/** 문서번호 접두어(예: PO-20261108-001) */
export const TRADE_DOC_PREFIXES: Record<TradeDocKind, string> = {
  quote: 'QT',
  sales_order: 'SO',
  shipment: 'SH',
  sale: 'SL',
  sales_return: 'SR',
  purchase_order: 'PO',
  receipt: 'RC',
  purchase: 'PU',
  purchase_return: 'PR',
  transfer: 'TR',
  adjustment: 'AD',
  opening: 'OB',
  production_issue: 'MI',
  production_receipt: 'MR',
};

export const SALES_DOC_KINDS = [
  'quote',
  'sales_order',
  'shipment',
  'sale',
  'sales_return',
] as const satisfies TradeDocKind[];
export const PURCHASE_DOC_KINDS = [
  'purchase_order',
  'receipt',
  'purchase',
  'purchase_return',
] as const satisfies TradeDocKind[];
export const STOCK_DOC_KINDS = [
  'transfer',
  'adjustment',
  'opening',
] as const satisfies TradeDocKind[];
/** 작업지시의 자재출고·생산입고(P4) */
export const PRODUCTION_DOC_KINDS = [
  'production_issue',
  'production_receipt',
] as const satisfies TradeDocKind[];

/** 재고·전표에 반영하지 않고 남은 수량만 관리하는 문서(견적·주문·발주) */
export const ORDER_DOC_KINDS: readonly TradeDocKind[] = ['quote', 'sales_order', 'purchase_order'];
export const isOrderKind = (kind: TradeDocKind) => ORDER_DOC_KINDS.includes(kind);

/**
 * 앞 단계로 쓸 수 있는 문서: [만들 문서] → 앞 문서 종류
 * - 출고 → 판매, 입고 → 구매는 줄 전체를 그대로 옮긴다(수량 고정, 단가만 고칠 수 있음).
 * - 주문·발주에서는 남은 수량만큼 나눠서 만들 수 있다.
 */
export const TRADE_DOC_SOURCES: Partial<Record<TradeDocKind, readonly TradeDocKind[]>> = {
  sales_order: ['quote'],
  shipment: ['sales_order'],
  sale: ['quote', 'sales_order', 'shipment'],
  sales_return: ['sale'],
  receipt: ['purchase_order'],
  purchase: ['purchase_order', 'receipt'],
  purchase_return: ['purchase'],
};

/** 거래 문서 화면에서 직접 입력하는 문서(재고 조정은 재고 실사에서 만든다) */
export const ENABLED_TRADE_DOC_KINDS: readonly TradeDocKind[] = [
  'quote',
  'sales_order',
  'shipment',
  'sale',
  'sales_return',
  'purchase_order',
  'receipt',
  'purchase',
  'purchase_return',
  'transfer',
  'opening',
];

/** 앞 문서에서 줄을 그대로 옮기는 전환(수량 고정): 입고 → 구매, 출고 → 판매 */
export const FULL_CONVERSIONS: Partial<Record<TradeDocKind, TradeDocKind>> = {
  purchase: 'receipt',
  sale: 'shipment',
};

/** 이 문서에서 만들 수 있는 다음 단계 문서 */
export function nextTradeDocKinds(kind: TradeDocKind): TradeDocKind[] {
  return TRADE_DOC_KINDS.filter(
    (k) => ENABLED_TRADE_DOC_KINDS.includes(k) && (TRADE_DOC_SOURCES[k] ?? []).includes(kind),
  );
}

export const TRADE_DOC_STATUSES = ['open', 'closed', 'posted', 'cancelled'] as const;
export type TradeDocStatus = (typeof TRADE_DOC_STATUSES)[number];
export const TRADE_DOC_STATUS_LABELS: Record<TradeDocStatus, string> = {
  open: '진행 중',
  closed: '완료',
  posted: '확정',
  cancelled: '취소',
};

export const TradeDocLineInputSchema = z.object({
  itemId: z.uuid({ error: '품목을 선택해 주세요.' }),
  qty: QuantitySchema,
  /** 비우면 거래처별 단가 → 품목 기본 단가 */
  unitPrice: optionalWon,
  /** 비우면 문서의 창고 */
  warehouseId: optionalUuid,
  /** 앞 단계 문서의 줄 */
  sourceLineId: optionalUuid,
  lotNo: optionalText(50),
  memo: optionalText(200),
});
export type TradeDocLineInput = z.infer<typeof TradeDocLineInputSchema>;

const IsoDate = z.iso
  .date({ error: '날짜 형식은 YYYY-MM-DD 입니다.' })
  .refine((d) => d >= '2000-01-01' && d <= '2099-12-31', {
    error: '2000년~2099년 날짜만 입력할 수 있습니다.',
  });

export const TradeDocInputSchema = z.object({
  kind: z.enum(TRADE_DOC_KINDS),
  docDate: IsoDate,
  partnerId: optionalUuid,
  warehouseId: optionalUuid,
  /** 창고 이동의 받는 창고 */
  toWarehouseId: optionalUuid,
  sourceDocId: optionalUuid,
  /** 비우면 과세는 세금계산서, 면세는 계산서 */
  evidenceType: z.preprocess(
    emptyToNull,
    z.enum(['tax_invoice', 'invoice', 'card', 'cash_receipt', 'none']).nullish(),
  ),
  dueDate: z.preprocess(emptyToNull, IsoDate.nullish()),
  memo: optionalText(500),
  lines: z
    .array(TradeDocLineInputSchema)
    .min(1, { error: '품목을 하나 이상 입력해 주세요.' })
    .max(200, { error: '한 문서에 200줄까지 입력할 수 있습니다.' }),
});
export type TradeDocInput = z.infer<typeof TradeDocInputSchema>;

export const TradeDocCancelSchema = z.object({
  reason: z.string().trim().min(1, { error: '취소 사유를 입력해 주세요.' }).max(200),
});
export type TradeDocCancelInput = z.infer<typeof TradeDocCancelSchema>;

/** 판매에서 전자세금계산서 발행(P3-08). 금액·품목은 판매 문서에서 가져온다 */
export const TradeTaxInvoiceIssueSchema = z.object({
  /** 작성일자. 비우면 판매일자 */
  issueDate: z.preprocess(emptyToNull, IsoDate.nullish()),
  buyerCeoName: optionalText(50),
  buyerEmail: z.preprocess(
    emptyToNull,
    z.email({ error: '이메일 형식이 올바르지 않습니다.' }).max(100).nullish(),
  ),
});
export type TradeTaxInvoiceIssueInput = z.infer<typeof TradeTaxInvoiceIssueSchema>;

/** 재고 실사(P3-11): 창고·기준일의 품목별 실사 수량. 장부 수량과 다른 품목만 재고 조정으로 남긴다 */
export const StockCountInputSchema = z.object({
  docDate: IsoDate,
  warehouseId: z.uuid({ error: '창고를 선택해 주세요.' }),
  memo: optionalText(500),
  counts: z
    .array(
      z.object({
        itemId: z.uuid({ error: '품목을 선택해 주세요.' }),
        /** LOT·시리얼 관리 품목은 LOT 별로 */
        lotNo: optionalText(50),
        countedQty: NonNegativeQuantitySchema,
      }),
    )
    .min(1, { error: '실사 수량을 하나 이상 입력해 주세요.' })
    .max(1000, { error: '한 번에 1,000개 품목까지 실사할 수 있습니다.' }),
});
export type StockCountInput = z.infer<typeof StockCountInputSchema>;

// ── 영업 거래처 관리(P3-15) ──────────────────────────────

export const SALES_ACTIVITY_KINDS = ['call', 'visit', 'email', 'meeting', 'note'] as const;
export type SalesActivityKind = (typeof SALES_ACTIVITY_KINDS)[number];
export const SALES_ACTIVITY_KIND_LABELS: Record<SalesActivityKind, string> = {
  call: '전화',
  visit: '방문',
  email: '메일',
  meeting: '미팅',
  note: '메모',
};

/** 기본값 없는 필드(수정용 partial 에서 기본값이 끼어들지 않게) */
const SalesActivityFields = {
  activityDate: IsoDate,
  kind: z.enum(SALES_ACTIVITY_KINDS, { error: '활동 종류를 골라 주세요.' }),
  subject: z
    .string()
    .trim()
    .min(1, { error: '제목을 입력해 주세요.' })
    .max(100, { error: '제목은 100자까지 입력할 수 있습니다.' }),
  content: optionalText(2000),
  nextAction: optionalText(200),
  nextActionDate: z.preprocess(emptyToNull, IsoDate.nullish()),
};

export const SalesActivityInputSchema = z.object(SalesActivityFields);
export type SalesActivityInput = z.infer<typeof SalesActivityInputSchema>;

export const SalesActivityUpdateSchema = z
  .object({ ...SalesActivityFields, done: z.boolean() })
  .partial();
export type SalesActivityUpdateInput = z.infer<typeof SalesActivityUpdateSchema>;

// ── 인쇄양식 설정(P3-16) ─────────────────────────────────

export const PrintSettingsSchema = z.object({
  /** 회사 로고·직인 이미지(파일 id, PNG·JPEG·WEBP) */
  logoFileId: z.uuid().nullable().default(null),
  sealFileId: z.uuid().nullable().default(null),
  /** 입금 계좌 안내(예: 국민은행 123-45-6789 예금주 ○○상사) */
  bankInfo: z.string().trim().max(200).default(''),
  /** 인쇄물 하단 안내문 */
  footerNote: z.string().trim().max(500).default(''),
  /** 견적서의 유효기간·조건 안내 */
  quoteNote: z.string().trim().max(300).default(''),
  /** 품목 표에 보일 열 */
  columns: z
    .object({
      spec: z.boolean().default(true),
      unitPrice: z.boolean().default(true),
      vat: z.boolean().default(true),
    })
    .default({ spec: true, unitPrice: true, vat: true }),
  /** 거래명세서 인수자 서명란 */
  showReceiverSign: z.boolean().default(true),
});
export type PrintSettings = z.infer<typeof PrintSettingsSchema>;
