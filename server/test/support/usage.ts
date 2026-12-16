// Historial de usos para los barridos de los tests (imputación, valoración).
import { sql } from "drizzle-orm";
import { createUsageHistory, type UsageHistory } from "../../src/modules/usage/index.ts";
import type { Database } from "../../src/shared/db/client.ts";

/**
 * Espera, con plazo, a que ninguna transacción de otra base retenga lo escrito en esta. Los
 * barridos solo leen filas con `change_xid < pg_snapshot_xmin(pg_current_snapshot())`, y ese xmin
 * es de todo el clúster: una transacción en curso en la base de otro fichero de tests lo retiene.
 * En producción el siguiente barrido recoge lo que falte; en un test, la aserción va justo después.
 * Las transacciones abiertas de esta misma base sí cuentan (D143 lo prueba).
 */
export const usageSettled = async (db: Database, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    // En el contenedor de tests la época es 0: xid8 y xid se comparan por su número.
    const { rows } = await db.execute<{ ok: boolean }>(
      sql`SELECT NOT EXISTS (
            SELECT 1 FROM pg_stat_activity a
            WHERE a.datname <> current_database() AND a.backend_xid IS NOT NULL
              AND a.backend_xid::text::bigint
                < (SELECT coalesce(max(change_xid)::text::bigint, 0) FROM usage.usage_events)
          ) AS ok`,
    );
    if (rows[0]?.ok) return;
    if (Date.now() > deadline) throw new Error("usos sin asentar: otra base retiene el xmin");
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** `createUsageHistory` cuyo `changedAfter` espera antes a que otras bases no retengan los usos. */
export const settledUsageHistory = (db: Database): UsageHistory => {
  const history = createUsageHistory(db);
  return {
    ...history,
    async changedAfter(after, limit) {
      await usageSettled(db);
      return history.changedAfter(after, limit);
    },
  };
};
