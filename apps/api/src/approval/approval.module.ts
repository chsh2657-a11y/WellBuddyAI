import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AutoJournalModule } from '../auto-journal/auto-journal.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { ApprovalDocsController } from './approval-docs.controller.js';
import { ApprovalDocsService } from './approval-docs.service.js';
import { ApprovalProcessorsService } from './approval-processors.service.js';
import { ApprovalSettingsController } from './approval-settings.controller.js';
import { ApprovalSettingsService } from './approval-settings.service.js';

/** 전자결재(P5-03~10) */
@Module({
  imports: [AccountingModule, SalesModule, AutoJournalModule],
  controllers: [ApprovalSettingsController, ApprovalDocsController],
  providers: [ApprovalSettingsService, ApprovalDocsService, ApprovalProcessorsService],
  exports: [ApprovalSettingsService, ApprovalDocsService],
})
export class ApprovalModule {}
