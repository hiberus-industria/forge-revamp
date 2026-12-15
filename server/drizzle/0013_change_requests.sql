CREATE SCHEMA IF NOT EXISTS "reporting";
--> statement-breakpoint
CREATE TABLE "catalog"."change_request_checks" (
	"change_request_id" uuid NOT NULL,
	"head_sha" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"conclusion" text NOT NULL,
	"attempt" integer NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "change_request_checks_change_request_id_kind_external_id_attempt_pk" PRIMARY KEY("change_request_id","kind","external_id","attempt"),
	CONSTRAINT "change_request_checks_kind_check" CHECK ("catalog"."change_request_checks"."kind" IN ('check_suite', 'workflow_run'))
);
--> statement-breakpoint
CREATE TABLE "catalog"."change_request_reviews" (
	"change_request_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"state" text NOT NULL,
	"by_bot" boolean NOT NULL,
	"commit_sha" text,
	"submitted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "change_request_reviews_change_request_id_external_id_pk" PRIMARY KEY("change_request_id","external_id"),
	CONSTRAINT "change_request_reviews_state_check" CHECK ("catalog"."change_request_reviews"."state" IN ('approved', 'changes_requested', 'commented', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "catalog"."change_request_work_items" (
	"change_request_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	CONSTRAINT "change_request_work_items_change_request_id_work_item_id_pk" PRIMARY KEY("change_request_id","work_item_id")
);
--> statement-breakpoint
CREATE TABLE "catalog"."change_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"repository_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"head_branch" text NOT NULL,
	"base_branch" text NOT NULL,
	"head_sha" text NOT NULL,
	"head_integration" boolean DEFAULT false NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"merged_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"additions" integer,
	"deletions" integer,
	"changed_files" integer,
	"commits" integer,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "change_requests_repository_number_key" UNIQUE("repository_id","number"),
	CONSTRAINT "change_requests_state_check" CHECK ("catalog"."change_requests"."state" IN ('open', 'draft', 'merged', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "reporting"."pr_comments" (
	"change_request_id" uuid PRIMARY KEY NOT NULL,
	"external_comment_id" text NOT NULL,
	"body_hash" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog"."repositories" ADD COLUMN "visibility" text;--> statement-breakpoint
ALTER TABLE "catalog"."repositories" ADD COLUMN "change_requests_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "catalog"."change_request_checks" ADD CONSTRAINT "change_request_checks_change_request_id_change_requests_id_fk" FOREIGN KEY ("change_request_id") REFERENCES "catalog"."change_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."change_request_reviews" ADD CONSTRAINT "change_request_reviews_change_request_id_change_requests_id_fk" FOREIGN KEY ("change_request_id") REFERENCES "catalog"."change_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."change_request_work_items" ADD CONSTRAINT "change_request_work_items_change_request_id_change_requests_id_fk" FOREIGN KEY ("change_request_id") REFERENCES "catalog"."change_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."change_request_work_items" ADD CONSTRAINT "change_request_work_items_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "catalog"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."change_requests" ADD CONSTRAINT "change_requests_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "catalog"."repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_request_work_items_work_item_idx" ON "catalog"."change_request_work_items" USING btree ("work_item_id");--> statement-breakpoint
CREATE INDEX "change_requests_head_idx" ON "catalog"."change_requests" USING btree ("repository_id","head_branch");--> statement-breakpoint
-- Coste de cada PR por herramienta y partida (05 § Coste por PR, D75, D122): los usos de sus
-- issues de cierre y los de su rama head desde que se creó la rama (o, si no se sabe, desde el
-- primer uso en ella) o desde el final de la PR anterior con esa misma head, hasta su merge o
-- cierre. Si la head es de integración, solo cuentan sus issues. Cada uso cuenta una vez. Vista
-- normal, no materializada: la leen el comentario y, en P3.4, la ficha.
CREATE VIEW "reporting"."v_change_request_costs" AS
WITH names AS (
	SELECT r."id" AS "repository_id", lower(n) AS "name"
	FROM "catalog"."repositories" r, unnest(array_append(r."aliases", r."canonical")) n
),
windows AS (
	SELECT
		c."id",
		c."repository_id",
		c."head_branch",
		greatest(
			coalesce(
				b."created_at",
				(SELECT min(e."occurred_at")
				 FROM "usage"."usage_events" e
				 JOIN names n ON n."repository_id" = c."repository_id" AND n."name" = lower(e."ctx_repo")
				 WHERE e."ctx_branch" = c."head_branch")
			),
			(SELECT max(coalesce(p."merged_at", p."closed_at"))
			 FROM "catalog"."change_requests" p
			 WHERE p."repository_id" = c."repository_id"
			   AND p."head_branch" = c."head_branch"
			   AND p."created_at" < c."created_at")
		) AS "starts_at",
		coalesce(c."merged_at", c."closed_at", 'infinity'::timestamptz) AS "ends_at"
	FROM "catalog"."change_requests" c
	LEFT JOIN "catalog"."branches" b ON b."repository_id" = c."repository_id" AND b."name" = c."head_branch"
	WHERE NOT c."head_integration"
),
events AS (
	SELECT w."id" AS "change_request_id", e."id" AS "usage_event_id"
	FROM windows w
	JOIN names n ON n."repository_id" = w."repository_id"
	JOIN "usage"."usage_events" e
	  ON lower(e."ctx_repo") = n."name"
	 AND e."ctx_branch" = w."head_branch"
	 AND e."occurred_at" >= w."starts_at"
	 AND e."occurred_at" < w."ends_at"
	UNION
	SELECT cw."change_request_id", a."usage_event_id"
	FROM "catalog"."change_request_work_items" cw
	JOIN "attribution"."attributions" a ON a."work_item_id" = cw."work_item_id"
)
SELECT
	ev."change_request_id",
	c."tool_kind",
	c."charge_code_id",
	sum(c."cost_eur") AS "cost_eur",
	count(*)::int AS "events"
FROM events ev
JOIN "reporting"."v_event_costs" c ON c."usage_event_id" = ev."usage_event_id"
GROUP BY ev."change_request_id", c."tool_kind", c."charge_code_id";
