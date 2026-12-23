import { type AsyncResult, err, type Id, ok } from "../../../shared/kernel/index.ts";
import type { TaskLookup } from "../domain/charge-code.ts";
import type { TrackerError, TrackerKeySource, TrackerSession, WorkTracker } from "./ports.ts";

type PersonId = Id<"Person">;

/** Lo que dicen todas las claves de una tarea; `unanswered`: ninguna la ve y alguna no contestó. */
export type TaskAnswer = TaskLookup | { readonly kind: "unanswered" };

interface Reader {
  readonly personId: PersonId;
  readonly session: TrackerSession;
}

/** Las claves personales con las que se lee el gestor de tareas en una pasada (D18, D52). */
export class TrackerReaders {
  private readonly invalid = new Set<PersonId>();
  private readonly all: readonly Reader[];
  private readonly keys: TrackerKeySource;

  private constructor(all: readonly Reader[], keys: TrackerKeySource) {
    this.all = all;
    this.keys = keys;
  }

  static async open(source: WorkTracker, keys: TrackerKeySource): Promise<TrackerReaders> {
    const usable = await keys.usable();
    return new TrackerReaders(
      usable.map((k) => ({ personId: k.personId, session: source.session(k.secret) })),
      keys,
    );
  }

  /** Claves con las que empezó la pasada. */
  get count(): number {
    return this.all.length;
  }

  get invalidCount(): number {
    return this.invalid.size;
  }

  get alive(): Reader[] {
    return this.all.filter((r) => !this.invalid.has(r.personId));
  }

  /**
   * Prueba cada clave, en orden, hasta que una lee el recurso, y dice de quién es: un 401 marca la
   * clave inválida y pasa a la siguiente, un 403/404 pasa a la siguiente y un fallo del gestor corta
   * la pasada. `null`: ninguna lo ve.
   */
  async first<T>(
    read: (session: TrackerSession) => AsyncResult<T, TrackerError>,
    preferred: ReadonlySet<PersonId>,
  ): AsyncResult<
    { readonly value: T; readonly readBy: PersonId } | null,
    { readonly kind: "unavailable"; readonly reason: string }
  > {
    for (const reader of this.ordered(preferred)) {
      const result = await read(reader.session);
      if (result.ok) return ok({ value: result.value, readBy: reader.personId });
      const handled = await this.handle(reader, result.error);
      if (!handled.ok) return handled;
    }
    return ok(null);
  }

  /**
   * Pregunta por una tarea a todas las claves hasta saberlo (D119, D153): basta una que la vea o que
   * diga que no existe; si está oculta para una, contesta la siguiente. Una clave que no puede
   * contestar (401, también el de antes en esta pasada, o un fallo) no dice que la tarea no esté.
   */
  async task(
    externalId: string,
    preferred: ReadonlySet<PersonId> = new Set(),
  ): Promise<TaskAnswer> {
    let unanswered = this.all.length === 0 || this.invalid.size > 0;
    for (const reader of this.ordered(preferred)) {
      const result = await reader.session.task(externalId);
      if (!result.ok) {
        unanswered = true;
        await this.handle(reader, result.error);
        continue;
      }
      if (result.value.kind !== "hidden") return result.value;
    }
    return { kind: unanswered ? "unanswered" : "hidden" };
  }

  /** Un 401 marca la clave inválida; un fallo del gestor se devuelve. */
  async handle(
    reader: Reader,
    error: TrackerError,
  ): AsyncResult<void, { readonly kind: "unavailable"; readonly reason: string }> {
    if (error.kind === "unavailable") return err(error);
    if (error.kind === "unauthorized" && !this.invalid.has(reader.personId)) {
      this.invalid.add(reader.personId);
      await this.keys.markInvalid(reader.personId);
    }
    return ok(undefined);
  }

  /** Primero las claves de `preferred` (los miembros del proyecto), después las demás. */
  private ordered(preferred: ReadonlySet<PersonId>): Reader[] {
    return [
      ...this.alive.filter((r) => preferred.has(r.personId)),
      ...this.alive.filter((r) => !preferred.has(r.personId)),
    ];
  }
}
