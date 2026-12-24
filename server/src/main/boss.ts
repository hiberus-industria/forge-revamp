import { PgBoss } from "pg-boss";

/**
 * pg-boss, que gestiona su propio esquema (`pgboss`) y abre sus conexiones, con el nombre del
 * servicio. OpenTelemetry (D130): spans `send`/`process {queue}` y métricas de mensajería; con
 * `propagateContext` el job continúa la traza de quien lo encoló.
 */
export const createBoss = (
  connectionString: string,
  service: "forge-api" | "forge-worker",
  options: { readonly supervise?: boolean; readonly schedule?: boolean } = {},
): PgBoss =>
  new PgBoss({
    connectionString,
    application_name: service,
    schema: "pgboss",
    openTelemetry: { enabled: true, propagateContext: true },
    ...options,
  });
