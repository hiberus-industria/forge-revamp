// `timesheets.export` (D70, D87, D160): lleva al gestor de tareas las horas de un día confirmado.
// No lleva datos del momento de confirmar: lee las filas y las líneas al ejecutarse, así un envío
// que termina tras reabrir y reconfirmar lo corrige el siguiente (F036). Uno a la vez por
// persona-día (cola `stately` con `singletonKey` y bloqueo del envío). Un día abierto no se envía:
// lo enviado sigue en el gestor hasta reconfirmar. Lo que corrige o borra en el gestor queda en la
// auditoría (D124); crear una entrada, no.
import type { AuditRecorder } from "../../../shared/audit/index.ts";
import type { Clock, Day } from "../../../shared/kernel/index.ts";
import type { CatalogDirectory } from "../../catalog/index.ts";
import {
  type ExportAction,
  type ExportRow,
  entryComments,
  planExport,
  type TrackerEntry,
} from "../domain/time-entry-export.ts";
import type {
  ExportKeys,
  ExportRepository,
  ExportResult,
  PersonDayRef,
  PersonId,
  SinkError,
  StoredExport,
  TimeEntrySink,
  TimeEntrySinkSession,
} from "./ports.ts";
import type { DayView } from "./timesheets.ts";

export interface ExportDeps {
  readonly repository: ExportRepository;
  /** Nulo si el servidor no tiene gestor configurado: nada se envía y todo queda pendiente. */
  readonly sink: TimeEntrySink | null;
  readonly keys: ExportKeys;
  /** El día tal como lo ve «Horas» (estado y procedencias de cada línea). */
  readonly view: (personId: PersonId, day: Day) => Promise<DayView>;
  readonly catalog: Pick<CatalogDirectory, "chargeCodeLabels">;
  readonly audit: AuditRecorder;
  readonly clock: Clock;
  /** Bloqueo exclusivo del envío de un día (no el de las órdenes de «Horas»). */
  readonly lock: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
}

export type ExportOutcome =
  | { readonly kind: "skipped"; readonly reason: "open" | "nothing" | "no_key" | "no_tracker" }
  /** 401: la clave se marca inválida y lo pendiente espera a otra (04 § Redmine). */
  | { readonly kind: "unauthorized" }
  | {
      readonly kind: "done";
      readonly sent: number;
      readonly deleted: number;
      readonly unchanged: number;
      readonly failed: number;
      readonly rejected: number;
    };

const exportLockKey = (personId: string, day: Day): string => `timesheet-export|${personId}|${day}`;

const failure = (e: Exclude<SinkError, { kind: "unauthorized" }>): ExportResult => ({
  status: "failed",
  errorKind: e.kind === "rejected" ? "rejected" : "transient",
  error: e.reason.slice(0, 500),
});

/** Un 401: corta el día y marca la clave inválida. */
const UNAUTHORIZED = { status: "unauthorized" } as const;
type Unauthorized = typeof UNAUTHORIZED;

/**
 * Forge ha cambiado una entrada que ya estaba en el gestor. `confirmed` es falso si el gestor no
 * contestó o falló: pudo aplicarlo, y el reintento la encontraría ya como debe, sin nada que hacer.
 */
type EntryChanged = (
  change: "update" | "delete",
  externalId: string,
  confirmed: boolean,
) => Promise<void>;

/** Ejecuta la acción de una fila; un 401 corta todo el día. */
const apply = async (
  session: TimeEntrySinkSession,
  action: ExportAction,
  row: ExportRow,
  day: Day,
  changed: EntryChanged,
): Promise<ExportResult | Unauthorized> => {
  const create = async (): Promise<ExportResult | Unauthorized> => {
    const r = await session.create({
      taskExternalId: row.taskExternalId,
      day,
      hours: row.hours,
      comments: row.comments,
    });
    if (!r.ok) return r.error.kind === "unauthorized" ? UNAUTHORIZED : failure(r.error);
    return { status: "sent", externalId: r.value, comments: row.comments, called: true };
  };
  switch (action.kind) {
    case "none":
      return row.hours === 0
        ? {
            status: "deleted",
            externalId: row.externalId,
            comments: row.sentComments,
            called: false,
          }
        : { status: "sent", externalId: action.externalId, comments: row.comments, called: false };
    case "create":
      return create();
    case "update": {
      const r = await session.update(action.externalId, {
        hours: row.hours,
        comments: row.comments,
      });
      if (r.ok ? r.value === "updated" : r.error.kind === "unavailable") {
        await changed("update", action.externalId, r.ok);
      }
      if (!r.ok) return r.error.kind === "unauthorized" ? UNAUTHORIZED : failure(r.error);
      // La persona la borró en el gestor: mientras el día siga confirmado, se crea otra (D160).
      if (r.value === "gone") return create();
      return {
        status: "sent",
        externalId: action.externalId,
        comments: row.comments,
        called: true,
      };
    }
    case "delete": {
      const r = await session.remove(action.externalId);
      if (r.ok ? r.value === "deleted" : r.error.kind === "unavailable") {
        await changed("delete", action.externalId, r.ok);
      }
      if (!r.ok) return r.error.kind === "unauthorized" ? UNAUTHORIZED : failure(r.error);
      return { status: "deleted", externalId: action.externalId, comments: null, called: true };
    }
  }
};

export const timeEntryExport = (deps: ExportDeps) => {
  const { repository, clock } = deps;

  const exportDay = (personId: PersonId, day: Day): Promise<ExportOutcome> =>
    deps.lock(exportLockKey(personId, day), async (): Promise<ExportOutcome> => {
      const rows = await repository.rows(personId, day);
      const todo = rows.filter((r) => r.status === "pending" || r.status === "failed");
      if (todo.length === 0) return { kind: "skipped", reason: "nothing" };
      const view = await deps.view(personId, day);
      // Reabierto: lo enviado se queda hasta reconfirmar (D70, F036).
      if (view.status !== "confirmed") return { kind: "skipped", reason: "open" };
      if (!deps.sink) return { kind: "skipped", reason: "no_tracker" };
      const secret = await deps.keys.keyOf(personId);
      if (!secret) return { kind: "skipped", reason: "no_key" };
      const session = deps.sink.session(secret);

      const labels = await deps.catalog.chargeCodeLabels(
        rows.map((r) => r.chargeCodeId) as never[],
      );
      const comments = new Map(
        view.lines.flatMap((l) =>
          l.chargeCode
            ? [
                [
                  l.chargeCode.id as string,
                  entryComments(l.origins.flatMap((o) => (o.workItem ? [o.workItem] : []))),
                ],
              ]
            : [],
        ),
      );
      const at = clock.now();
      const outcome = { sent: 0, deleted: 0, unchanged: 0, failed: 0, rejected: 0 };
      const count = (r: ExportResult) => {
        if (r.status === "failed") outcome[r.errorKind === "rejected" ? "rejected" : "failed"] += 1;
        else if (!r.called) outcome.unchanged += 1;
        else outcome[r.status === "sent" ? "sent" : "deleted"] += 1;
      };
      const record = async (row: StoredExport, r: ExportResult) => {
        await repository.record(row.id, r, at);
        count(r);
      };

      const entries = await session.entriesOn(day);
      if (!entries.ok) {
        if (entries.error.kind === "unauthorized") {
          await deps.keys.markInvalid(personId);
          return { kind: "unauthorized" };
        }
        for (const row of todo) await record(row, failure(entries.error));
        return { kind: "done", ...outcome };
      }
      const claimed = new Set(rows.flatMap((r) => (r.externalId ? [r.externalId] : [])));
      const listed: TrackerEntry[] = [...entries.value];
      for (const row of todo) {
        const taskExternalId = labels.get(row.chargeCodeId as never)?.number ?? null;
        if (!taskExternalId) {
          await record(row, {
            status: "failed",
            errorKind: "rejected",
            error: "La tarea no tiene número de Redmine.",
          });
          continue;
        }
        const plan: ExportRow = {
          taskExternalId,
          hours: row.hours,
          comments: comments.get(row.chargeCodeId) ?? entryComments([]),
          externalId: row.externalId,
          sentComments: row.comments,
        };
        const others = new Set([...claimed].filter((id) => id !== row.externalId));
        const action = planExport(plan, listed, others);
        const r = await apply(session, action, plan, day, (change, externalId, confirmed) =>
          deps.audit.record({
            // Con su clave y porque confirmó el día, aunque lo haga un job.
            actorPersonId: personId,
            action: `timesheets.${change}_entry`,
            entityType: "time_entry",
            entityId: externalId,
            payload: {
              day,
              chargeCodeId: row.chargeCodeId,
              previousHours: listed.find((e) => e.externalId === externalId)?.hours ?? null,
              hours: plan.hours,
              confirmed,
            },
          }),
        );
        if (r.status === "unauthorized") {
          await deps.keys.markInvalid(personId);
          return { kind: "unauthorized" };
        }
        await record(row, r);
        if (r.status !== "failed" && r.externalId) claimed.add(r.externalId);
      }
      return { kind: "done", ...outcome };
    });

  return {
    exportDay,
    /** Días por enviar: todos (cron) o los de una persona al guardar su clave (con los rechazados). */
    pendingDays: (filter: { personId?: PersonId; includeRejected: boolean }) =>
      repository.pendingDays(filter),
  };
};

export type TimeEntryExport = ReturnType<typeof timeEntryExport>;
export type { PersonDayRef };
