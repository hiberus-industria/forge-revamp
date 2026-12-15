import { type SQL, sql } from "drizzle-orm";
import type { Database, Transaction } from "./client.ts";

/**
 * Bloqueos advisory de Postgres para ordenar lo que toca un mismo día de una persona (F010, F034):
 * una clave de texto (`<espacio>|<persona>|<día>`) se convierte en un `bigint` con
 * `hashtextextended`. Una colisión solo hace esperar a quien no hacía falta, nunca rompe nada.
 */
const keyOf = (key: string): SQL => sql`hashtextextended(${key}, 0)`;

/**
 * Toma en la transacción `tx` el bloqueo de cada clave, ordenadas (dos transacciones con claves en
 * común nunca se esperan en cruz). `shared`: lo pueden tener varias a la vez; exclusivo: solo una y
 * sin compartidos. Se suelta al terminar la transacción.
 */
export const lockKeys = async (
  tx: Transaction,
  keys: Iterable<string>,
  mode: "shared" | "exclusive",
): Promise<void> => {
  const fn = mode === "shared" ? sql`pg_advisory_xact_lock_shared` : sql`pg_advisory_xact_lock`;
  for (const key of [...new Set(keys)].sort()) await tx.execute(sql`SELECT ${fn}(${keyOf(key)})`);
};

/**
 * Ejecuta `fn` con el bloqueo exclusivo de `key` en una conexión propia, que lo mantiene durante
 * todo `fn` (que usa las conexiones normales del pool). Sirve para operaciones de varios pasos y
 * varias transacciones: lo que se lanza dentro no puede pedir la misma clave o se esperaría a sí
 * mismo. El bloqueo se suelta al cerrar la transacción de esa conexión, también si `fn` falla.
 */
export const withExclusiveLock = async <T>(
  db: Database,
  key: string,
  fn: () => Promise<T>,
): Promise<T> =>
  db.transaction(async (tx) => {
    await lockKeys(tx, [key], "exclusive");
    return fn();
  });
