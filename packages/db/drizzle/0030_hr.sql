CREATE TABLE "employee_dependents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"relation" text NOT NULL,
	"name" text NOT NULL,
	"birth_date" date,
	"resident_no_enc" text,
	"resident_no_masked" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"lives_together" boolean DEFAULT true NOT NULL,
	"memo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_dependents_relation_ck" CHECK (relation in ('spouse', 'child', 'parent', 'grandparent', 'sibling', 'other'))
);
--> statement-breakpoint
ALTER TABLE "employee_dependents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"emp_no" text NOT NULL,
	"name" text NOT NULL,
	"user_id" uuid,
	"department_id" uuid,
	"position" text,
	"title" text,
	"status" text DEFAULT 'active' NOT NULL,
	"hire_date" date NOT NULL,
	"resign_date" date,
	"birth_date" date,
	"gender" text,
	"resident_no_enc" text,
	"resident_no_hash" text,
	"resident_no_masked" text,
	"phone" text,
	"email" text,
	"address" text,
	"bank_name" text,
	"bank_account_enc" text,
	"bank_account_last4" text,
	"account_holder" text,
	"employment_type" text DEFAULT 'regular' NOT NULL,
	"contract_start" date,
	"contract_end" date,
	"pay_type" text DEFAULT 'monthly' NOT NULL,
	"base_salary" bigint,
	"weekly_hours" numeric(4, 1),
	"memo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_status_ck" CHECK (status in ('active', 'on_leave', 'resigned')),
	CONSTRAINT "employees_employment_ck" CHECK (employment_type in ('regular', 'contract', 'daily')),
	CONSTRAINT "employees_pay_type_ck" CHECK (pay_type in ('monthly', 'hourly')),
	CONSTRAINT "employees_gender_ck" CHECK (gender is null or gender in ('M', 'F')),
	CONSTRAINT "employees_salary_ck" CHECK (base_salary is null or base_salary >= 0)
);
--> statement-breakpoint
ALTER TABLE "employees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hr_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"action_date" date NOT NULL,
	"kind" text NOT NULL,
	"from_department_id" uuid,
	"to_department_id" uuid,
	"from_position" text,
	"to_position" text,
	"from_title" text,
	"to_title" text,
	"from_status" text,
	"to_status" text,
	"applied" boolean DEFAULT false NOT NULL,
	"memo" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_actions_kind_ck" CHECK (kind in ('hire', 'transfer', 'promotion', 'leave', 'return', 'resign'))
);
--> statement-breakpoint
ALTER TABLE "hr_actions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "head_employee_id" uuid;--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "employee_dependents" ADD CONSTRAINT "employee_dependents_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_dependents" ADD CONSTRAINT "employee_dependents_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_actions" ADD CONSTRAINT "hr_actions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_actions" ADD CONSTRAINT "hr_actions_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_actions" ADD CONSTRAINT "hr_actions_from_department_id_departments_id_fk" FOREIGN KEY ("from_department_id") REFERENCES "public"."departments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_actions" ADD CONSTRAINT "hr_actions_to_department_id_departments_id_fk" FOREIGN KEY ("to_department_id") REFERENCES "public"."departments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_actions" ADD CONSTRAINT "hr_actions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employee_dependents_employee_idx" ON "employee_dependents" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_company_no_uq" ON "employees" USING btree ("company_id","emp_no");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_company_user_uq" ON "employees" USING btree ("company_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_company_resident_uq" ON "employees" USING btree ("company_id","resident_no_hash");--> statement-breakpoint
CREATE INDEX "employees_company_dept_idx" ON "employees" USING btree ("company_id","department_id");--> statement-breakpoint
CREATE INDEX "hr_actions_employee_idx" ON "hr_actions" USING btree ("employee_id","action_date");--> statement-breakpoint
CREATE INDEX "hr_actions_company_date_idx" ON "hr_actions" USING btree ("company_id","action_date");--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_parent_id_departments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."departments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_head_employee_id_employees_id_fk" FOREIGN KEY ("head_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "departments_parent_idx" ON "departments" USING btree ("parent_id");--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_parent_ck" CHECK (parent_id is null or parent_id <> id);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "employee_dependents" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "employees" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hr_actions" AS PERMISSIVE FOR ALL TO "wellbuddy_app" USING (company_id = current_company_id()) WITH CHECK (company_id = current_company_id());--> statement-breakpoint
CREATE TRIGGER departments_guard BEFORE INSERT OR UPDATE ON departments
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('departments:parent_id', 'employees:head_employee_id');--> statement-breakpoint
CREATE TRIGGER employees_guard BEFORE INSERT OR UPDATE ON employees
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('departments:department_id');--> statement-breakpoint
CREATE TRIGGER employee_dependents_guard BEFORE INSERT OR UPDATE ON employee_dependents
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('employees:employee_id');--> statement-breakpoint
CREATE TRIGGER hr_actions_guard BEFORE INSERT OR UPDATE ON hr_actions
  FOR EACH ROW EXECUTE FUNCTION guard_same_company('employees:employee_id', 'departments:from_department_id', 'departments:to_department_id');
