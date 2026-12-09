// Entrypoint del contenedor forge-worker.
import { startWorker } from "./start-worker.ts";

const stop = await startWorker();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void stop());
