-- Tarifa API de los modelos que creó un manager al decidir un alias (D139): se guardaron sin mirar el
-- proveedor de respaldo de la suscripción. Se les pone el de la que más usa el modelo, con la misma
-- regla que `apiPriceProviderFor`: si ese proveedor le da precio y el modelo es de pesos abiertos o su
-- fabricante no se lo da. Uno que ya tiene un proveedor de respaldo se queda como está.
-- Los meses abiertos se revaloran en la siguiente pasada de `valuation.value`, porque el proveedor
-- entra en la huella de pricing; los cerrados no cambian.
WITH "uses" AS (
	SELECT a."model_id", coalesce(exact."subscription_id", any_provider."subscription_id") AS "subscription_id", count(*) AS "n"
	FROM "pricing"."model_aliases" a
	JOIN "usage"."usage_events" e ON e."model_raw" = a."raw"
		AND (e."tool_kind" = a."tool_kind" OR (a."tool_kind" IS NULL AND NOT EXISTS (
			SELECT 1 FROM "pricing"."model_aliases" own
			WHERE own."raw" = a."raw" AND own."tool_kind" = e."tool_kind")))
	LEFT JOIN "usage"."channel_mappings" exact
		ON exact."tool_kind" = e."tool_kind" AND exact."provider_raw" = e."provider_raw"
	LEFT JOIN "usage"."channel_mappings" any_provider
		ON any_provider."tool_kind" = e."tool_kind" AND any_provider."provider_raw" = '*'
	WHERE a."model_id" IN (SELECT "model_id" FROM "pricing"."model_aliases" WHERE "status" = 'confirmed')
	GROUP BY 1, 2
),
"main" AS (
	SELECT DISTINCT ON ("model_id") "model_id", "subscription_id"
	FROM "uses"
	WHERE "subscription_id" IS NOT NULL
	ORDER BY "model_id", "n" DESC, "subscription_id"
)
UPDATE "pricing"."models" m
SET "api_price_provider" = s."fallback_price_provider"
FROM "main"
JOIN "pricing"."subscriptions" s ON s."id" = "main"."subscription_id"
WHERE m."id" = "main"."model_id"
	AND m."api_price_provider" NOT IN (
		SELECT "fallback_price_provider" FROM "pricing"."subscriptions" WHERE "fallback_price_provider" IS NOT NULL)
	AND EXISTS (
		SELECT 1 FROM "pricing"."catalog_models" c
		WHERE c."model_id" = m."id" AND c."provider" = s."fallback_price_provider" AND c."priced")
	AND (
		EXISTS (
			SELECT 1 FROM "pricing"."catalog_models" c WHERE c."model_id" = m."id" AND c."open_weights")
		OR NOT EXISTS (
			SELECT 1 FROM "pricing"."catalog_models" c
			WHERE c."model_id" = m."id" AND c."provider" = m."vendor" AND c."priced")
	);
