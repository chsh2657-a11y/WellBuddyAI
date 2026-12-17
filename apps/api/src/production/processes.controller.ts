import { Controller, Delete, Get, HttpCode, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type ProcessInput,
  ProcessInputSchema,
  type ProcessUpdateInput,
  ProcessUpdateSchema,
  type RoutingInput,
  RoutingInputSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodResponse } from '../common/zod.js';
import { ProcessesService } from './processes.service.js';
import { ProcessSchema, RoutingSchema } from './production.schemas.js';

/** 공정 마스터와 품목 라우팅(P4-07) */
@ApiTags('production')
@Controller('production')
export class ProcessesController {
  constructor(private readonly processes: ProcessesService) {}

  @RequirePermission('production', 'read')
  @Get('processes')
  @ZodResponse(z.array(ProcessSchema), { description: '공정 목록(코드 순)' })
  list() {
    return this.processes.list();
  }

  @RequirePermission('production', 'write')
  @Post('processes')
  @ZodResponse(ProcessSchema, { status: 201, description: '공정 추가(코드를 비우면 P01, P02 …)' })
  create(@ZodBody(ProcessInputSchema) body: ProcessInput) {
    return this.processes.create(body);
  }

  @RequirePermission('production', 'write')
  @Patch('processes/:id')
  @ZodResponse(ProcessSchema, { description: '공정 수정' })
  update(@UuidParam('id') id: string, @ZodBody(ProcessUpdateSchema) body: ProcessUpdateInput) {
    return this.processes.update(id, body);
  }

  @RequirePermission('production', 'write')
  @Delete('processes/:id')
  @HttpCode(204)
  async remove(@UuidParam('id') id: string): Promise<void> {
    await this.processes.remove(id);
  }

  @RequirePermission('production', 'read')
  @Get('routings/:itemId')
  @ZodResponse(RoutingSchema, { description: '품목 라우팅(공정 순서)' })
  routing(@UuidParam('itemId') itemId: string) {
    return this.processes.routing(itemId);
  }

  @RequirePermission('production', 'write')
  @Put('routings/:itemId')
  @ZodResponse(RoutingSchema, { description: '품목 라우팅 저장(배열 순서가 공정 순서)' })
  saveRouting(
    @UuidParam('itemId') itemId: string,
    @ZodBody(RoutingInputSchema) body: RoutingInput,
  ) {
    return this.processes.saveRouting(itemId, body);
  }
}
