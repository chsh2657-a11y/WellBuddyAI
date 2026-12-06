import { Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { companySettings, fileObjects } from '@wellbuddy/db';
import {
  isModuleEnabled,
  MODULE_KEYS,
  MODULES,
  type PrintSettings,
  PrintSettingsSchema,
  type UpdateModulesInput,
  UpdateModulesSchema,
} from '@wellbuddy/shared';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../auth/decorators.js';
import { AppException } from '../common/errors.js';
import { requireCompanyContext } from '../common/request-context.js';
import { ZodBody, ZodResponse } from '../common/zod.js';
import { DbService } from '../db/db.service.js';

const ModuleSettingSchema = z.object({
  key: z.string(),
  label: z.string(),
  phase: z.string(),
  available: z.boolean(),
  required: z.boolean(),
  enabled: z.boolean(),
});

/** 인쇄물에 넣을 수 있는 이미지 */
const PRINT_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

@ApiTags('settings')
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @RequirePermission('settings.menus', 'read')
  @Get('modules')
  @ZodResponse(z.array(ModuleSettingSchema), { description: '메뉴(업무 모듈) 사용 여부' })
  async modules() {
    const enabled = await this.loadEnabledModules();
    return MODULES.map((m) => ({ ...m, enabled: isModuleEnabled(m.key, enabled) }));
  }

  @RequirePermission('settings.menus', 'write')
  @Put('modules')
  @ZodResponse(z.array(ModuleSettingSchema))
  async updateModules(@ZodBody(UpdateModulesSchema) body: UpdateModulesInput) {
    const { companyId } = requireCompanyContext();
    const before = await this.loadEnabledModules();
    // 알려진 모듈만 저장하고, 필수 모듈(대시보드·설정)은 항상 켜 둔다
    const next = Object.fromEntries(
      MODULE_KEYS.map((key) => [key, isModuleEnabled(key, { ...before, ...body.enabledModules })]),
    );
    await this.db.tenant(async (tx) => {
      await tx
        .insert(companySettings)
        .values({ companyId, enabledModules: next })
        .onConflictDoUpdate({ target: companySettings.companyId, set: { enabledModules: next } });
      await this.audit.record(
        { action: 'settings.modules.update', entity: 'company_settings', before, after: next },
        tx,
      );
    });
    return MODULES.map((m) => ({ ...m, enabled: next[m.key]! }));
  }

  // ── 인쇄양식(P3-16) ──────────────────────────────

  /** 인쇄하는 사람(영업 권한)이 읽는다. 저장하지 않은 항목은 기본값 */
  @RequirePermission('sales', 'read')
  @Get('print')
  @ZodResponse(PrintSettingsSchema, {
    description: '인쇄양식 설정: 로고·직인·입금계좌·안내문·열 표시',
  })
  async printSettings(): Promise<PrintSettings> {
    const [row] = await this.db.tenant((tx) =>
      tx.select({ printSettings: companySettings.printSettings }).from(companySettings),
    );
    const parsed = PrintSettingsSchema.safeParse(row?.printSettings ?? {});
    return parsed.success ? parsed.data : PrintSettingsSchema.parse({});
  }

  @RequirePermission('settings.company', 'write')
  @Put('print')
  @ZodResponse(PrintSettingsSchema, { description: '인쇄양식 설정 저장' })
  async updatePrintSettings(@ZodBody(PrintSettingsSchema) body: PrintSettings) {
    const { companyId } = requireCompanyContext();
    const before = await this.printSettings();
    await this.db.tenant(async (tx) => {
      // 로고·직인은 이 회사가 올린 이미지 파일이어야 한다(다른 회사 파일은 RLS 로 보이지 않는다)
      const ids = [body.logoFileId, body.sealFileId].filter((x): x is string => !!x);
      if (ids.length) {
        const files = await tx
          .select({ id: fileObjects.id, mimeType: fileObjects.mimeType })
          .from(fileObjects)
          .where(inArray(fileObjects.id, ids));
        for (const id of ids) {
          const file = files.find((f) => f.id === id);
          if (!file || !PRINT_IMAGE_TYPES.has(file.mimeType)) {
            throw new AppException(
              'PRINT_IMAGE_INVALID',
              '로고·직인은 PNG·JPEG·WEBP 이미지 파일만 쓸 수 있습니다.',
            );
          }
        }
      }
      await tx
        .insert(companySettings)
        .values({ companyId, printSettings: body })
        .onConflictDoUpdate({ target: companySettings.companyId, set: { printSettings: body } });
      await this.audit.record(
        {
          action: 'settings.print.update',
          entity: 'company_settings',
          before,
          after: body,
        },
        tx,
      );
    });
    return body;
  }

  private async loadEnabledModules() {
    const [row] = await this.db.tenant((tx) =>
      tx.select({ enabledModules: companySettings.enabledModules }).from(companySettings),
    );
    return row?.enabledModules ?? {};
  }
}
