import { Module } from '@nestjs/common';
import { CompaniesModule } from '../companies/companies.module.js';
import { HrController } from './hr.controller.js';
import { HrService } from './hr.service.js';
import { OrgService } from './org.service.js';

/** 인사(P5-01·02) */
@Module({
  imports: [CompaniesModule],
  controllers: [HrController],
  providers: [HrService, OrgService],
  exports: [HrService],
})
export class HrModule {}
