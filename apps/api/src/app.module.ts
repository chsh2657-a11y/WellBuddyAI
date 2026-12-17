import {
  type DynamicModule,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AccessModule } from './access/access.module.js';
import { AccountingModule } from './accounting/accounting.module.js';
import { ApprovalModule } from './approval/approval.module.js';
import { GroupwareModule } from './groupware/groupware.module.js';
import { AuditInterceptor } from './audit/audit.interceptor.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthGuard, PermissionGuard } from './auth/auth.guard.js';
import { AuthModule } from './auth/auth.module.js';
import { CompaniesModule } from './companies/companies.module.js';
import { CryptoModule } from './common/crypto/crypto.module.js';
import { AllExceptionsFilter } from './common/errors.js';
import { RequestContextMiddleware } from './common/request-context.js';
import { ZodSerializerInterceptor } from './common/zod.js';
import { ConfigModule } from './config/config.module.js';
import { APP_CONFIG, type AppConfig, loadConfig } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { AutoJournalModule } from './auto-journal/auto-journal.module.js';
import { EvidenceModule } from './evidence/evidence.module.js';
import { ProductionModule } from './production/production.module.js';
import { SalesModule } from './sales/sales.module.js';
import { FilesModule } from './files/files.module.js';
import { HrModule } from './hr/hr.module.js';
import { HealthController } from './health/health.controller.js';
import { ImportsModule } from './imports/imports.module.js';
import { IntegrationsModule } from './integrations/integrations.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { MailModule } from './mail/mail.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { RedisModule } from './redis/redis.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { StorageModule } from './storage/storage.module.js';
import { TestHooksModule } from './test-hooks/test-hooks.module.js';

@Module({})
export class AppModule implements NestModule {
  static forRoot(config?: AppConfig): DynamicModule {
    const testHooks = (config ?? loadConfig()).testHooks;
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        ThrottlerModule.forRootAsync({
          inject: [APP_CONFIG],
          useFactory: (c: AppConfig) => ({
            throttlers: [{ name: 'default', ttl: 60_000, limit: 600 }],
            // 통합 테스트는 짧은 시간에 가입·로그인을 반복하므로 요청 제한을 끈다
            skipIf: () => c.env === 'test',
          }),
        }),
        DbModule,
        RedisModule,
        CryptoModule,
        MailModule,
        StorageModule,
        JobsModule,
        AuditModule,
        NotificationsModule,
        ImportsModule,
        AuthModule,
        CompaniesModule,
        AccessModule,
        SettingsModule,
        IntegrationsModule,
        FilesModule,
        AccountingModule,
        EvidenceModule,
        AutoJournalModule,
        SalesModule,
        ProductionModule,
        HrModule,
        ApprovalModule,
        GroupwareModule,
        ...(testHooks ? [TestHooksModule] : []),
      ],
      controllers: [HealthController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
        { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
