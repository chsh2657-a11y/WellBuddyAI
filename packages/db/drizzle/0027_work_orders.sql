CREATE TABLE "work_order_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"required_qty" numeric(15, 3) NOT NULL,
	"bom_qty" numeric(15, 3) NOT NULL,
	"bom_base_qty" numeric(15, 3) NOT NULL,
	"loss_rate" numeric(5, 2) DEFAULT 0 NOT NULL,
	CONSTRAINT "work_order_materials_qty_ck" CHECK (required_qty > 0)
);
--> statement-breakpoint
ALTER TABLE "work_order_materials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"wo_no" text NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" numeric(15, 3) NOT NULL,
	"start_date" date NOT NULL,
	"due_date" date,
	"warehouse_id" uuid NOT NULL,
	"material_warehouse_id" uuid NOT NULL,
	"plan_id" uuid,
	"partner_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"completed_at" timestamp with time zone,
	"memo" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_orders_qty_ck" CHECK (qty > 0),
	CONSTRAINT "work_orders_status_ck" CHECK (status in ('open', 'completed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "work_orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_moves" DROP CONSTRAINT "stock_moves_costing_ck";--> statement-breakpoint
ALTER TABLE "trade_docs" DROP CONSTRAINT "trade_docs_kind_ck";--> statement-breakpoint
ALTER TABLE "stock_moves" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_moves" ADD COLUMN "direct_cost" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_moves" ADD COLUMN "allocated_cost" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "trade_docs" ADD COLUMN "work_order_id" uuid;--> statement-breakpoint
ALTER TABLE "work_order_materials" ADD CONSTRAINT "work_order_materials_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_materials" ADD CONSTRAINT "work_order_materials_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_materials" ADD CONSTRAINT "work_order_materials_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_material_warehouse_id_warehouses_id_fk" FOREIGN KEY ("material_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_plan_id_production_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."production_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_materials_uq" ON "work_order_materials" USING btree ("work_order_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_orders_company_no_uq" ON "work_orders" USING btree ("company_id","wo_no");--> statement-breakpoint
CREATE INDEX "work_orders_company_date_idx" ON "work_orders" USING btree ("company_id","start_date");--> statement-breakpoint
CREATE INDEX "work_orders_plan_idx" ON "work_orders" USING btree ("plan_id");--> statement-breakpoint
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_group_id_work_orders_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."work_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_docs" ADD CONSTRAINT "trade_docs_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_moves_group_idx" ON "stock_moves" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "trade_docs_work_order_idx" ON "trade_docs" USING btree ("work_order_id");--> statement-breakpoint
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_derived_ck" CHECK (costing <> 'derived' or group_id is not null);--> statement-breakpoint
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_cost_ck" CHECK (direct_cost >= 0 and allocated_cost >= 0);--> statement-breakpoint
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_costing_ck" CHECK (costing in ('fixed', 'average', 'none', 'derived'));--> statement-breakpoint
ALTER TABLE "trade_docs" ADD CONSTRAINT "trade_docs_work_order_ck" CHECK ((kind in ('production_issue', 'production_receipt')) = (work_order_id is not null));--> statement-breakpoint
ALTER TABLE "trade_docs" ADD CONSTRAINT "trade_docs_kind_ck" CHECK (kind in ('quote', 'sales_order', 'shipment', 'sale', 'sales_return', 'purchase_order', 'receipt', 'purchase', 'purchase_return', 'transfer', 'adjustment', 'opening', 'production_issue', 'production_receipt'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_materials" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_orders" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE TRIGGER work_orders_guard BEFORE INSERT OR UPDATE ON work_orders
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('items:item_id', 'warehouses:warehouse_id', 'warehouses:material_warehouse_id', 'production_plans:plan_id', 'partners:partner_id');--> statement-breakpoint
CREATE TRIGGER work_order_materials_guard BEFORE INSERT OR UPDATE ON work_order_materials
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('work_orders:work_order_id', 'items:item_id');--> statement-breakpoint
DROP TRIGGER trade_docs_guard ON trade_docs;
--> statement-breakpoint
CREATE TRIGGER trade_docs_guard BEFORE INSERT OR UPDATE ON trade_docs
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('partners:partner_id', 'warehouses:warehouse_id', 'warehouses:to_warehouse_id', 'trade_docs:source_doc_id', 'journal_entries:entry_id', 'journal_entries:cost_entry_id', 'tax_invoices:tax_invoice_id', 'work_orders:work_order_id');--> statement-breakpoint
DROP TRIGGER stock_moves_guard ON stock_moves;
--> statement-breakpoint
CREATE TRIGGER stock_moves_guard BEFORE INSERT OR UPDATE ON stock_moves
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('items:item_id', 'warehouses:warehouse_id', 'trade_docs:doc_id', 'trade_doc_lines:doc_line_id', 'work_orders:group_id');
