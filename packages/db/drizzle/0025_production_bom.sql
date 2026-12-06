CREATE TABLE "bom_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"bom_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"component_item_id" uuid NOT NULL,
	"qty" numeric(15, 3) NOT NULL,
	"loss_rate" numeric(5, 2) DEFAULT 0 NOT NULL,
	"memo" text,
	CONSTRAINT "bom_lines_qty_ck" CHECK (qty > 0),
	CONSTRAINT "bom_lines_loss_rate_ck" CHECK (loss_rate >= 0 and loss_rate < 100)
);
--> statement-breakpoint
ALTER TABLE "bom_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "boms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"base_qty" numeric(15, 3) DEFAULT 1 NOT NULL,
	"memo" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boms_base_qty_ck" CHECK (base_qty > 0)
);
--> statement-breakpoint
ALTER TABLE "boms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_bom_id_boms_id_fk" FOREIGN KEY ("bom_id") REFERENCES "public"."boms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_component_item_id_items_id_fk" FOREIGN KEY ("component_item_id") REFERENCES "public"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boms" ADD CONSTRAINT "boms_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boms" ADD CONSTRAINT "boms_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boms" ADD CONSTRAINT "boms_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bom_lines_component_uq" ON "bom_lines" USING btree ("bom_id","component_item_id");--> statement-breakpoint
CREATE INDEX "bom_lines_component_idx" ON "bom_lines" USING btree ("company_id","component_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "boms_company_item_uq" ON "boms" USING btree ("company_id","item_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bom_lines" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "boms" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE TRIGGER boms_guard BEFORE INSERT OR UPDATE ON boms
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('items:item_id');--> statement-breakpoint
CREATE TRIGGER bom_lines_guard BEFORE INSERT OR UPDATE ON bom_lines
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('boms:bom_id', 'items:component_item_id');
