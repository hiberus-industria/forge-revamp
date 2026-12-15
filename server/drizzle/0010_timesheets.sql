CREATE SCHEMA "timesheets";
--> statement-breakpoint
CREATE TABLE "timesheets"."daily_timesheets" (
	"person_id" uuid NOT NULL,
	"day" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"uses" integer DEFAULT 0 NOT NULL,
	"unresolved" integer DEFAULT 0 NOT NULL,
	"refreshed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "daily_timesheets_person_id_day_pk" PRIMARY KEY("person_id","day"),
	CONSTRAINT "daily_timesheets_status_check" CHECK ("timesheets"."daily_timesheets"."status" IN ('open', 'confirmed')),
	CONSTRAINT "daily_timesheets_confirmed_check" CHECK (("timesheets"."daily_timesheets"."status" = 'confirmed') = ("timesheets"."daily_timesheets"."confirmed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "timesheets"."timesheet_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"day" date NOT NULL,
	"charge_code_id" uuid NOT NULL,
	"minutes_suggested" integer NOT NULL,
	"minutes_final" integer,
	"uses" integer NOT NULL,
	"source_windows" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "timesheet_lines_person_day_charge_code_key" UNIQUE("person_id","day","charge_code_id"),
	CONSTRAINT "timesheet_lines_minutes_check" CHECK ("timesheets"."timesheet_lines"."minutes_suggested" >= 0 AND ("timesheets"."timesheet_lines"."minutes_final" IS NULL OR ("timesheets"."timesheet_lines"."minutes_final" BETWEEN 0 AND 1440 AND "timesheets"."timesheet_lines"."minutes_final" % 15 = 0)))
);
--> statement-breakpoint
-- charge_code_id → catalog (FK en la migración: un módulo no importa el esquema de otro).
ALTER TABLE "timesheets"."timesheet_lines" ADD CONSTRAINT "timesheet_lines_charge_code_id_fk" FOREIGN KEY ("charge_code_id") REFERENCES "catalog"."charge_codes"("id");--> statement-breakpoint
CREATE INDEX "timesheet_lines_charge_code_idx" ON "timesheets"."timesheet_lines" USING btree ("charge_code_id");--> statement-breakpoint
-- Los días que P2.3b ya confirmó (sin pantalla, normalmente ninguno) nacen confirmados en «Horas».
INSERT INTO "timesheets"."daily_timesheets" ("person_id", "day", "status", "confirmed_at", "refreshed_at")
SELECT "person_id", "day", 'confirmed', "confirmed_at", now() FROM "attribution"."confirmed_days";
