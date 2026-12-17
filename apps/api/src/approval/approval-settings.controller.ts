import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type ApprovalFormInput,
  ApprovalFormInputSchema,
  type ApprovalFormUpdateInput,
  ApprovalFormUpdateSchema,
  type ApprovalRuleInput,
  ApprovalRuleInputSchema,
  type ApprovalRuleUpdateInput,
  ApprovalRuleUpdateSchema,
  type LinePreviewQuery,
  LinePreviewQuerySchema,
  type LineTemplateInput,
  LineTemplateInputSchema,
  type LineTemplateUpdateInput,
  LineTemplateUpdateSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import {
  ApprovalFormSchema,
  ApprovalRuleSchema,
  LinePreviewSchema,
  LineTemplateSchema,
  LookupsSchema,
  PersonSchema,
} from './approval.schemas.js';
import { ApprovalSettingsService } from './approval-settings.service.js';

/** 전자결재 설정(P5-03·04·05): 양식·결재선 템플릿·전결 규정과 결재선 미리보기 */
@ApiTags('approval')
@Controller('approval')
export class ApprovalSettingsController {
  constructor(private readonly settings: ApprovalSettingsService) {}

  @RequirePermission('approval', 'read')
  @Get('forms')
  @ZodResponse(z.array(ApprovalFormSchema), { description: '결재 양식(기본 양식 5종 포함)' })
  forms() {
    return this.settings.listForms();
  }

  @RequirePermission('approval.settings', 'write')
  @Post('forms')
  @ZodResponse(ApprovalFormSchema, { status: 201, description: '사용자 정의 양식 추가' })
  createForm(@ZodBody(ApprovalFormInputSchema) body: ApprovalFormInput) {
    return this.settings.createForm(body);
  }

  @RequirePermission('approval.settings', 'write')
  @Patch('forms/:id')
  @ZodResponse(ApprovalFormSchema, { description: '양식 수정(기본 양식은 항목을 바꾸지 않는다)' })
  updateForm(
    @UuidParam('id') id: string,
    @ZodBody(ApprovalFormUpdateSchema) body: ApprovalFormUpdateInput,
  ) {
    return this.settings.updateForm(id, body);
  }

  @RequirePermission('approval', 'read')
  @Get('line-templates')
  @ZodResponse(z.array(LineTemplateSchema), { description: '결재선 템플릿' })
  templates() {
    return this.settings.listTemplates();
  }

  @RequirePermission('approval.settings', 'write')
  @Post('line-templates')
  @ZodResponse(LineTemplateSchema, { status: 201, description: '결재선 템플릿 추가' })
  createTemplate(@ZodBody(LineTemplateInputSchema) body: LineTemplateInput) {
    return this.settings.createTemplate(body);
  }

  @RequirePermission('approval.settings', 'write')
  @Patch('line-templates/:id')
  @ZodResponse(LineTemplateSchema, { description: '결재선 템플릿 수정' })
  updateTemplate(
    @UuidParam('id') id: string,
    @ZodBody(LineTemplateUpdateSchema) body: LineTemplateUpdateInput,
  ) {
    return this.settings.updateTemplate(id, body);
  }

  @RequirePermission('approval.settings', 'write')
  @Delete('line-templates/:id')
  @HttpCode(204)
  async removeTemplate(@UuidParam('id') id: string): Promise<void> {
    await this.settings.removeTemplate(id);
  }

  @RequirePermission('approval', 'read')
  @Get('rules')
  @ZodResponse(z.array(ApprovalRuleSchema), { description: '전결 규정(우선순위 순)' })
  rules() {
    return this.settings.listRules();
  }

  @RequirePermission('approval.settings', 'write')
  @Post('rules')
  @ZodResponse(ApprovalRuleSchema, { status: 201, description: '전결 규정 추가' })
  createRule(@ZodBody(ApprovalRuleInputSchema) body: ApprovalRuleInput) {
    return this.settings.createRule(body);
  }

  @RequirePermission('approval.settings', 'write')
  @Patch('rules/:id')
  @ZodResponse(ApprovalRuleSchema, { description: '전결 규정 수정' })
  updateRule(
    @UuidParam('id') id: string,
    @ZodBody(ApprovalRuleUpdateSchema) body: ApprovalRuleUpdateInput,
  ) {
    return this.settings.updateRule(id, body);
  }

  @RequirePermission('approval.settings', 'write')
  @Delete('rules/:id')
  @HttpCode(204)
  async removeRule(@UuidParam('id') id: string): Promise<void> {
    await this.settings.removeRule(id);
  }

  @RequirePermission('approval', 'read')
  @Get('line-preview')
  @ZodResponse(LinePreviewSchema, {
    description: '내가 이 양식·금액으로 기안하면 잡힐 결재선(전결 규정 → 양식 기본 → 부서장)',
  })
  preview(@ZodQuery(LinePreviewQuerySchema) query: LinePreviewQuery) {
    return this.settings.preview(query.formId, query.amount ?? 0);
  }

  @RequirePermission('approval', 'read')
  @Get('lookups')
  @ZodResponse(LookupsSchema, { description: '기안용 목록: 지출 계정·품목·매입 거래처' })
  lookups() {
    return this.settings.lookups();
  }

  @RequirePermission('approval', 'read')
  @Get('approvers')
  @ZodResponse(z.array(PersonSchema), { description: '결재선에 넣을 수 있는 사람' })
  approvers() {
    return this.settings.approvers();
  }
}
