CREATE TABLE "production_costings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"month" text NOT NULL,
	"basis" text NOT NULL,
	"processing_total" bigint DEFAULT 0 NOT NULL,
	"receipt_count" integer DEFAULT 0 NOT NULL,
	"entry_id" uuid,
	"signature" text NOT NULL,
	"calculated_by" uuid,
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_costings_basis_ck" CHECK (basis in ('material', 'qty')),
	CONSTRAINT "production_costings_month_ck" CHECK (month ~ '^[0-9]{4}-[0-9]{2}$')
);
--> statement-breakpoint
ALTER TABLE "production_costings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "production_costings" ADD CONSTRAINT "production_costings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_costings" ADD CONSTRAINT "production_costings_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_costings" ADD CONSTRAINT "production_costings_calculated_by_users_id_fk" FOREIGN KEY ("calculated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "production_costings_month_uq" ON "production_costings" USING btree ("company_id","month");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production_costings" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE TRIGGER production_costings_guard BEFORE INSERT OR UPDATE ON production_costings
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('journal_entries:entry_id');
