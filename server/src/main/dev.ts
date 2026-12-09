// `make dev`: API y worker en un mismo proceso con recarga (node --watch). Solo para desarrollo.
import { startApi } from "./start-api.ts";
import { startWorker } from "./start-worker.ts";

const stops = [await startApi(), await startWorker()];
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void Promise.all(stops.map((stop) => stop())));
}
