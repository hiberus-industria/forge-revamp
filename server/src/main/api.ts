// Entrypoint del contenedor forge-api.
import { startApi } from "./start-api.ts";

const stop = await startApi();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void stop());
