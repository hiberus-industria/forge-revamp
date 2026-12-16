// Un único Postgres por ejecución de los tests de integración (10 § Testing): se arranca aquí,
// se migra una vez en la base plantilla y cada fichero copia la suya (`startTestDb`).
// Con `FORGE_TEST_POSTGRES_URL` (la base `postgres` de un servidor ya en marcha) no arranca
// contenedor: lo usa `tools/test-isolation/run.sh` para que sus ejecuciones compartan uno.
import { randomUUID } from "node:crypto";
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

const withDatabase = (url: string, database: string) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

export default async function setup(project: TestProject) {
  const { seed, shuffle } = project.config.sequence;
  if (shuffle) console.log(`Tests de integración en orden aleatorio: --sequence.seed ${seed}`);
  const shared = process.env.FORGE_TEST_POSTGRES_URL;
  const container = shared ? null : await startContainer();
  const adminUrl = shared ?? withDatabase(container?.getConnectionUri() ?? "", "postgres");
  // Una plantilla por ejecución: varias pueden compartir servidor.
  const templateDb = `forge_template_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${templateDb}`);
  await admin.end();
  const template = new pg.Pool({ connectionString: withDatabase(adminUrl, templateDb), max: 1 });
  await runMigrations(template);
  // Sin conexiones abiertas: `CREATE DATABASE … TEMPLATE` exige que nadie use la plantilla.
  await template.end();

  project.provide("postgresAdminUrl", adminUrl);
  project.provide("postgresTemplate", templateDb);
  return async () => {
    if (container) {
      await container.stop();
      return;
    }
    const c = new pg.Client({ connectionString: adminUrl });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${templateDb}`);
    await c.end();
  };
}

// La versión mínima que exige Forge. Sin durabilidad (datos desechables) y con conexiones de
// sobra para todos los ficheros a la vez.
const startContainer = () =>
  new PostgreSqlContainer("postgres:15-alpine")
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
