// Las dos órdenes del corte de F4, sin tocar el proceso: así las prueba `cutover.test.ts`.
import { parseArgs } from "node:util";
import pg from "pg";
import { loadCutoverEnv } from "../../shared/config/env.ts";
import { createDatabase, createPool } from "../../shared/db/client.ts";
import { type Clock, type Day, fromPromise, fromThrowable } from "../../shared/kernel/index.ts";
import { describeStartupError } from "../run-service.ts";
import { describeCheck, describeRefusal, describeReset, parseAccepted } from "./report.ts";
import { checkCutover, resetForCutover } from "./reset.ts";

export interface CutoverIo {
  readonly env: NodeJS.ProcessEnv;
  readonly clock: Clock;
  readonly readInput: () => Promise<string>;
  /** Salida estándar: solo el JSON de `check`. */
  readonly out: (text: string) => void;
  /** Lo que lee la persona, por la salida de error: se ve aunque el JSON vaya a un fichero. */
  readonly say: (text: string) => void;
}

const USAGE = `Uso:
  node src/main/cutover.ts check > accepted.json
  node src/main/cutover.ts apply --events <usos que enseñó check> < accepted.json`;

type Command = { readonly kind: "check" } | { readonly kind: "apply"; readonly events: number };

const parseCommand = (args: readonly string[]): Command | null => {
  const parsed = fromThrowable(
    () =>
      parseArgs({
        args: [...args],
        options: { events: { type: "string" } },
        allowPositionals: true,
      }),
    () => null,
  );
  if (!parsed.ok) return null;
  const { positionals, values } = parsed.value;
  if (positionals.length !== 1) return null;
  if (positionals[0] === "check" && values.events === undefined) return { kind: "check" };
  if (positionals[0] === "apply" && values.events !== undefined && /^\d+$/.test(values.events)) {
    return { kind: "apply", events: Number(values.events) };
  }
  return null;
};

/** Servidor y base a los que se conecta, sin usuario ni contraseña. */
const targetOf = (connectionString: string): string => {
  const { host, port, database } = new pg.Client({ connectionString });
  return `${host}:${port}/${database}`;
};

/** El motivo de un fallo inesperado, sin la consulta (Drizzle la pone en su mensaje). */
const reasonOf = (cause: unknown): string => {
  const inner = cause instanceof Error && cause.cause instanceof Error ? cause.cause : cause;
  if (!(inner instanceof Error)) return String(inner);
  return inner.message || String((inner as { code?: unknown }).code ?? inner.name);
};

const execute = async (command: Command, io: CutoverIo): Promise<number> => {
  const env = loadCutoverEnv(io.env);
  if (!env.ok) {
    io.say(describeStartupError(env.error));
    return 1;
  }
  const url = env.value.DATABASE_URL;
  const target = targetOf(url);
  io.say(`Base de datos: ${target}\n`);
  // Con su propio nombre: el borrado se niega si ve conexiones de forge-worker.
  const pool = createPool(url, "forge-cutover", (report) =>
    io.say(`Se ha perdido una conexión con Postgres: ${report.message}`),
  );
  const deps = {
    db: createDatabase(pool),
    clock: io.clock,
    target,
    launch: (env.value.FORGE_LAUNCH_DATE as Day | undefined) ?? null,
  };
  const refuse = (reasons: readonly string[]): number => {
    io.say(["No se ha borrado nada.", ...reasons].join("\n"));
    return 1;
  };
  try {
    if (command.kind === "check") {
      const checked = await checkCutover(deps);
      if (!checked.ok) return refuse([describeRefusal(checked.error)]);
      io.out(`${JSON.stringify(checked.value.report, null, 2)}\n`);
      io.say(describeCheck(checked.value.report, checked.value.blockers));
      return 0;
    }
    const accepted = parseAccepted(await io.readInput());
    if (!accepted.ok) return refuse(["El fichero aceptado no es la salida completa de check."]);
    const done = await resetForCutover(deps, accepted.value, command.events);
    if (!done.ok) return refuse(done.error.map(describeRefusal));
    io.say(describeReset(done.value));
    return 0;
  } finally {
    await pool.end();
  }
};

/** Ejecuta la orden y devuelve el código de salida: 0 hecho, 1 no se ha hecho, 2 mal escrita. */
export const runCutover = async (args: readonly string[], io: CutoverIo): Promise<number> => {
  const command = parseCommand(args);
  if (!command) {
    io.say(USAGE);
    return 2;
  }
  const code = await fromPromise(() => execute(command, io), reasonOf);
  if (code.ok) return code.value;
  io.say(
    `La orden ha fallado: ${code.error}\nEl borrado es una sola transacción: o se ha hecho entero o no se ha borrado nada. Para saberlo, repite check.`,
  );
  return 1;
};
