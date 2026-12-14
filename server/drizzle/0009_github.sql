CREATE TABLE "catalog"."branches" (
	"repository_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "branches_repository_id_name_pk" PRIMARY KEY("repository_id","name")
);
--> statement-breakpoint
CREATE TABLE "catalog"."webhook_deliveries" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"event" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog"."work_item_events" (
	"work_item_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "work_item_events_work_item_id_external_id_pk" PRIMARY KEY("work_item_id","external_id"),
	CONSTRAINT "work_item_events_kind_check" CHECK ("catalog"."work_item_events"."kind" IN ('reopened'))
);
--> statement-breakpoint
ALTER TABLE "catalog"."repositories" ADD COLUMN "issues_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "catalog"."work_items" ADD COLUMN "charge_code_ref" text;--> statement-breakpoint
ALTER TABLE "catalog"."branches" ADD CONSTRAINT "branches_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "catalog"."repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."work_item_events" ADD CONSTRAINT "work_item_events_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "catalog"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_received_idx" ON "catalog"."webhook_deliveries" USING btree ("received_at");