import { Controller, Delete, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type CostingRunInput, CostingRunSchema } from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { ZodBody, ZodParam, ZodQuery, ZodResponse } from '../common/zod.js';
import { CostingService } from './costing.service.js';
import {
  CostingListSchema,
  CostingPreviewSchema,
  CostStatementQuerySchema,
  CostStatementSchema,
  MonthParamSchema,
  ProductCostSchema,
} from './production.schemas.js';

/** 제조원가 계산·제조원가명세서(P4-08) */
@ApiTags('production')
@Controller('production')
export class CostingController {
  constructor(private readonly costing: CostingService) {}

  @RequirePermission('production', 'read')
  @Get('costings')
  @ZodResponse(CostingListSchema, { description: '월별 원가 계산 이력(다시 계산 필요 표시)' })
  list() {
    return this.costing.list();
  }

  @RequirePermission('production', 'read')
  @Get('costings/:month/preview')
  @ZodResponse(CostingPreviewSchema, {
    description: '그달 500번대 가공비, 생산입고와 원가 구성, 계산 상태',
  })
  preview(@ZodParam('month', MonthParamSchema) month: string) {
    return this.costing.preview(month);
  }

  @RequirePermission('production', 'write')
  @Post('costings')
  @ZodResponse(CostingPreviewSchema, {
    status: 201,
    description:
      '원가 계산: 가공비를 생산입고에 배부하고 원가 대체 전표를 만든다(다시 하면 바꿔 쓴다)',
  })
  run(@ZodBody(CostingRunSchema) body: CostingRunInput) {
    return this.costing.run(body.month, body.basis);
  }

  @RequirePermission('production', 'write')
  @Delete('costings/:month')
  @ZodResponse(CostingPreviewSchema, { description: '원가 계산 취소(배부를 되돌리고 전표 역분개)' })
  cancel(@ZodParam('month', MonthParamSchema) month: string) {
    return this.costing.cancel(month);
  }

  @RequirePermission('production', 'read')
  @Get('costings/:month/products')
  @ZodResponse(ProductCostSchema, {
    description: '제품별 원가: 재료비·외주가공비·배부 가공비·단위원가',
  })
  products(@ZodParam('month', MonthParamSchema) month: string) {
    return this.costing.productCosts(month);
  }

  @RequirePermission('production', 'read')
  @Get('cost-statement')
  @ZodResponse(CostStatementSchema, { description: '제조원가명세서(월 단위 기간)' })
  statement(@ZodQuery(CostStatementQuerySchema) query: z.infer<typeof CostStatementQuerySchema>) {
    return this.costing.statement(query.from, query.to);
  }
}
