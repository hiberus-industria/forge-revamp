// El corte de F4 (D214), a mano y con la imagen del servidor. Los pasos, en deploy/README.md § El
// corte de F4. `check` enseña lo que se borra y se pierde; `apply` borra. No arranca telemetría.
import { text } from "node:stream/consumers";
import { systemClock } from "../shared/kernel/index.ts";
import { runCutover } from "./cutover/run.ts";

// En el contenedor es el proceso 1, y Node, sin esto, no hace caso de la señal: el terminal quedaría
// libre y el borrado seguiría. Al cerrarse la conexión antes del COMMIT, Postgres lo deshace.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    process.stderr.write("Orden cancelada. Para saber si llegó a borrar, repite check.\n");
    process.exit(130);
  });
}

process.exitCode = await runCutover(process.argv.slice(2), {
  env: process.env,
  clock: systemClock,
  readInput: () => text(process.stdin),
  out: (chunk) => process.stdout.write(chunk),
  say: (message) => process.stderr.write(`${message}\n`),
});
