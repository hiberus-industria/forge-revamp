// Un único Postgres por ejecución de los tests de integración (10 § Testing): se arranca aquí,
// se migra una vez en la base plantilla y cada fichero copia la suya (`startTestDb`).
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../../src/shared/db/client.ts";

declare module "vitest" {
  interface ProvidedContext {
    /** URL de la base de mantenimiento (`postgres`) del contenedor compartido. */
    postgresAdminUrl: string;
    /** Base plantilla ya migrada. */
    postgresTemplate: string;
  }
}

const TEMPLATE_DB = "forge_template";

const withDatabase = (url: string, database: string) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

export default async function setup(project: TestProject) {
  const { seed, shuffle } = project.config.sequence;
  if (shuffle) console.log(`Tests de integración en orden aleatorio: --sequence.seed ${seed}`);
  // La versión mínima que exige Forge. Sin durabilidad (datos desechables) y con conexiones de
  // sobra para todos los ficheros a la vez.
  const container = await new PostgreSqlContainer("postgres:15-alpine")
    .withCommand([
      "postgres",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
      "-c",
      "max_connections=500",
    ])
    .withTmpFs({ "/var/lib/postgresql/data": "rw" })
    .start();
  const adminUrl = withDatabase(container.getConnectionUri(), "postgres");

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${TEMPLATE_DB}`);
  await admin.end();
  const template = new pg.Pool({ connectionString: withDatabase(adminUrl, TEMPLATE_DB), max: 1 });
  await runMigrations(template);
  // Sin conexiones abiertas: `CREATE DATABASE … TEMPLATE` exige que nadie use la plantilla.
  await template.end();

  project.provide("postgresAdminUrl", adminUrl);
  project.provide("postgresTemplate", TEMPLATE_DB);
  return async () => {
    await container.stop();
  };
}
