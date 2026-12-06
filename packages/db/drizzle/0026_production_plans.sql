CREATE TABLE "production_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"plan_date" date NOT NULL,
	"qty" numeric(15, 3) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"source_line_id" uuid,
	"memo" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_plans_qty_ck" CHECK (qty > 0),
	CONSTRAINT "production_plans_status_ck" CHECK (status in ('open', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "production_plans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_source_line_id_trade_doc_lines_id_fk" FOREIGN KEY ("source_line_id") REFERENCES "public"."trade_doc_lines"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "production_plans_date_idx" ON "production_plans" USING btree ("company_id","plan_date");--> statement-breakpoint
CREATE INDEX "production_plans_source_idx" ON "production_plans" USING btree ("source_line_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production_plans" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE TRIGGER production_plans_guard BEFORE INSERT OR UPDATE ON production_plans
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('items:item_id', 'trade_doc_lines:source_line_id');
