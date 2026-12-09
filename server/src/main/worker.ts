// Entrypoint del contenedor forge-worker (se arranca con `--import ./src/main/instrumentation.ts`).
import { runService } from "./run-service.ts";
import { startWorker } from "./start-worker.ts";

await runService("forge-worker", startWorker);
