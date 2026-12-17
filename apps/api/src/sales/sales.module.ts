import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { CrmService } from './crm.service.js';
import { InventoryService } from './inventory.service.js';
import { ItemsImport } from './items.import.js';
import { ItemsService } from './items.service.js';
import { PartnerPricesService } from './partner-prices.service.js';
import { SalesCrmController } from './sales-crm.controller.js';
import { SalesMasterController } from './sales-master.controller.js';
import { TradeDocsController } from './trade-docs.controller.js';
import { TradeDocsService } from './trade-docs.service.js';
import { TradePostingService } from './trade-posting.service.js';
import { TradeTaxInvoiceService } from './trade-tax-invoice.service.js';
import { WarehousesService } from './warehouses.service.js';

/** 영업·구매·재고(P3) */
@Module({
  imports: [AccountingModule, EvidenceModule],
  controllers: [SalesMasterController, TradeDocsController, SalesCrmController],
  providers: [
    ItemsService,
    WarehousesService,
    PartnerPricesService,
    ItemsImport,
    InventoryService,
    TradePostingService,
    TradeDocsService,
    TradeTaxInvoiceService,
    CrmService,
  ],
  exports: [ItemsService, WarehousesService, InventoryService, TradeDocsService],
})
export class SalesModule {}
