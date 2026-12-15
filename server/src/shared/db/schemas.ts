import { pgSchema } from "drizzle-orm/pg-core";

/** Un esquema de Postgres por módulo: cada módulo solo escribe en el suyo (07-data-model, D116). */
export const sharedSchema = pgSchema("shared");
export const identitySchema = pgSchema("identity");
export const usageSchema = pgSchema("usage");
export const pricingSchema = pgSchema("pricing");
export const periodsSchema = pgSchema("periods");
export const valuationSchema = pgSchema("valuation");
export const catalogSchema = pgSchema("catalog");
export const attributionSchema = pgSchema("attribution");
export const timesheetsSchema = pgSchema("timesheets");
/** Vistas de lectura (raw SQL en las migraciones) y la tabla del comentario de la PR (D116). */
export const reportingSchema = pgSchema("reporting");
