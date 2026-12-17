import { Module } from '@nestjs/common';
import { ApprovalDocsController } from './approval-docs.controller.js';
import { ApprovalDocsService } from './approval-docs.service.js';
import { ApprovalSettingsController } from './approval-settings.controller.js';
import { ApprovalSettingsService } from './approval-settings.service.js';

/** 전자결재(P5-03~10) */
@Module({
  controllers: [ApprovalSettingsController, ApprovalDocsController],
  providers: [ApprovalSettingsService, ApprovalDocsService],
  exports: [ApprovalSettingsService, ApprovalDocsService],
})
export class ApprovalModule {}
