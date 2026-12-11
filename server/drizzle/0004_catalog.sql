CREATE SCHEMA "catalog";
--> statement-breakpoint
CREATE TABLE "catalog"."charge_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"assignee_external_user" text,
	"estimated_hours" numeric(8, 2),
	"synced_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "charge_codes_status_check" CHECK ("catalog"."charge_codes"."status" IN ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "catalog"."clients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"internal" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "catalog"."external_projects" (
	"system" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"identifier" text NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"dismissed_at" timestamp with time zone,
	CONSTRAINT "external_projects_system_external_id_pk" PRIMARY KEY("system","external_id")
);
--> statement-breakpoint
CREATE TABLE "catalog"."external_refs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"system" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"meta" jsonb,
	CONSTRAINT "external_refs_system_kind_external_id_key" UNIQUE("system","kind","external_id")
);
--> statement-breakpoint
CREATE TABLE "catalog"."project_members" (
	"project_id" uuid NOT NULL,
	"external_user" text NOT NULL,
	"person_id" uuid,
	"synced_at" timestamp with time zone NOT NULL,
	CONSTRAINT "project_members_project_id_external_user_pk" PRIMARY KEY("project_id","external_user")
);
--> statement-breakpoint
CREATE TABLE "catalog"."project_time_entries" (
	"external_id" text PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"charge_code_id" uuid,
	"person_id" uuid,
	"external_user" text NOT NULL,
	"day" date NOT NULL,
	"hours" numeric(6, 2) NOT NULL,
	"synced_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "catalog"."projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"client_id" uuid NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "catalog"."repositories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"github_id" bigint,
	"canonical" text NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"default_branch" text,
	CONSTRAINT "repositories_github_id_unique" UNIQUE("github_id"),
	CONSTRAINT "repositories_canonical_unique" UNIQUE("canonical")
);
--> statement-breakpoint
CREATE TABLE "catalog"."work_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"repository_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"charge_code_id" uuid,
	"charge_code_error" text,
	"type" text,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"closed_at" timestamp with time zone,
	"state_reason" text,
	"deleted_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "work_items_repository_number_key" UNIQUE("repository_id","number"),
	CONSTRAINT "work_items_charge_code_error_check" CHECK ("catalog"."work_items"."charge_code_error" IN ('not_found', 'closed', 'unknown_project', 'conflict'))
);
--> statement-breakpoint
ALTER TABLE "catalog"."charge_codes" ADD CONSTRAINT "charge_codes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "catalog"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "catalog"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."project_time_entries" ADD CONSTRAINT "project_time_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "catalog"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."project_time_entries" ADD CONSTRAINT "project_time_entries_charge_code_id_charge_codes_id_fk" FOREIGN KEY ("charge_code_id") REFERENCES "catalog"."charge_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."projects" ADD CONSTRAINT "projects_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "catalog"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."work_items" ADD CONSTRAINT "work_items_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "catalog"."repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."work_items" ADD CONSTRAINT "work_items_charge_code_id_charge_codes_id_fk" FOREIGN KEY ("charge_code_id") REFERENCES "catalog"."charge_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "charge_codes_project_idx" ON "catalog"."charge_codes" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "clients_name_key" ON "catalog"."clients" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "external_refs_entity_idx" ON "catalog"."external_refs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "project_time_entries_project_day_idx" ON "catalog"."project_time_entries" USING btree ("project_id","day");--> statement-breakpoint
CREATE INDEX "projects_client_idx" ON "catalog"."projects" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "work_items_charge_code_idx" ON "catalog"."work_items" USING btree ("charge_code_id");--> statement-breakpoint
-- Cliente interno (D78): sus proyectos llegan de Redmine y no se archiva (D86).
INSERT INTO "catalog"."clients" ("id", "name", "internal") VALUES
  ('01938000-0000-7000-8000-000000000100', 'Hiberus Industria 5.0', true);
