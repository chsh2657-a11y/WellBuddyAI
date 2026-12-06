import { Module } from '@nestjs/common';
import { SalesModule } from '../sales/sales.module.js';
import { BomsController } from './boms.controller.js';
import { BomsService } from './boms.service.js';
import { MrpService } from './mrp.service.js';
import { PlansController } from './plans.controller.js';
import { ProcessesController } from './processes.controller.js';
import { ProcessesService } from './processes.service.js';
import { PlansService } from './plans.service.js';
import { WorkOrdersController } from './work-orders.controller.js';
import { WorkOrdersService } from './work-orders.service.js';

/** 생산(P4) */
@Module({
  imports: [SalesModule],
  controllers: [BomsController, PlansController, WorkOrdersController, ProcessesController],
  providers: [BomsService, PlansService, MrpService, WorkOrdersService, ProcessesService],
  exports: [BomsService],
})
export class ProductionModule {}
