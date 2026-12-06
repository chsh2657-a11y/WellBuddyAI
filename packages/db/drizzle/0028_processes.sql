CREATE TABLE "item_routings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"process_id" uuid NOT NULL,
	"memo" text
);
--> statement-breakpoint
ALTER TABLE "item_routings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "processes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'internal' NOT NULL,
	"partner_id" uuid,
	"memo" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processes_kind_ck" CHECK (kind in ('internal', 'outsourced'))
);
--> statement-breakpoint
ALTER TABLE "processes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "work_order_step_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"log_date" date NOT NULL,
	"good_qty" numeric(15, 3) DEFAULT 0 NOT NULL,
	"defect_qty" numeric(15, 3) DEFAULT 0 NOT NULL,
	"worker" text,
	"memo" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_step_logs_qty_ck" CHECK (good_qty >= 0 and defect_qty >= 0 and good_qty + defect_qty > 0)
);
--> statement-breakpoint
ALTER TABLE "work_order_step_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "work_order_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"process_id" uuid NOT NULL,
	"name" text NOT NULL,
	"partner_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"good_qty" numeric(15, 3) DEFAULT 0 NOT NULL,
	"defect_qty" numeric(15, 3) DEFAULT 0 NOT NULL,
	"started_on" date,
	"finished_on" date,
	CONSTRAINT "work_order_steps_status_ck" CHECK (status in ('pending', 'in_progress', 'done')),
	CONSTRAINT "work_order_steps_qty_ck" CHECK (good_qty >= 0 and defect_qty >= 0)
);
--> statement-breakpoint
ALTER TABLE "work_order_steps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "item_routings" ADD CONSTRAINT "item_routings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_routings" ADD CONSTRAINT "item_routings_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_routings" ADD CONSTRAINT "item_routings_process_id_processes_id_fk" FOREIGN KEY ("process_id") REFERENCES "public"."processes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_step_logs" ADD CONSTRAINT "work_order_step_logs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_step_logs" ADD CONSTRAINT "work_order_step_logs_step_id_work_order_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."work_order_steps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_step_logs" ADD CONSTRAINT "work_order_step_logs_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_step_logs" ADD CONSTRAINT "work_order_step_logs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_steps" ADD CONSTRAINT "work_order_steps_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_steps" ADD CONSTRAINT "work_order_steps_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_steps" ADD CONSTRAINT "work_order_steps_process_id_processes_id_fk" FOREIGN KEY ("process_id") REFERENCES "public"."processes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_steps" ADD CONSTRAINT "work_order_steps_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "item_routings_seq_uq" ON "item_routings" USING btree ("item_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "item_routings_process_uq" ON "item_routings" USING btree ("item_id","process_id");--> statement-breakpoint
CREATE UNIQUE INDEX "processes_company_code_uq" ON "processes" USING btree ("company_id","code");--> statement-breakpoint
CREATE INDEX "work_order_step_logs_step_idx" ON "work_order_step_logs" USING btree ("step_id","log_date");--> statement-breakpoint
CREATE INDEX "work_order_step_logs_wo_idx" ON "work_order_step_logs" USING btree ("work_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_steps_seq_uq" ON "work_order_steps" USING btree ("work_order_id","seq");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_routings" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "processes" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_step_logs" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_steps" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE TRIGGER processes_guard BEFORE INSERT OR UPDATE ON processes
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('partners:partner_id');--> statement-breakpoint
CREATE TRIGGER item_routings_guard BEFORE INSERT OR UPDATE ON item_routings
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('items:item_id', 'processes:process_id');--> statement-breakpoint
CREATE TRIGGER work_order_steps_guard BEFORE INSERT OR UPDATE ON work_order_steps
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('work_orders:work_order_id', 'processes:process_id', 'partners:partner_id');--> statement-breakpoint
CREATE TRIGGER work_order_step_logs_guard BEFORE INSERT OR UPDATE ON work_order_step_logs
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('work_order_steps:step_id', 'work_orders:work_order_id');
