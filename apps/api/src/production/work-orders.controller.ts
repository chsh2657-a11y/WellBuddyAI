import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type StepLogInput,
  StepLogInputSchema,
  type StepUpdateInput,
  StepUpdateSchema,
  type WorkOrderInput,
  WorkOrderInputSchema,
  type WorkOrderIssueInput,
  WorkOrderIssueSchema,
  type WorkOrderReceiptInput,
  WorkOrderReceiptSchema,
  type WorkOrderUpdateInput,
  WorkOrderUpdateSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import {
  BoardRowSchema,
  OutsourcingQuerySchema,
  OutsourcingRowSchema,
  WorkOrderDocResultSchema,
  WorkOrderListQuerySchema,
  WorkOrderListRowSchema,
  WorkOrderSchema,
} from './production.schemas.js';
import { WorkOrdersService } from './work-orders.service.js';

/** 작업지시(P4-04)와 자재출고·생산입고(P4-05) */
@ApiTags('production')
@Controller('production/work-orders')
export class WorkOrdersController {
  constructor(private readonly workOrders: WorkOrdersService) {}

  @RequirePermission('production', 'read')
  @Get()
  @ZodResponse(z.array(WorkOrderListRowSchema), { description: '작업지시 목록(시작일 최근 순)' })
  list(@ZodQuery(WorkOrderListQuerySchema) query: z.infer<typeof WorkOrderListQuerySchema>) {
    return this.workOrders.list(query);
  }

  @RequirePermission('production', 'read')
  @Get('outsourcing')
  @ZodResponse(z.array(OutsourcingRowSchema), {
    description: '외주 현황: 외주처별 외주 지시, 입고 누계, 외주가공비, 외주처에 남은 사급 자재',
  })
  outsourcing(@ZodQuery(OutsourcingQuerySchema) query: z.infer<typeof OutsourcingQuerySchema>) {
    return this.workOrders.outsourcing(query);
  }

  @RequirePermission('production', 'read')
  @Get('board')
  @ZodResponse(z.array(BoardRowSchema), {
    description: '공정 진행 보드: 진행 중인 작업지시의 공정별 양품·불량·상태',
  })
  board() {
    return this.workOrders.board();
  }

  @RequirePermission('production', 'write')
  @Post()
  @ZodResponse(WorkOrderSchema, {
    status: 201,
    description: '작업지시 작성(BOM 1단계를 자재 소요량으로 남긴다)',
  })
  create(@ZodBody(WorkOrderInputSchema) body: WorkOrderInput) {
    return this.workOrders.create(body);
  }

  @RequirePermission('production', 'read')
  @Get(':id')
  @ZodResponse(WorkOrderSchema, {
    description: '작업지시: 자재 소요·출고, 생산입고 누계, 재공품, 문서',
  })
  get(@UuidParam('id') id: string) {
    return this.workOrders.get(id);
  }

  @RequirePermission('production', 'write')
  @Patch(':id')
  @ZodResponse(WorkOrderSchema, { description: '작업지시 수정(수량은 문서가 없을 때만)' })
  update(@UuidParam('id') id: string, @ZodBody(WorkOrderUpdateSchema) body: WorkOrderUpdateInput) {
    return this.workOrders.update(id, body);
  }

  @RequirePermission('production', 'write')
  @Post(':id/issues')
  @ZodResponse(WorkOrderDocResultSchema, {
    status: 201,
    description: '자재출고: 자재가 재공품이 된다(줄을 비우면 남은 소요량 전부)',
  })
  issue(@UuidParam('id') id: string, @ZodBody(WorkOrderIssueSchema) body: WorkOrderIssueInput) {
    return this.workOrders.issue(id, body);
  }

  @RequirePermission('production', 'write')
  @Post(':id/receipts')
  @ZodResponse(WorkOrderDocResultSchema, {
    status: 201,
    description: '생산입고: BOM 기준 자재 자동 소모, 재공품 → 제품 전표',
  })
  receipt(
    @UuidParam('id') id: string,
    @ZodBody(WorkOrderReceiptSchema) body: WorkOrderReceiptInput,
  ) {
    return this.workOrders.receipt(id, body);
  }

  @RequirePermission('production', 'write')
  @Post(':id/steps/:stepId/logs')
  @ZodResponse(WorkOrderSchema, {
    status: 201,
    description: '공정 실적 등록(양품 누계는 앞 공정 양품 누계를 넘을 수 없다)',
  })
  addLog(
    @UuidParam('id') id: string,
    @UuidParam('stepId') stepId: string,
    @ZodBody(StepLogInputSchema) body: StepLogInput,
  ) {
    return this.workOrders.addLog(id, stepId, body);
  }

  @RequirePermission('production', 'write')
  @Patch(':id/steps/:stepId')
  @ZodResponse(WorkOrderSchema, { description: '공정 상태 바꾸기(대기·진행·완료)' })
  updateStep(
    @UuidParam('id') id: string,
    @UuidParam('stepId') stepId: string,
    @ZodBody(StepUpdateSchema) body: StepUpdateInput,
  ) {
    return this.workOrders.updateStep(id, stepId, body);
  }

  @RequirePermission('production', 'write')
  @Delete(':id/step-logs/:logId')
  @ZodResponse(WorkOrderSchema, { description: '공정 실적 지우기(다음 공정이 더 진행했으면 거부)' })
  removeLog(@UuidParam('id') id: string, @UuidParam('logId') logId: string) {
    return this.workOrders.removeLog(id, logId);
  }

  @RequirePermission('production', 'write')
  @Post(':id/complete')
  @HttpCode(200)
  @ZodResponse(WorkOrderSchema, {
    description: '완료: 마지막 생산입고가 남은 재공품을 모두 가져간다',
  })
  complete(@UuidParam('id') id: string) {
    return this.workOrders.complete(id);
  }

  @RequirePermission('production', 'write')
  @Post(':id/reopen')
  @HttpCode(200)
  @ZodResponse(WorkOrderSchema, { description: '완료한 작업지시를 다시 연다' })
  reopen(@UuidParam('id') id: string) {
    return this.workOrders.reopen(id);
  }

  @RequirePermission('production', 'write')
  @Post(':id/cancel')
  @HttpCode(200)
  @ZodResponse(WorkOrderSchema, { description: '취소(자재출고·생산입고가 없을 때)' })
  cancel(@UuidParam('id') id: string) {
    return this.workOrders.cancel(id);
  }
}
