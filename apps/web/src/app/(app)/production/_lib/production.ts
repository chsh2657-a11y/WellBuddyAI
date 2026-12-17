import type { ItemKind, TradeDocKind, WorkOrderStatus } from '@wellbuddy/shared';

/** 생산 화면에서 쓰는 품목 요약(API ProductionItemSchema) */
export interface ProductionItem {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unit: string;
  kind: ItemKind;
  isActive: boolean;
}

export const BOMS_KEY = ['production', 'boms'];
export const PLANS_KEY = ['production', 'plans'];
export const MRP_KEY = ['production', 'mrp'];

/** BOM 목록 한 줄(API BomListRowSchema) */
export interface BomListRow {
  item: ProductionItem;
  baseQty: number;
  lineCount: number;
  isComponent: boolean;
  memo: string | null;
  updatedAt: string;
}
export const WORK_ORDERS_KEY = ['production', 'work-orders'];

export interface WorkOrderListRow {
  id: string;
  woNo: string;
  item: ProductionItem;
  qty: number;
  receivedQty: number;
  wip: number;
  startDate: string;
  dueDate: string | null;
  status: WorkOrderStatus;
  statusLabel: string;
  memo: string | null;
  partnerName: string | null;
}

export interface WorkOrder extends Omit<WorkOrderListRow, 'partnerName'> {
  steps: (WorkOrderStep & {
    logs: {
      id: string;
      logDate: string;
      goodQty: number;
      defectQty: number;
      worker: string | null;
      memo: string | null;
    }[];
  })[];
  warehouse: { id: string; name: string };
  materialWarehouse: { id: string; name: string };
  plan: { id: string; planDate: string } | null;
  partner: { id: string; name: string } | null;
  completedAt: string | null;
  materials: {
    item: ProductionItem;
    trackLot: boolean;
    requiredQty: number;
    issuedQty: number;
    remainingQty: number;
    bomQty: number;
    bomBaseQty: number;
    lossRate: number;
  }[];
  docs: {
    id: string;
    kind: TradeDocKind;
    kindLabel: string;
    docNo: string;
    docDate: string;
    status: string;
    receiptQty: number | null;
    costEntry: { id: string; number: string; status: string } | null;
  }[];
}

export interface WorkOrderDocResult {
  doc: { id: string; kind: TradeDocKind; docNo: string };
  workOrder: WorkOrder;
}
export const PROCESSES_KEY = ['production', 'processes'];

export interface Process {
  id: string;
  code: string;
  name: string;
  kind: 'internal' | 'outsourced';
  kindLabel: string;
  partner: { id: string; name: string } | null;
  memo: string | null;
  isActive: boolean;
}

export interface WorkOrderStep {
  id: string;
  seq: number;
  processId: string;
  name: string;
  partnerName: string | null;
  status: 'pending' | 'in_progress' | 'done';
  statusLabel: string;
  goodQty: number;
  defectQty: number;
  defectRate: number;
  startedOn: string | null;
  finishedOn: string | null;
}
export const COSTING_KEY = ['production', 'costing'];
