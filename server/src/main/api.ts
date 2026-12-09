// Entrypoint del contenedor forge-api (se arranca con `--import ./src/main/instrumentation.ts`).
import { runService } from "./run-service.ts";
import { startApi } from "./start-api.ts";

await runService("forge-api", startApi);
