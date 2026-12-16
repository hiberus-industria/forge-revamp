import { defineConfig } from "vitest/config";

const INTEGRATION = ["test/integration/**/*.test.ts"];

export default defineConfig({
  test: {
    // Ficheros a la vez: la mitad de los núcleos (o FORGE_TEST_MAX_WORKERS), no todos.
    maxWorkers: process.env.FORGE_TEST_MAX_WORKERS ?? "50%",
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["test/**/*.test.ts", "src/**/*.test.ts"],
          exclude: INTEGRATION,
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: INTEGRATION,
          // Un único Postgres por ejecución (Testcontainers, requiere Docker).
          globalSetup: ["test/support/global-setup.ts"],
          // Orden aleatorio de ficheros y tests: un test que depende de otro falla pronto. La
          // semilla sale en el log; se repite con `--sequence.seed <semilla>`.
          sequence: { shuffle: true },
          hookTimeout: 180_000,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
