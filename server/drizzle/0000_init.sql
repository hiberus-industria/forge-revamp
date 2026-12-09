CREATE SCHEMA "identity";
--> statement-breakpoint
CREATE SCHEMA "shared";
--> statement-breakpoint
CREATE TABLE "shared"."audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"actor_person_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared"."sweep_runs" (
	"job" text PRIMARY KEY NOT NULL,
	"last_started_at" timestamp with time zone NOT NULL,
	"last_finished_at" timestamp with time zone,
	"last_succeeded_at" timestamp with time zone,
	"processed" integer DEFAULT 0 NOT NULL,
	"error" text,
	"config_hash" text
);
--> statement-breakpoint
CREATE TABLE "identity"."credentials" (
	"person_id" uuid NOT NULL,
	"system" text NOT NULL,
	"secret_ciphertext" "bytea" NOT NULL,
	"key_version" text NOT NULL,
	"external_login" text NOT NULL,
	"last4" text NOT NULL,
	"invalid_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credentials_person_id_system_pk" PRIMARY KEY("person_id","system"),
	CONSTRAINT "credentials_system_check" CHECK ("identity"."credentials"."system" IN ('redmine'))
);
--> statement-breakpoint
CREATE TABLE "identity"."device_status" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"cli_version" text NOT NULL,
	"collectors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"discarded_channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"doctor" jsonb
);
--> statement-breakpoint
CREATE TABLE "identity"."devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"label" text NOT NULL,
	"os" text NOT NULL,
	"arch" text NOT NULL,
	"machine_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "devices_person_machine_key" UNIQUE("person_id","machine_hash"),
	CONSTRAINT "devices_os_check" CHECK ("identity"."devices"."os" IN ('darwin', 'linux', 'windows', 'wsl'))
);
--> statement-breakpoint
CREATE TABLE "identity"."persons" (
	"id" uuid PRIMARY KEY NOT NULL,
	"keycloak_sub" text NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"redmine_user_id" integer,
	"created_at" timestamp with time zone NOT NULL,
	"deactivated_at" timestamp with time zone,
	CONSTRAINT "persons_keycloak_sub_unique" UNIQUE("keycloak_sub"),
	CONSTRAINT "persons_redmine_user_id_unique" UNIQUE("redmine_user_id")
);
--> statement-breakpoint
CREATE TABLE "identity"."resync_request_devices" (
	"request_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"delivered_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	CONSTRAINT "resync_request_devices_request_id_device_id_pk" PRIMARY KEY("request_id","device_id")
);
--> statement-breakpoint
CREATE TABLE "identity"."resync_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tool_kind" text NOT NULL,
	"tool_version" text,
	"since" date NOT NULL,
	"min_cli_version" text NOT NULL,
	"reason" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "identity"."credentials" ADD CONSTRAINT "credentials_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "identity"."persons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."device_status" ADD CONSTRAINT "device_status_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "identity"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."devices" ADD CONSTRAINT "devices_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "identity"."persons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."resync_request_devices" ADD CONSTRAINT "resync_request_devices_request_id_resync_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "identity"."resync_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."resync_request_devices" ADD CONSTRAINT "resync_request_devices_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "identity"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."resync_requests" ADD CONSTRAINT "resync_requests_requested_by_persons_id_fk" FOREIGN KEY ("requested_by") REFERENCES "identity"."persons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "shared"."audit_log" USING btree ("entity_type","entity_id","at");--> statement-breakpoint
CREATE INDEX "audit_log_at_idx" ON "shared"."audit_log" USING btree ("at");