import type { ItemKind } from '@wellbuddy/shared';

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
