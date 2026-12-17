import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type SalesActivityInput,
  SalesActivityInputSchema,
  type SalesActivityUpdateInput,
  SalesActivityUpdateSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import { CrmService } from './crm.service.js';
import {
  CustomerDetailSchema,
  CustomerListSchema,
  CustomersQuerySchema,
  SalesActivitySchema,
} from './sales.schemas.js';

/** 영업 거래처 관리(P3-15): 매출처별 미수금·매출·진행 중 문서와 영업 활동 */
@ApiTags('sales-crm')
@Controller('sales')
export class SalesCrmController {
  constructor(private readonly crm: CrmService) {}

  @RequirePermission('sales', 'read')
  @Get('customers')
  @ZodResponse(CustomerListSchema, {
    description: '매출처 목록: 미수금(연령 구간)·올해 매출·진행 중 견적/주문·다음 할 일',
  })
  customers(@ZodQuery(CustomersQuerySchema) query: z.infer<typeof CustomersQuerySchema>) {
    return this.crm.customers(query.date);
  }

  @RequirePermission('sales', 'read')
  @Get('customers/:partnerId')
  @ZodResponse(CustomerDetailSchema, { description: '매출처 상세: 요약·최근 판매 문서·영업 이력' })
  customer(
    @UuidParam('partnerId') partnerId: string,
    @ZodQuery(CustomersQuerySchema) query: z.infer<typeof CustomersQuerySchema>,
  ) {
    return this.crm.customer(partnerId, query.date);
  }

  @RequirePermission('sales', 'write')
  @Post('customers/:partnerId/activities')
  @ZodResponse(SalesActivitySchema, { status: 201, description: '영업 활동 기록' })
  createActivity(
    @UuidParam('partnerId') partnerId: string,
    @ZodBody(SalesActivityInputSchema) body: SalesActivityInput,
  ) {
    return this.crm.createActivity(partnerId, body);
  }

  @RequirePermission('sales', 'read')
  @Get('activities/due')
  @ZodResponse(z.array(SalesActivitySchema), {
    description: '기준일까지 해야 할(완료하지 않은) 다음 할 일',
  })
  due(@ZodQuery(CustomersQuerySchema) query: z.infer<typeof CustomersQuerySchema>) {
    return this.crm.due(query.date);
  }

  @RequirePermission('sales', 'write')
  @Patch('activities/:id')
  @ZodResponse(SalesActivitySchema, { description: '영업 활동 수정(다음 할 일 완료 포함)' })
  updateActivity(
    @UuidParam('id') id: string,
    @ZodBody(SalesActivityUpdateSchema) body: SalesActivityUpdateInput,
  ) {
    return this.crm.updateActivity(id, body);
  }

  @RequirePermission('sales', 'write')
  @Delete('activities/:id')
  @HttpCode(204)
  async removeActivity(@UuidParam('id') id: string): Promise<void> {
    await this.crm.removeActivity(id);
  }
}
