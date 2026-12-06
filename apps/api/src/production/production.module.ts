import { Module } from '@nestjs/common';
import { BomsController } from './boms.controller.js';
import { BomsService } from './boms.service.js';
import { MrpService } from './mrp.service.js';
import { PlansController } from './plans.controller.js';
import { PlansService } from './plans.service.js';

/** 생산(P4) */
@Module({
  controllers: [BomsController, PlansController],
  providers: [BomsService, PlansService, MrpService],
  exports: [BomsService],
})
export class ProductionModule {}
