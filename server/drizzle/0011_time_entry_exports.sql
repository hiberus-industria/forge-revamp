CREATE TABLE "timesheets"."time_entry_exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"day" date NOT NULL,
	"charge_code_id" uuid NOT NULL,
	"hours" numeric(6, 2) NOT NULL,
	"external_id" text,
	"comments" text,
	"status" text NOT NULL,
	"error_kind" text,
	"error" text,
	"attempted_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "time_entry_exports_person_day_charge_code_key" UNIQUE("person_id","day","charge_code_id"),
	CONSTRAINT "time_entry_exports_status_check" CHECK ("timesheets"."time_entry_exports"."status" IN ('pending', 'sent', 'failed', 'deleted')),
	CONSTRAINT "time_entry_exports_error_check" CHECK (("timesheets"."time_entry_exports"."status" = 'failed') = ("timesheets"."time_entry_exports"."error_kind" IS NOT NULL) AND ("timesheets"."time_entry_exports"."error_kind" IS NULL OR "timesheets"."time_entry_exports"."error_kind" IN ('transient', 'rejected'))),
	CONSTRAINT "time_entry_exports_hours_check" CHECK ("timesheets"."time_entry_exports"."hours" >= 0 AND "timesheets"."time_entry_exports"."hours" <= 24)
);
--> statement-breakpoint
CREATE INDEX "time_entry_exports_status_idx" ON "timesheets"."time_entry_exports" USING btree ("status") WHERE "timesheets"."time_entry_exports"."status" IN ('pending', 'failed');--> statement-breakpoint
-- charge_code_id → catalog (FK en la migración: un módulo no importa el esquema de otro).
ALTER TABLE "timesheets"."time_entry_exports" ADD CONSTRAINT "time_entry_exports_charge_code_id_fk" FOREIGN KEY ("charge_code_id") REFERENCES "catalog"."charge_codes"("id");
