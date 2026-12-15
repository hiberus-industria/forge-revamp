-- P3.4a · Unidad de trabajo (07 § Vistas de lectura, 11 § 1 y § 10). Cuatro lecturas de reporting:
-- el límite efectivo de contexto por tramos (D184), las llamadas con su sesión raíz, turno, contexto
-- y coste, las sesiones y las issues. Las tres materializadas se rehacen en este orden con
-- `reporting.refresh` (REFRESH … CONCURRENTLY, cada una con su índice único).

-- Límite efectivo aprendido (D107, D184): tramos de vigencia del `contextLimit` visto por proveedor
-- y modelo. Un tramo empieza cuando el límite cambia; el primero vale también hacia atrás, así una
-- llamada sin límite toma el último visto antes que ella o, si no hay, el primero posterior.
CREATE VIEW "reporting"."v_context_limits" AS
WITH seen AS (
	SELECT
		e."provider_raw",
		v."model_id",
		e."context_limit",
		e."occurred_at",
		lag(e."context_limit") OVER (
			PARTITION BY e."provider_raw", v."model_id" ORDER BY e."occurred_at", e."id"
		) AS "previous"
	FROM "usage"."usage_events" e
	JOIN "valuation"."valuations" v ON v."usage_event_id" = e."id"
	WHERE e."context_limit" IS NOT NULL AND v."model_id" IS NOT NULL
),
changes AS (
	SELECT
		"provider_raw",
		"model_id",
		"context_limit",
		"occurred_at",
		row_number() OVER (PARTITION BY "provider_raw", "model_id" ORDER BY "occurred_at") AS "n"
	FROM seen
	WHERE "previous" IS DISTINCT FROM "context_limit"
)
SELECT
	"provider_raw",
	"model_id",
	"context_limit",
	CASE WHEN "n" = 1 THEN '-infinity'::timestamptz ELSE "occurred_at" END AS "valid_from",
	coalesce(
		lead("occurred_at") OVER (PARTITION BY "provider_raw", "model_id" ORDER BY "occurred_at"),
		'infinity'::timestamptz
	) AS "valid_to"
FROM changes;
--> statement-breakpoint
-- Una fila por llamada (11 § 1): su sesión raíz (las de subagentes suman en ella, D109), su turno
-- (desde una llamada `user` hasta la siguiente, en la sesión raíz), su tramo entre compactaciones,
-- el contexto sobre el límite efectivo y su coste. `main_thread`: llamadas del hilo principal, las
-- únicas que cuentan para el contexto alto y el pico (D185). Base de las otras dos vistas y de las
-- notas de la semana.
CREATE MATERIALIZED VIEW "reporting"."mv_call_stats" AS
WITH calls AS (
	SELECT
		e."id" AS "usage_event_id",
		e."person_id",
		e."tool_kind",
		e."occurred_at",
		e."initiator",
		e."effort",
		coalesce(root."id", s."id") AS "root_session_id",
		root."id" IS NOT NULL AS "in_subsession",
		(e."tok_input" + e."tok_cache_read" + e."tok_cache_write_5m" + e."tok_cache_write_1h")
			AS "context_tokens",
		e."tok_cache_read" AS "cache_read_tokens",
		v."model_id",
		coalesce(e."context_limit", cl."context_limit", m."context_window") AS "context_limit",
		round(v."cost_usd" * fx."usd_eur", 6) AS "cost_eur",
		round(v."api_cost_usd" * fx."usd_eur", 6) AS "api_cost_eur",
		a."work_item_id"
	FROM "usage"."usage_events" e
	JOIN "usage"."sessions" s ON s."id" = e."session_id"
	LEFT JOIN "usage"."sessions" root
		ON root."device_id" = s."device_id"
		AND root."tool_kind" = s."tool_kind"
		AND root."external_id" = s."parent_external_id"
	LEFT JOIN "valuation"."valuations" v ON v."usage_event_id" = e."id"
	LEFT JOIN "pricing"."fx_rates" fx ON fx."date" = v."fx_rate_date"
	LEFT JOIN "reporting"."v_context_limits" cl
		ON cl."provider_raw" = e."provider_raw"
		AND cl."model_id" = v."model_id"
		AND e."occurred_at" >= cl."valid_from"
		AND e."occurred_at" < cl."valid_to"
	LEFT JOIN "pricing"."models" m ON m."id" = v."model_id"
	LEFT JOIN "attribution"."attributions" a ON a."usage_event_id" = e."id"
),
ordered AS (
	SELECT
		c.*,
		row_number() OVER (PARTITION BY "root_session_id" ORDER BY "occurred_at", "usage_event_id")
			AS "seq"
	FROM calls c
),
marked AS (
	SELECT
		o.*,
		max(CASE WHEN "initiator" = 'user' THEN "seq" END) OVER w AS "turn_seq",
		count(*) FILTER (WHERE "initiator" = 'compaction') OVER w AS "segment"
	FROM ordered o
	WINDOW w AS (PARTITION BY "root_session_id" ORDER BY "seq" ROWS UNBOUNDED PRECEDING)
)
SELECT
	"usage_event_id",
	"person_id",
	"tool_kind",
	"occurred_at",
	"initiator",
	"effort",
	"root_session_id",
	"in_subsession",
	"context_tokens",
	"cache_read_tokens",
	"model_id",
	"context_limit",
	CASE WHEN "context_limit" > 0 THEN round("context_tokens"::numeric / "context_limit", 6) END
		AS "context_ratio",
	NOT "in_subsession"
		AND "initiator" IS DISTINCT FROM 'subagent'
		AND "initiator" IS DISTINCT FROM 'compaction' AS "main_thread",
	"in_subsession" OR "initiator" = 'subagent' AS "subagent",
	"seq",
	"segment",
	"turn_seq",
	CASE WHEN "turn_seq" IS NOT NULL THEN
		count(*) OVER (PARTITION BY "root_session_id", "turn_seq")
	END AS "turn_calls",
	CASE WHEN "turn_seq" IS NOT NULL THEN
		first_value("effort") OVER (PARTITION BY "root_session_id", "turn_seq" ORDER BY "seq")
	END AS "turn_effort",
	CASE WHEN "turn_seq" IS NOT NULL THEN
		min("occurred_at") OVER (PARTITION BY "root_session_id", "turn_seq")
	END AS "turn_started_at",
	"cost_eur",
	"api_cost_eur",
	"work_item_id"
FROM marked;
--> statement-breakpoint
CREATE UNIQUE INDEX "mv_call_stats_pk" ON "reporting"."mv_call_stats" ("usage_event_id");
--> statement-breakpoint
CREATE INDEX "mv_call_stats_person_idx" ON "reporting"."mv_call_stats" ("person_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX "mv_call_stats_work_item_idx" ON "reporting"."mv_call_stats" ("work_item_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX "mv_call_stats_session_idx" ON "reporting"."mv_call_stats" ("root_session_id");
--> statement-breakpoint
-- Una fila por sesión raíz (11 § 1 y § 10). Sesión con contexto alto: algún tramo entre
-- compactaciones con 3 o más llamadas del hilo principal al 70 % o más (11 § 9; cambiarlos exige
-- una migración). La tasa de caché es `cacheRead / contexto` sumado en la sesión.
CREATE MATERIALIZED VIEW "reporting"."mv_session_stats" AS
WITH segments AS (
	SELECT
		"root_session_id",
		count(*) FILTER (WHERE "main_thread" AND "context_ratio" >= 0.70) AS "high_calls"
	FROM "reporting"."mv_call_stats"
	GROUP BY "root_session_id", "segment"
),
high AS (
	SELECT "root_session_id", bool_or("high_calls" >= 3) AS "high_context"
	FROM segments
	GROUP BY "root_session_id"
)
SELECT
	c."root_session_id",
	(array_agg(c."person_id"))[1] AS "person_id",
	(array_agg(c."tool_kind"))[1] AS "tool_kind",
	min(c."occurred_at") AS "started_at",
	max(c."occurred_at") AS "ended_at",
	count(*)::int AS "calls",
	(count(*) FILTER (WHERE c."initiator" = 'user'))::int AS "user_turns",
	max(c."context_limit") FILTER (WHERE c."main_thread") AS "context_limit",
	round(100 * max(c."context_ratio") FILTER (WHERE c."main_thread"), 2) AS "peak_context_pct",
	h."high_context",
	(count(*) FILTER (WHERE c."initiator" = 'compaction'))::int AS "compactions",
	round(sum(c."cache_read_tokens")::numeric / nullif(sum(c."context_tokens"), 0), 6) AS "cache_rate",
	coalesce(sum(c."cost_eur"), 0) AS "cost_eur",
	coalesce(sum(c."cost_eur") FILTER (WHERE c."subagent"), 0) AS "subagent_cost_eur",
	CASE WHEN h."high_context" THEN coalesce(sum(c."cost_eur"), 0) ELSE 0 END AS "high_context_cost"
FROM "reporting"."mv_call_stats" c
JOIN high h ON h."root_session_id" = c."root_session_id"
GROUP BY c."root_session_id", h."high_context";
--> statement-breakpoint
CREATE UNIQUE INDEX "mv_session_stats_pk" ON "reporting"."mv_session_stats" ("root_session_id");
--> statement-breakpoint
-- Una fila por issue con usos (07 § Vistas de lectura, D88, D90, D99, D181, D182): coste, forma de
-- trabajar, sus PRs (etapas, tamaño, rondas, CI en rojo antes del merge) y horas. Si es entregada
-- (D99, D179) lo decide quien lee, con la fecha de lanzamiento de la configuración. Las rondas y el
-- CI en rojo siguen `reviewRounds` y `ciSignals` de catalog.
CREATE MATERIALIZED VIEW "reporting"."mv_work_units" AS
WITH uses AS (
	SELECT
		"work_item_id",
		coalesce(sum("cost_eur"), 0) AS "cost_eur",
		coalesce(sum("api_cost_eur"), 0) AS "api_cost_eur",
		count(*)::int AS "calls",
		min("occurred_at") AS "first_use_at",
		max("occurred_at") AS "last_use_at",
		count(DISTINCT "root_session_id")::int AS "sessions",
		count(DISTINCT "person_id")::int AS "persons",
		(count(*) FILTER (WHERE "initiator" = 'compaction'))::int AS "compactions",
		(count(*) FILTER (WHERE "initiator" = 'user'))::int AS "user_turns",
		bool_or("initiator" IS NOT NULL) AS "has_initiator",
		round(sum("cache_read_tokens")::numeric / nullif(sum("context_tokens"), 0), 6) AS "cache_rate",
		coalesce(sum("cost_eur") FILTER (WHERE "subagent"), 0) AS "subagent_cost_eur"
	FROM "reporting"."mv_call_stats"
	WHERE "work_item_id" IS NOT NULL
	GROUP BY "work_item_id"
),
item_sessions AS (
	SELECT DISTINCT "work_item_id", "root_session_id"
	FROM "reporting"."mv_call_stats"
	WHERE "work_item_id" IS NOT NULL
),
session_facts AS (
	SELECT
		i."work_item_id",
		max(s."peak_context_pct") AS "peak_context_pct",
		(count(*) FILTER (WHERE s."high_context"))::int AS "high_context_sessions"
	FROM item_sessions i
	JOIN "reporting"."mv_session_stats" s ON s."root_session_id" = i."root_session_id"
	GROUP BY i."work_item_id"
),
efforts AS (
	SELECT DISTINCT ON ("work_item_id") "work_item_id", "effort"
	FROM (
		SELECT "work_item_id", "effort", sum("cost_eur") AS "cost"
		FROM "reporting"."mv_call_stats"
		WHERE "work_item_id" IS NOT NULL AND "effort" IS NOT NULL
		GROUP BY "work_item_id", "effort"
	) x
	ORDER BY "work_item_id", "cost" DESC NULLS LAST, "effort"
),
prs AS (
	SELECT
		cw."work_item_id",
		count(*)::int AS "change_requests",
		(count(*) FILTER (WHERE cr."merged_at" IS NOT NULL))::int AS "merged_change_requests",
		(count(*) FILTER (WHERE cr."state" = 'closed'))::int AS "closed_unmerged",
		min(coalesce(b."created_at", cr."created_at")) AS "branch_created_at",
		min(cr."ready_at") AS "ready_at",
		max(cr."merged_at") AS "merged_at",
		sum(cr."additions")::int AS "additions",
		sum(cr."deletions")::int AS "deletions",
		sum(cr."changed_files")::int AS "changed_files",
		sum(cr."commits")::int AS "commits"
	FROM "catalog"."change_request_work_items" cw
	JOIN "catalog"."change_requests" cr ON cr."id" = cw."change_request_id"
	LEFT JOIN "catalog"."branches" b
		ON b."repository_id" = cr."repository_id" AND b."name" = cr."head_branch"
	GROUP BY cw."work_item_id"
),
reviews AS (
	SELECT
		cw."work_item_id",
		min(r."submitted_at") AS "first_review_at",
		count(DISTINCT (r."change_request_id", coalesce(r."commit_sha", 'review:' || r."external_id")))::int
			AS "review_rounds"
	FROM "catalog"."change_request_work_items" cw
	JOIN "catalog"."change_request_reviews" r ON r."change_request_id" = cw."change_request_id"
	WHERE NOT r."by_bot"
	GROUP BY cw."work_item_id"
),
checks AS (
	SELECT
		cw."work_item_id",
		bool_or(
			k."conclusion" IN ('failure', 'timed_out')
			AND k."completed_at" <= coalesce(cr."merged_at", 'infinity'::timestamptz)
		) AS "ci_red"
	FROM "catalog"."change_request_work_items" cw
	JOIN "catalog"."change_requests" cr ON cr."id" = cw."change_request_id"
	JOIN "catalog"."change_request_checks" k ON k."change_request_id" = cw."change_request_id"
	GROUP BY cw."work_item_id"
),
reopenings AS (
	SELECT "work_item_id", count(*)::int AS "reopenings"
	FROM "catalog"."work_item_events"
	WHERE "kind" = 'reopened'
	GROUP BY "work_item_id"
),
-- Horas Forge (D181): los minutos de cada línea de «Horas» repartidos entre sus issues según sus
-- usos ese día (los usos de la línea sin issue también cuentan en el reparto).
line_uses AS (
	SELECT
		e."person_id",
		(e."occurred_at" AT TIME ZONE 'Europe/Madrid')::date AS "day",
		a."charge_code_id",
		a."work_item_id",
		count(*) AS "uses"
	FROM "attribution"."attributions" a
	JOIN "usage"."usage_events" e ON e."id" = a."usage_event_id"
	WHERE a."status" = 'resolved'
	GROUP BY 1, 2, 3, 4
),
line_shares AS (
	SELECT
		u.*,
		sum(u."uses") OVER (PARTITION BY u."person_id", u."day", u."charge_code_id") AS "line_uses"
	FROM line_uses u
),
forge_hours AS (
	SELECT
		s."work_item_id",
		round(
			sum(coalesce(l."minutes_final", l."minutes_suggested")::numeric * s."uses" / s."line_uses"),
			2
		) AS "forge_minutes"
	FROM line_shares s
	JOIN "timesheets"."timesheet_lines" l
		ON l."person_id" = s."person_id"
		AND l."day" = s."day"
		AND l."charge_code_id" = s."charge_code_id"
	WHERE s."work_item_id" IS NOT NULL
	GROUP BY s."work_item_id"
),
-- Horas en Redmine y estimación (D181): solo de las tareas con una única issue.
single_issue AS (
	SELECT "charge_code_id", (array_agg("id"))[1] AS "work_item_id"
	FROM "catalog"."work_items"
	WHERE "charge_code_id" IS NOT NULL AND "deleted_at" IS NULL
	GROUP BY "charge_code_id"
	HAVING count(*) = 1
),
redmine_hours AS (
	SELECT "charge_code_id", sum("hours") AS "hours"
	FROM "catalog"."project_time_entries"
	WHERE "deleted_at" IS NULL AND "charge_code_id" IS NOT NULL
	GROUP BY "charge_code_id"
)
SELECT
	w."id" AS "work_item_id",
	w."repository_id",
	r."canonical" AS "repository",
	w."number",
	w."title",
	w."type",
	w."state",
	w."state_reason",
	w."closed_at",
	w."charge_code_id",
	cc."project_id",
	p."client_id",
	u."cost_eur",
	u."api_cost_eur",
	u."calls",
	u."first_use_at",
	u."last_use_at",
	u."sessions",
	u."persons",
	u."compactions",
	u."user_turns",
	u."has_initiator",
	u."cache_rate",
	u."subagent_cost_eur",
	sf."peak_context_pct",
	coalesce(sf."high_context_sessions", 0) AS "high_context_sessions",
	ef."effort" AS "effort_dominant",
	coalesce(pr."change_requests", 0) AS "change_requests",
	coalesce(pr."merged_change_requests", 0) AS "merged_change_requests",
	coalesce(pr."closed_unmerged", 0) AS "closed_unmerged",
	pr."branch_created_at",
	pr."ready_at",
	rv."first_review_at",
	pr."merged_at",
	pr."additions",
	pr."deletions",
	pr."changed_files",
	pr."commits",
	coalesce(rv."review_rounds", 0) AS "review_rounds",
	coalesce(ck."ci_red", false) AS "ci_red",
	coalesce(ro."reopenings", 0) AS "reopenings",
	fh."forge_minutes",
	CASE WHEN si."work_item_id" IS NOT NULL THEN coalesce(rh."hours", 0) END AS "redmine_hours",
	CASE WHEN si."work_item_id" IS NOT NULL THEN cc."estimated_hours" END AS "estimated_hours"
FROM uses u
JOIN "catalog"."work_items" w ON w."id" = u."work_item_id"
JOIN "catalog"."repositories" r ON r."id" = w."repository_id"
LEFT JOIN "catalog"."charge_codes" cc ON cc."id" = w."charge_code_id"
LEFT JOIN "catalog"."projects" p ON p."id" = cc."project_id"
LEFT JOIN session_facts sf ON sf."work_item_id" = w."id"
LEFT JOIN efforts ef ON ef."work_item_id" = w."id"
LEFT JOIN prs pr ON pr."work_item_id" = w."id"
LEFT JOIN reviews rv ON rv."work_item_id" = w."id"
LEFT JOIN checks ck ON ck."work_item_id" = w."id"
LEFT JOIN reopenings ro ON ro."work_item_id" = w."id"
LEFT JOIN forge_hours fh ON fh."work_item_id" = w."id"
LEFT JOIN single_issue si ON si."work_item_id" = w."id" AND si."charge_code_id" = w."charge_code_id"
LEFT JOIN redmine_hours rh ON rh."charge_code_id" = w."charge_code_id"
WHERE w."deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "mv_work_units_pk" ON "reporting"."mv_work_units" ("work_item_id");
--> statement-breakpoint
CREATE INDEX "mv_work_units_type_idx" ON "reporting"."mv_work_units" ("type", "closed_at");
