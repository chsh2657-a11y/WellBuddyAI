import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type ProductionPlanInput,
  ProductionPlanInputSchema,
  type ProductionPlanUpdateInput,
  ProductionPlanUpdateSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import { MrpService } from './mrp.service.js';
import { PlansService } from './plans.service.js';
import {
  MrpQuerySchema,
  MrpResultSchema,
  PlanImportResultSchema,
  PlanListQuerySchema,
  ProductionPlanSchema,
} from './production.schemas.js';

/** 생산계획(MPS, P4-02)과 자재소요계획(MRP, P4-03) */
@ApiTags('production')
@Controller('production')
export class PlansController {
  constructor(
    private readonly plans: PlansService,
    private readonly mrp: MrpService,
  ) {}

  @RequirePermission('production', 'read')
  @Get('plans')
  @ZodResponse(z.array(ProductionPlanSchema), { description: '생산계획(납기 순)' })
  list(@ZodQuery(PlanListQuerySchema) query: z.infer<typeof PlanListQuerySchema>) {
    return this.plans.list(query);
  }

  @RequirePermission('production', 'write')
  @Post('plans')
  @ZodResponse(ProductionPlanSchema, { status: 201, description: '생산계획 추가(BOM 있는 품목만)' })
  create(@ZodBody(ProductionPlanInputSchema) body: ProductionPlanInput) {
    return this.plans.create(body);
  }

  @RequirePermission('production', 'write')
  @Post('plans/from-orders')
  @ZodResponse(PlanImportResultSchema, {
    status: 201,
    description: '진행 중인 주문서의 남은 수량을 생산계획으로 가져오기(이미 가져온 줄 제외)',
  })
  fromOrders() {
    return this.plans.fromOrders();
  }

  @RequirePermission('production', 'write')
  @Patch('plans/:id')
  @ZodResponse(ProductionPlanSchema, { description: '생산계획 수정(납기·수량·메모·완료)' })
  update(
    @UuidParam('id') id: string,
    @ZodBody(ProductionPlanUpdateSchema) body: ProductionPlanUpdateInput,
  ) {
    return this.plans.update(id, body);
  }

  @RequirePermission('production', 'write')
  @Delete('plans/:id')
  @HttpCode(204)
  async remove(@UuidParam('id') id: string): Promise<void> {
    await this.plans.remove(id);
  }

  @RequirePermission('production', 'read')
  @Get('mrp')
  @ZodResponse(MrpResultSchema, {
    description: '자재소요계획: 진행 중인 생산계획의 순소요, 생산 제안·구매 제안(최근 매입처)',
  })
  run(@ZodQuery(MrpQuerySchema) query: z.infer<typeof MrpQuerySchema>) {
    return this.mrp.run(query);
  }
}
