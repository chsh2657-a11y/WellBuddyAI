import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type ApprovalActionInput,
  ApprovalActionSchema,
  type ApprovalDocInput,
  ApprovalDocInputSchema,
  type ApprovalDocUpdateInput,
  ApprovalDocUpdateSchema,
  type ApprovalEvidenceRefsQuery,
  ApprovalEvidenceRefsQuerySchema,
  type ApprovalFromEvidenceInput,
  ApprovalFromEvidenceSchema,
  type ApprovalInboxQuery,
  ApprovalInboxQuerySchema,
  type ApprovalRejectInput,
  ApprovalRejectSchema,
  type DelegationInput,
  DelegationInputSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import {
  ApprovalDocSchema,
  DelegationSchema,
  EvidenceRefSchema,
  InboxCountsSchema,
  InboxRowSchema,
} from './approval.schemas.js';
import { ApprovalDocsService } from './approval-docs.service.js';
import { ApprovalProcessorsService } from './approval-processors.service.js';

/** 결재 문서(P5-06·07): 기안·상신·승인·반려·회수, 결재함, 부재 위임 */
@ApiTags('approval')
@Controller('approval')
export class ApprovalDocsController {
  constructor(
    private readonly docs: ApprovalDocsService,
    private readonly processors: ApprovalProcessorsService,
  ) {}

  @RequirePermission('approval', 'read')
  @Get('inbox')
  @ZodResponse(z.array(InboxRowSchema), {
    description: '결재함(대기·진행·완료·참조·반려·임시 저장)',
  })
  inbox(@ZodQuery(ApprovalInboxQuerySchema) query: ApprovalInboxQuery) {
    return this.docs.inbox(query.box, query.q);
  }

  @RequirePermission('approval', 'read')
  @Get('inbox/counts')
  @ZodResponse(InboxCountsSchema, { description: '결재 대기·안 읽은 참조 건수(메뉴 배지)' })
  counts() {
    return this.docs.counts();
  }

  @RequirePermission('approval', 'write')
  @Post('docs')
  @ZodResponse(ApprovalDocSchema, {
    status: 201,
    description: '기안 저장(submit 이면 바로 상신). 결재선을 비우면 전결 규정으로 자동 지정',
  })
  create(@ZodBody(ApprovalDocInputSchema) body: ApprovalDocInput) {
    return this.docs.create(body);
  }

  @RequirePermission('approval', 'write')
  @Post('docs/from-evidence')
  @ZodResponse(ApprovalDocSchema, {
    status: 201,
    description:
      '증빙센터 원클릭 지출결의(P5-10): 카드 승인·현금영수증·영수증으로 지출결의서 초안(영수증 파일 첨부)',
  })
  fromEvidence(@ZodBody(ApprovalFromEvidenceSchema) body: ApprovalFromEvidenceInput) {
    return this.processors.draftFromEvidence(body);
  }

  @RequirePermission('evidence', 'read')
  @Get('evidence-refs')
  @ZodResponse(z.array(EvidenceRefSchema), {
    description: '증빙센터 표시용: 이 증빙들을 쓰는 지출결의(작성중·회수·진행·승인)',
  })
  evidenceRefs(@ZodQuery(ApprovalEvidenceRefsQuerySchema) query: ApprovalEvidenceRefsQuery) {
    return this.processors.evidenceRefs(query.ids);
  }

  @RequirePermission('approval', 'read')
  @Get('docs/:id')
  @ZodResponse(ApprovalDocSchema, { description: '결재 문서(기안자·결재선·관리자만)' })
  get(@UuidParam('id') id: string) {
    return this.docs.get(id);
  }

  @RequirePermission('approval', 'write')
  @Patch('docs/:id')
  @ZodResponse(ApprovalDocSchema, { description: '작성중·회수한 문서 고치기' })
  update(
    @UuidParam('id') id: string,
    @ZodBody(ApprovalDocUpdateSchema) body: ApprovalDocUpdateInput,
  ) {
    return this.docs.update(id, body);
  }

  @RequirePermission('approval', 'write')
  @Delete('docs/:id')
  @HttpCode(204)
  async remove(@UuidParam('id') id: string): Promise<void> {
    await this.docs.remove(id);
  }

  @RequirePermission('approval', 'write')
  @Post('docs/:id/submit')
  @HttpCode(200)
  @ZodResponse(ApprovalDocSchema, { description: '상신' })
  submit(@UuidParam('id') id: string) {
    return this.docs.submit(id);
  }

  @RequirePermission('approval', 'write')
  @Post('docs/:id/approve')
  @HttpCode(200)
  @ZodResponse(ApprovalDocSchema, { description: '승인(합의 포함, 대결 가능)' })
  approve(@UuidParam('id') id: string, @ZodBody(ApprovalActionSchema) body: ApprovalActionInput) {
    return this.docs.act(id, 'approve', body.comment ?? null);
  }

  @RequirePermission('approval', 'write')
  @Post('docs/:id/reject')
  @HttpCode(200)
  @ZodResponse(ApprovalDocSchema, { description: '반려(사유 필수)' })
  reject(@UuidParam('id') id: string, @ZodBody(ApprovalRejectSchema) body: ApprovalRejectInput) {
    return this.docs.act(id, 'reject', body.comment);
  }

  @RequirePermission('approval', 'write')
  @Post('docs/:id/withdraw')
  @HttpCode(200)
  @ZodResponse(ApprovalDocSchema, { description: '회수(아무도 처리하기 전)' })
  withdraw(@UuidParam('id') id: string) {
    return this.docs.withdraw(id);
  }

  @RequirePermission('approval', 'write')
  @Post('docs/:id/redraft')
  @ZodResponse(ApprovalDocSchema, { status: 201, description: '내용을 복사해 다시 기안' })
  redraft(@UuidParam('id') id: string) {
    return this.docs.redraft(id);
  }

  @RequirePermission('approval', 'write')
  @Post('docs/:id/reprocess')
  @HttpCode(200)
  @ZodResponse(ApprovalDocSchema, { description: '승인 뒤 자동 처리를 다시 한다' })
  reprocess(@UuidParam('id') id: string) {
    return this.docs.reprocess(id);
  }

  @RequirePermission('approval', 'read')
  @Get('delegations')
  @ZodResponse(z.array(DelegationSchema), { description: '내가 맡긴·맡은 부재 위임' })
  delegations() {
    return this.docs.delegations();
  }

  @RequirePermission('approval', 'write')
  @Post('delegations')
  @ZodResponse(z.array(DelegationSchema), { status: 201, description: '부재 위임(대결자 지정)' })
  createDelegation(@ZodBody(DelegationInputSchema) body: DelegationInput) {
    return this.docs.createDelegation(body);
  }

  @RequirePermission('approval', 'write')
  @Delete('delegations/:id')
  @ZodResponse(z.array(DelegationSchema), { description: '부재 위임 취소' })
  removeDelegation(@UuidParam('id') id: string) {
    return this.docs.removeDelegation(id);
  }
}
