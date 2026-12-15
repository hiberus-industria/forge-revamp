ALTER TABLE "identity"."device_status" ADD COLUMN "backfill" jsonb;--> statement-breakpoint
ALTER TABLE "identity"."persons" ADD COLUMN "onboarding_intro_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "identity"."persons" ADD COLUMN "onboarding_dismissed_at" timestamp with time zone;