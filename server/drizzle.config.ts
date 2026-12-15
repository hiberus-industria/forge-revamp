import { defineConfig } from "drizzle-kit";

// Cada módulo declara sus tablas en su esquema de Postgres; Drizzle Kit genera una migración SQL
// por cambio (solo hacia delante y compatible con la versión anterior, D125).
export default defineConfig({
  dialect: "postgresql",
  schema: [
    "./src/shared/db/schemas.ts",
    "./src/shared/*/schema.ts",
    "./src/modules/*/adapters/out/schema.ts",
  ],
  out: "./drizzle",
  schemaFilter: [
    "shared",
    "identity",
    "usage",
    "pricing",
    "periods",
    "valuation",
    "catalog",
    "attribution",
    "timesheets",
    "reporting",
  ],
});
