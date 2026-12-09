import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    // Los tests de integración arrancan Postgres con Testcontainers (requiere Docker).
    hookTimeout: 180_000,
    testTimeout: 30_000,
  },
});
