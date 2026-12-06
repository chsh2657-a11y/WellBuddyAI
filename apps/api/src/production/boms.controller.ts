import { Controller, Delete, Get, HttpCode, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type BomInput, BomInputSchema } from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import { BomsService } from './boms.service.js';
import {
  BomExplodeQuerySchema,
  BomExplosionSchema,
  BomListRowSchema,
  BomSchema,
  WhereUsedSchema,
} from './production.schemas.js';

/** BOM(자재명세서, P4-01): 다단계 전개·역전개 */
@ApiTags('production')
@Controller('production/boms')
export class BomsController {
  constructor(private readonly boms: BomsService) {}

  @RequirePermission('production', 'read')
  @Get()
  @ZodResponse(z.array(BomListRowSchema), { description: 'BOM 목록(품목코드 순)' })
  list() {
    return this.boms.list();
  }

  @RequirePermission('production', 'read')
  @Get(':itemId')
  @ZodResponse(BomSchema, { description: '품목의 BOM(없으면 exists: false)' })
  get(@UuidParam('itemId') itemId: string) {
    return this.boms.get(itemId);
  }

  @RequirePermission('production', 'write')
  @Put(':itemId')
  @ZodResponse(BomSchema, { description: 'BOM 저장(줄을 통째로 바꾼다). 순환 참조는 409' })
  save(@UuidParam('itemId') itemId: string, @ZodBody(BomInputSchema) body: BomInput) {
    return this.boms.save(itemId, body);
  }

  @RequirePermission('production', 'write')
  @Delete(':itemId')
  @HttpCode(204)
  async remove(@UuidParam('itemId') itemId: string): Promise<void> {
    await this.boms.remove(itemId);
  }

  @RequirePermission('production', 'read')
  @Get(':itemId/explode')
  @ZodResponse(BomExplosionSchema, {
    description:
      '다단계 전개: 생산 수량의 단계별 소요량(로스율 포함, 0.001 단위 올림)과 품목별 합계',
  })
  explode(
    @UuidParam('itemId') itemId: string,
    @ZodQuery(BomExplodeQuerySchema) query: z.infer<typeof BomExplodeQuerySchema>,
  ) {
    return this.boms.explode(itemId, query.qty);
  }

  @RequirePermission('production', 'read')
  @Get(':itemId/where-used')
  @ZodResponse(WhereUsedSchema, { description: '역전개: 이 품목을 부품으로 쓰는 상위 품목' })
  whereUsed(@UuidParam('itemId') itemId: string) {
    return this.boms.whereUsed(itemId);
  }
}
