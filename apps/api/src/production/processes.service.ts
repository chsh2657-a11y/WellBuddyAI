import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { itemRoutings, items, partners, processes, type Transaction } from '@wellbuddy/db';
import {
  isStockItem,
  PROCESS_KIND_LABELS,
  type ProcessInput,
  type ProcessUpdateInput,
  type RoutingInput,
} from '@wellbuddy/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { isForeignKeyViolation, isUniqueViolation } from '../common/db-errors.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { DbService } from '../db/db.service.js';
import { itemBrief } from './boms.service.js';

type ProcessRow = typeof processes.$inferSelect;

/**
 * 공정(P4-07): 공정 마스터(사내·외주)와 품목 라우팅(공정 순서).
 * 작업지시를 만들 때 품목 라우팅이 작업지시 공정으로 복사된다.
 */
@Injectable()
export class ProcessesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private toDto(p: ProcessRow, partnerName: string | null) {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      kind: p.kind,
      kindLabel: PROCESS_KIND_LABELS[p.kind],
      partner: p.partnerId ? { id: p.partnerId, name: partnerName ?? '' } : null,
      memo: p.memo,
      isActive: p.isActive,
    };
  }

  async list() {
    return this.db.tenant((tx) => this.listIn(tx));
  }

  private async listIn(tx: Transaction, ids?: string[]) {
    const rows = await tx
      .select({ p: processes, partnerName: partners.name })
      .from(processes)
      .leftJoin(partners, eq(partners.id, processes.partnerId))
      .where(ids ? inArray(processes.id, ids) : undefined)
      .orderBy(asc(processes.code));
    return rows.map((r) => this.toDto(r.p, r.partnerName));
  }

  private async checkPartnerIn(tx: Transaction, partnerId: string | null | undefined) {
    if (!partnerId) return;
    const [p] = await tx
      .select({ id: partners.id })
      .from(partners)
      .where(eq(partners.id, partnerId));
    if (!p)
      throw new AppException(
        'PARTNER_NOT_FOUND',
        '외주처를 찾을 수 없습니다.',
        HttpStatus.NOT_FOUND,
      );
  }

  private async nextCodeIn(tx: Transaction) {
    const rows = await tx.select({ code: processes.code }).from(processes);
    const max = rows.reduce((m, r) => {
      const n = /^P(\d+)$/.exec(r.code);
      return n ? Math.max(m, Number(n[1])) : m;
    }, 0);
    return `P${String(max + 1).padStart(2, '0')}`;
  }

  private taken(e: unknown) {
    if (isUniqueViolation(e)) {
      return new AppException(
        'PROCESS_CODE_TAKEN',
        '이미 쓰는 공정코드입니다.',
        HttpStatus.CONFLICT,
      );
    }
    return e;
  }

  async create(input: ProcessInput) {
    const { companyId } = requireCompanyContext();
    try {
      return await this.db.tenant(async (tx) => {
        await this.checkPartnerIn(tx, input.partnerId);
        const [row] = await tx
          .insert(processes)
          .values({
            companyId,
            code: input.code ?? (await this.nextCodeIn(tx)),
            name: input.name,
            kind: input.kind,
            partnerId: input.partnerId ?? null,
            memo: input.memo ?? null,
            isActive: input.isActive,
          })
          .returning();
        await this.audit.record(
          { action: 'process.create', entity: 'process', entityId: row!.id, after: input },
          tx,
        );
        return (await this.listIn(tx, [row!.id]))[0]!;
      });
    } catch (e) {
      throw this.taken(e);
    }
  }

  async update(id: string, input: ProcessUpdateInput) {
    try {
      return await this.db.tenant(async (tx) => {
        const [before] = await tx
          .select()
          .from(processes)
          .where(eq(processes.id, id))
          .for('update');
        if (!before) throw new NotFoundException();
        await this.checkPartnerIn(tx, input.partnerId);
        const patch = Object.fromEntries(
          Object.entries(input).filter(([, v]) => v !== undefined),
        ) as Partial<ProcessRow>;
        await tx
          .update(processes)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(processes.id, id));
        await this.audit.record(
          {
            action: 'process.update',
            entity: 'process',
            entityId: id,
            before: { code: before.code, name: before.name, kind: before.kind },
            after: patch,
          },
          tx,
        );
        return (await this.listIn(tx, [id]))[0]!;
      });
    } catch (e) {
      throw this.taken(e);
    }
  }

  async remove(id: string) {
    try {
      await this.db.tenant(async (tx) => {
        const [row] = await tx.delete(processes).where(eq(processes.id, id)).returning();
        if (!row) throw new NotFoundException();
        await this.audit.record(
          {
            action: 'process.delete',
            entity: 'process',
            entityId: id,
            before: { code: row.code, name: row.name },
          },
          tx,
        );
      });
    } catch (e) {
      if (isForeignKeyViolation(e)) {
        throw new AppException(
          'PROCESS_IN_USE',
          '라우팅이나 작업지시에 쓰인 공정은 삭제할 수 없습니다. 사용중지해 주세요.',
          HttpStatus.CONFLICT,
        );
      }
      throw e;
    }
  }

  /** 품목 라우팅(공정 순서) */
  async routing(itemId: string) {
    return this.db.tenant((tx) => this.routingIn(tx, itemId));
  }

  private async routingIn(tx: Transaction, itemId: string) {
    const [item] = await tx.select().from(items).where(eq(items.id, itemId));
    if (!item) throw new NotFoundException();
    const rows = await tx
      .select({ r: itemRoutings, p: processes, partnerName: partners.name })
      .from(itemRoutings)
      .innerJoin(processes, eq(processes.id, itemRoutings.processId))
      .leftJoin(partners, eq(partners.id, processes.partnerId))
      .where(eq(itemRoutings.itemId, itemId))
      .orderBy(asc(itemRoutings.seq));
    return {
      item: itemBrief(item),
      steps: rows.map((r) => ({
        seq: r.r.seq,
        process: this.toDto(r.p, r.partnerName),
        memo: r.r.memo,
      })),
    };
  }

  async saveRouting(itemId: string, input: RoutingInput) {
    const { companyId } = requireCompanyContext();
    return this.db.tenant(async (tx) => {
      const [item] = await tx.select().from(items).where(eq(items.id, itemId));
      if (!item) throw new NotFoundException();
      if (!isStockItem(item.kind)) {
        throw new AppException('ROUTING_SERVICE_ITEM', '서비스 품목은 공정 순서를 둘 수 없습니다.');
      }
      const ids = input.steps.map((s) => s.processId);
      const found = ids.length
        ? await tx.select({ id: processes.id }).from(processes).where(inArray(processes.id, ids))
        : [];
      if (found.length !== new Set(ids).size) {
        throw new AppException(
          'PROCESS_NOT_FOUND',
          '공정을 찾을 수 없습니다.',
          HttpStatus.NOT_FOUND,
        );
      }
      await tx.delete(itemRoutings).where(eq(itemRoutings.itemId, itemId));
      if (input.steps.length > 0) {
        await tx.insert(itemRoutings).values(
          input.steps.map((s, i) => ({
            companyId,
            itemId,
            seq: i + 1,
            processId: s.processId,
            memo: s.memo ?? null,
          })),
        );
      }
      await this.audit.record(
        {
          action: 'routing.save',
          entity: 'item',
          entityId: itemId,
          after: { processes: ids },
        },
        tx,
      );
      return this.routingIn(tx, itemId);
    });
  }
}
