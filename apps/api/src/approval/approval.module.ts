import { Module } from '@nestjs/common';
import { ApprovalSettingsController } from './approval-settings.controller.js';
import { ApprovalSettingsService } from './approval-settings.service.js';

/** 전자결재(P5-03~10) */
@Module({
  controllers: [ApprovalSettingsController],
  providers: [ApprovalSettingsService],
  exports: [ApprovalSettingsService],
})
export class ApprovalModule {}
