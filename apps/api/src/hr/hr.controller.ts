import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type DependentInput,
  DependentInputSchema,
  type DependentUpdateInput,
  DependentUpdateSchema,
  type EmployeeInput,
  EmployeeInputSchema,
  type EmployeeInviteInput,
  EmployeeInviteSchema,
  type EmployeeListQuery,
  EmployeeListQuerySchema,
  type EmployeeUpdateInput,
  EmployeeUpdateSchema,
  type HrActionInput,
  HrActionInputSchema,
  type HrActionListQuery,
  HrActionListQuerySchema,
  type OrgDepartmentInput,
  OrgDepartmentInputSchema,
  type OrgDepartmentUpdateInput,
  OrgDepartmentUpdateSchema,
} from '@wellbuddy/shared';
import { z } from 'zod';
import { RequirePermission } from '../auth/decorators.js';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import {
  EmployeeInviteResultSchema,
  EmployeeListRowSchema,
  EmployeeSchema,
  EmployeeSensitiveSchema,
  HrActionSchema,
  HrMemberSchema,
  OrgChartSchema,
} from './hr.schemas.js';
import { HrService } from './hr.service.js';
import { OrgService } from './org.service.js';

const IdSchema = z.object({ id: z.uuid() });

/** 인사(P5-01·02): 사원 인사카드·부양가족·인사발령·조직도 */
@ApiTags('hr')
@Controller('hr')
export class HrController {
  constructor(
    private readonly hr: HrService,
    private readonly orgs: OrgService,
  ) {}

  // ── 사원 ──────────────────────────────────────────────

  @RequirePermission('hr', 'read')
  @Get('employees')
  @ZodResponse(z.array(EmployeeListRowSchema), { description: '사원 목록(이름 순)' })
  list(@ZodQuery(EmployeeListQuerySchema) query: EmployeeListQuery) {
    return this.hr.list(query);
  }

  @RequirePermission('hr', 'write')
  @Post('employees')
  @ZodResponse(EmployeeSchema, { status: 201, description: '사원 등록(사번을 비우면 E0001 …)' })
  create(@ZodBody(EmployeeInputSchema) body: EmployeeInput) {
    return this.hr.create(body);
  }

  @RequirePermission('hr', 'read')
  @Get('employees/:id')
  @ZodResponse(EmployeeSchema, {
    description: '인사카드(개인정보·근로계약은 인사 관리 권한이나 본인일 때만)',
  })
  get(@UuidParam('id') id: string) {
    return this.hr.get(id);
  }

  @RequirePermission('hr', 'write')
  @Patch('employees/:id')
  @ZodResponse(EmployeeSchema, { description: '인사카드 수정(부서·직급·직책은 인사발령으로)' })
  update(@UuidParam('id') id: string, @ZodBody(EmployeeUpdateSchema) body: EmployeeUpdateInput) {
    return this.hr.update(id, body);
  }

  @RequirePermission('hr', 'write')
  @Delete('employees/:id')
  @HttpCode(204)
  async remove(@UuidParam('id') id: string): Promise<void> {
    await this.hr.remove(id);
  }

  @RequirePermission('hr', 'write')
  @Get('employees/:id/sensitive')
  @ZodResponse(EmployeeSensitiveSchema, {
    description: '주민등록번호·계좌번호 원문(감사로그를 남긴다)',
  })
  sensitive(@UuidParam('id') id: string) {
    return this.hr.sensitive(id);
  }

  @RequirePermission('hr', 'write')
  @Post('employees/:id/dependents')
  @ZodResponse(EmployeeSchema, { status: 201, description: '부양가족 추가' })
  addDependent(@UuidParam('id') id: string, @ZodBody(DependentInputSchema) body: DependentInput) {
    return this.hr.addDependent(id, body);
  }

  @RequirePermission('hr', 'write')
  @Patch('employees/:id/dependents/:dependentId')
  @ZodResponse(EmployeeSchema, { description: '부양가족 수정' })
  updateDependent(
    @UuidParam('id') id: string,
    @UuidParam('dependentId') dependentId: string,
    @ZodBody(DependentUpdateSchema) body: DependentUpdateInput,
  ) {
    return this.hr.updateDependent(id, dependentId, body);
  }

  @RequirePermission('hr', 'write')
  @Delete('employees/:id/dependents/:dependentId')
  @ZodResponse(EmployeeSchema, { description: '부양가족 삭제' })
  removeDependent(@UuidParam('id') id: string, @UuidParam('dependentId') dependentId: string) {
    return this.hr.removeDependent(id, dependentId);
  }

  @RequirePermission('hr', 'write')
  @Post('employees/:id/actions')
  @ZodResponse(EmployeeSchema, {
    status: 201,
    description: '인사발령(발령일이 오면 부서·직급·직책·상태에 반영)',
  })
  addAction(@UuidParam('id') id: string, @ZodBody(HrActionInputSchema) body: HrActionInput) {
    return this.hr.addAction(id, body);
  }

  @RequirePermission('hr', 'write')
  @Delete('employees/:id/actions/:actionId')
  @ZodResponse(EmployeeSchema, { description: '마지막 인사발령 취소(이전 값으로 되돌린다)' })
  cancelAction(@UuidParam('id') id: string, @UuidParam('actionId') actionId: string) {
    return this.hr.cancelAction(id, actionId);
  }

  @RequirePermission('hr', 'write')
  @Post('employees/:id/invite')
  @ZodResponse(EmployeeInviteResultSchema, {
    status: 201,
    description: '로그인 주기: 이미 구성원이면 연결, 아니면 초대 메일',
  })
  invite(@UuidParam('id') id: string, @ZodBody(EmployeeInviteSchema) body: EmployeeInviteInput) {
    return this.hr.invite(id, body);
  }

  @RequirePermission('hr', 'read')
  @Get('actions')
  @ZodResponse(z.array(HrActionSchema), { description: '인사발령 대장(최근 순)' })
  actions(@ZodQuery(HrActionListQuerySchema) query: HrActionListQuery) {
    return this.hr.listActions(query);
  }

  @RequirePermission('hr', 'write')
  @Get('members')
  @ZodResponse(z.array(HrMemberSchema), { description: '사원과 연결할 수 있는 회사 구성원' })
  members() {
    return this.hr.members();
  }

  // ── 조직도 ────────────────────────────────────────────

  @RequirePermission('hr', 'read')
  @Get('org')
  @ZodResponse(OrgChartSchema, { description: '조직도(부서 계층·부서장·소속 사원)' })
  org() {
    return this.orgs.chart();
  }

  @RequirePermission('hr', 'write')
  @Post('departments')
  @ZodResponse(IdSchema, { status: 201, description: '부서 추가(코드를 비우면 D01 …)' })
  createDepartment(@ZodBody(OrgDepartmentInputSchema) body: OrgDepartmentInput) {
    return this.orgs.create(body);
  }

  @RequirePermission('hr', 'write')
  @Patch('departments/:id')
  @ZodResponse(IdSchema, { description: '부서 수정(상위 부서·부서장·순서·사용 여부)' })
  updateDepartment(
    @UuidParam('id') id: string,
    @ZodBody(OrgDepartmentUpdateSchema) body: OrgDepartmentUpdateInput,
  ) {
    return this.orgs.update(id, body);
  }
}
