import { defineConfig } from "@playwright/test";

/**
 * e2e de la SPA (10 § Testing) contra el entorno local de `make dev` (Aspire): SPA en :5173, API en
 * :3000 y Keycloak con el realm de desarrollo. Siembra con `FORGE_E2E_DATABASE_URL` (ver e2e/README).
 */
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: process.env.FORGE_E2E_WEB ?? "http://localhost:5173",
    // Un clic que no encuentra su sitio falla pronto, no al acabar el tiempo del test.
    actionTimeout: 15_000,
    locale: "es-ES",
    timezoneId: "Europe/Madrid",
    trace: "retain-on-failure",
  },
});
