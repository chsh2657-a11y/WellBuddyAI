import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { BomsController } from './boms.controller.js';
import { BomsService } from './boms.service.js';
import { CostingController } from './costing.controller.js';
import { CostingService } from './costing.service.js';
import { MrpService } from './mrp.service.js';
import { PlansController } from './plans.controller.js';
import { ProcessesController } from './processes.controller.js';
import { ProcessesService } from './processes.service.js';
import { PlansService } from './plans.service.js';
import { WorkOrdersController } from './work-orders.controller.js';
import { WorkOrdersService } from './work-orders.service.js';

/** 생산(P4) */
@Module({
  imports: [AccountingModule, SalesModule],
  controllers: [
    BomsController,
    PlansController,
    WorkOrdersController,
    ProcessesController,
    CostingController,
  ],
  providers: [
    BomsService,
    PlansService,
    MrpService,
    WorkOrdersService,
    ProcessesService,
    CostingService,
  ],
  exports: [BomsService],
})
export class ProductionModule {}
