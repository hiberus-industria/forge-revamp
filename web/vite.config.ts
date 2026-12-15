import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * En local (Aspire, D129) Vite sirve la SPA y reenvía la API a forge-api: mismo origen, sin CORS,
 * igual que en producción, donde forge-api sirve `dist/` (10 § Seguridad).
 */
const api = process.env.FORGE_API_URL ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: Number(process.env.PORT ?? 5173),
    strictPort: true,
    proxy: { "/v1": api, "/healthz": api },
  },
  build: {
    // Nada en línea (fuentes ni imágenes como data:): la CSP solo admite ficheros del mismo origen.
    assetsInlineLimit: 0,
    sourcemap: true,
  },
  test: {
    environment: "node",
    // Los `e2e/*.spec.ts` son de Playwright (`pnpm e2e`), no de Vitest.
    include: ["src/**/*.test.ts"],
  },
});
