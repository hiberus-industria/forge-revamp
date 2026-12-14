import {
  type AsyncResult,
  addDays,
  type Clock,
  type Day,
  dayOf,
  err,
  type Id,
  ok,
} from "../../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../../shared/sweeps/index.ts";
import {
  affectsAttribution,
  type ChargeCode,
  type ChargeCodeId,
  fateOfMissing,
  workItemErrorAfterSync,
} from "../domain/charge-code.ts";
import { type Project, type ProjectId, recentHoursFrom } from "../domain/project.ts";
import type {
  CatalogRepository,
  TrackerError,
  TrackerKeySource,
  TrackerProject,
  TrackerSession,
  WorkTracker,
} from "./ports.ts";

export const SYNC_TRACKER_JOB = "catalog.syncRedmine";

type PersonId = Id<"Person">;

export interface SyncResult {
  /** Claves con las que se pudo leer (las inválidas se marcan y no cuentan). */
  readonly keys: number;
  readonly candidates: number;
  readonly projects: number;
  /** Proyectos que ninguna clave pudo leer (ningún miembro con clave, D52). */
  readonly unreadableProjects: number;
  readonly chargeCodesWritten: number;
  readonly chargeCodesDeleted: number;
  readonly chargeCodesMoved: number;
  readonly workItemsFlagged: number;
  readonly timeEntriesWritten: number;
  readonly timeEntriesDeleted: number;
  readonly invalidKeys: number;
}

export type SyncError = { readonly kind: "unavailable"; readonly reason: string };

export type SyncTracker = () => AsyncResult<SyncResult, SyncError>;

interface Deps {
  readonly repository: CatalogRepository;
  readonly tracker: WorkTracker;
  readonly keys: TrackerKeySource;
  readonly sweeps: SweepRecorder;
  readonly clock: Clock;
  /** Partidas cuyo cambio afecta a la imputación: se recalculan sus usos (P2.3b, D119). */
  readonly chargeCodesChanged: (ids: readonly ChargeCodeId[]) => Promise<void>;
}

interface Reader {
  readonly personId: PersonId;
  readonly session: TrackerSession;
}

/**
 * Prueba cada clave, en orden, hasta que una lee el recurso: un 401 marca la clave inválida y pasa
 * a la siguiente, un 403/404 pasa a la siguiente y un fallo del gestor corta la pasada.
 */
class Readers {
  private readonly invalid = new Set<PersonId>();
  private readonly all: readonly Reader[];
  private readonly keys: TrackerKeySource;
  invalidCount = 0;

  constructor(all: readonly Reader[], keys: TrackerKeySource) {
    this.all = all;
    this.keys = keys;
  }

  get alive(): Reader[] {
    return this.all.filter((r) => !this.invalid.has(r.personId));
  }

  /** Primero las claves de `preferred` (los miembros del proyecto), después las demás. */
  async first<T>(
    read: (session: TrackerSession) => AsyncResult<T, TrackerError>,
    preferred: ReadonlySet<PersonId> = new Set(),
  ): AsyncResult<T | null, SyncError> {
    const ordered = [
      ...this.alive.filter((r) => preferred.has(r.personId)),
      ...this.alive.filter((r) => !preferred.has(r.personId)),
    ];
    for (const reader of ordered) {
      const result = await read(reader.session);
      if (result.ok) return result;
      const outcome = await this.handle(reader, result.error);
      if (!outcome.ok) return outcome;
    }
    return ok(null);
  }

  async handle(reader: Reader, error: TrackerError): AsyncResult<void, SyncError> {
    if (error.kind === "unavailable") return err(error);
    if (error.kind === "unauthorized" && !this.invalid.has(reader.personId)) {
      this.invalid.add(reader.personId);
      this.invalidCount += 1;
      await this.keys.markInvalid(reader.personId);
    }
    return ok(undefined);
  }
}

/** Primer día del mes anterior al de `today` (en Madrid): rango de horas que se relee (D146). */
export const timeEntriesFrom = (today: Day): Day => {
  const lastOfPrevious = addDays(`${today.slice(0, 8)}01` as Day, -1);
  return `${lastOfPrevious.slice(0, 8)}01` as Day;
};

/**
 * Job `catalog.syncRedmine` (D52, D68, D119, D146): con las claves personales, lee los proyectos
 * visibles (candidatos) y, de cada proyecto del catálogo no archivado, sus miembros, sus tareas
 * abiertas y cerradas y las horas del mes actual y el anterior. Repetirla no duplica nada; una
 * lectura a medias no borra nada.
 */
export const syncTracker =
  (deps: Deps): SyncTracker =>
  async () => {
    await deps.sweeps.started(SYNC_TRACKER_JOB);
    const result = await run(deps);
    if (result.ok) {
      const r = result.value;
      await deps.sweeps.succeeded(SYNC_TRACKER_JOB, {
        processed: r.chargeCodesWritten + r.timeEntriesWritten + r.timeEntriesDeleted,
      });
    } else {
      await deps.sweeps.failed(SYNC_TRACKER_JOB, result.error.reason);
    }
    return result;
  };

const run = async (deps: Deps): AsyncResult<SyncResult, SyncError> => {
  const { repository, clock } = deps;
  const startedAt = clock.now();
  const keys = await deps.keys.usable();
  const readers = new Readers(
    keys.map((k) => ({ personId: k.personId, session: deps.tracker.session(k.secret) })),
    deps.keys,
  );
  const totals = {
    candidates: 0,
    projects: 0,
    unreadableProjects: 0,
    chargeCodesWritten: 0,
    chargeCodesDeleted: 0,
    chargeCodesMoved: 0,
    workItemsFlagged: 0,
    timeEntriesWritten: 0,
    timeEntriesDeleted: 0,
  };

  // 1. Candidatos: la unión de lo que ve cada clave, con el último día en que su dueño imputó
  //    horas a cada uno (D148: solo cuentan como «por decidir» los que tienen horas recientes).
  const seen = new Map<string, TrackerProject>();
  const lastHours = new Map<string, Day>();
  const today = dayOf(clock.now());
  let complete = keys.length > 0;
  for (const reader of readers.alive) {
    const listed = await reader.session.projects();
    if (!listed.ok) {
      complete = false;
      const handled = await readers.handle(reader, listed.error);
      if (!handled.ok) return handled;
      continue;
    }
    for (const p of listed.value) seen.set(p.externalId, p);
    const own = await reader.session.ownTimeEntries(recentHoursFrom(today), today);
    if (!own.ok) {
      const handled = await readers.handle(reader, own.error);
      if (!handled.ok) return handled;
      continue;
    }
    for (const e of own.value) {
      const last = lastHours.get(e.projectExternalId);
      if (!last || e.day > last) lastHours.set(e.projectExternalId, e.day);
    }
  }
  // Un proyecto con hijos agrupa (D149): lo sabe quien ve a alguno de sus hijos.
  const parents = new Set([...seen.values()].flatMap((p) => p.parentExternalId ?? []));
  if (seen.size > 0) {
    await repository.upsertExternalProjects(
      [...seen.values()].map((p) => ({ ...p, hasChildren: parents.has(p.externalId) })),
      startedAt,
    );
  }
  if (lastHours.size > 0) await repository.recordRecentHours(lastHours);
  // Solo con todas las claves leídas enteras desaparece un candidato que nadie ve ya.
  if (complete) await repository.pruneExternalProjects(startedAt);
  totals.candidates = seen.size;

  // 2. Proyectos del catálogo.
  const linked = await repository.linkedProjects();
  const catalogProjects = new Map(
    linked.flatMap((p) => (p.externalId ? [[p.externalId, p.id] as const] : [])),
  );
  const persons = await deps.keys.personsByTrackerUser();
  const range = { from: timeEntriesFrom(today), to: today };
  const changed = new Set<ChargeCodeId>();

  for (const project of linked) {
    if (project.archivedAt !== null || project.externalId === null) continue;
    const synced = await syncProject(deps, readers, {
      project: project as Project & { externalId: string },
      catalogProjects,
      persons,
      range,
      changed,
      totals,
    });
    if (!synced.ok) return synced;
    totals.projects += 1;
  }
  if (changed.size > 0) await deps.chargeCodesChanged([...changed]);
  return ok({ ...totals, keys: keys.length, invalidKeys: readers.invalidCount });
};

const syncProject = async (
  deps: Deps,
  readers: Readers,
  ctx: {
    project: Project & { externalId: string };
    catalogProjects: ReadonlyMap<string, ProjectId>;
    persons: ReadonlyMap<string, PersonId>;
    range: { from: Day; to: Day };
    changed: Set<ChargeCodeId>;
    totals: {
      unreadableProjects: number;
      chargeCodesWritten: number;
      chargeCodesDeleted: number;
      chargeCodesMoved: number;
      workItemsFlagged: number;
      timeEntriesWritten: number;
      timeEntriesDeleted: number;
    };
  },
): AsyncResult<void, SyncError> => {
  const { repository, clock } = deps;
  const { project, totals } = ctx;
  const now = clock.now();
  const known = await repository.memberUsersOf(project.id);
  const preferred = new Set(known.flatMap((u) => ctx.persons.get(u) ?? []));

  const members = await readers.first((s) => s.members(project.externalId), preferred);
  if (!members.ok) return members;
  if (members.value === null) {
    // Ninguna clave ve el proyecto: no se toca nada (una lectura que no existe no borra).
    totals.unreadableProjects += 1;
    return ok(undefined);
  }
  await repository.replaceMembers(
    project.id,
    members.value.map((u) => ({ externalUser: u, personId: ctx.persons.get(u) ?? null })),
    now,
  );
  for (const u of members.value) {
    const p = ctx.persons.get(u);
    if (p) preferred.add(p);
  }

  const tasks = await readers.first((s) => s.tasks(project.externalId), preferred);
  if (!tasks.ok) return tasks;
  if (tasks.value !== null) {
    const before = await repository.liveChargeCodesOf(project.id);
    const changes = await repository.upsertChargeCodes(project.id, tasks.value, now);
    totals.chargeCodesWritten += changes.length;
    for (const { before: b, after } of changes) {
      await afterChange(deps, ctx, b, after, false);
    }
    const listed = new Set(tasks.value.map((t) => t.externalId));
    for (const missing of before.filter((c) => !listed.has(c.externalId))) {
      const handled = await resolveMissing(deps, readers, ctx, missing, preferred);
      if (!handled.ok) return handled;
    }
  }

  const entries = await readers.first(
    (s) => s.timeEntries(project.externalId, ctx.range.from, ctx.range.to),
    preferred,
  );
  if (!entries.ok) return entries;
  if (entries.value !== null) {
    const written = await repository.syncTimeEntries(
      project.id,
      entries.value
        .filter((e) => e.projectExternalId === project.externalId)
        .map((e) => ({ ...e, personId: ctx.persons.get(e.externalUser) ?? null })),
      ctx.range,
      now,
    );
    totals.timeEntriesWritten += written.written;
    totals.timeEntriesDeleted += written.deleted;
  }
  return ok(undefined);
};

/** Una tarea conocida que ya no está en el listado de su proyecto (D119). */
const resolveMissing = async (
  deps: Deps,
  readers: Readers,
  ctx: Parameters<typeof syncProject>[2],
  missing: ChargeCode,
  preferred: ReadonlySet<PersonId>,
): AsyncResult<void, SyncError> => {
  const lookup = await readers.first((s) => s.task(missing.externalId), preferred);
  if (!lookup.ok) return lookup;
  // Ninguna clave pudo consultarla: como si no se viera (fuera del catálogo).
  const fate = fateOfMissing(lookup.value ?? { kind: "hidden" }, ctx.catalogProjects);
  const now = deps.clock.now();
  if (fate.kind === "moved") {
    const [change] = await deps.repository.upsertChargeCodes(fate.projectId, [fate.task], now);
    if (change) {
      ctx.totals.chargeCodesMoved += 1;
      await afterChange(deps, ctx, change.before, change.after, false);
    }
    return ok(undefined);
  }
  const after = await deps.repository.markChargeCodeDeleted(missing.id, now);
  ctx.totals.chargeCodesDeleted += 1;
  await afterChange(deps, ctx, missing, after, fate.error);
  return ok(undefined);
};

const afterChange = async (
  deps: Deps,
  ctx: Parameters<typeof syncProject>[2],
  before: ChargeCode | null,
  after: ChargeCode,
  deleted: false | "not_found" | "unknown_project",
): Promise<void> => {
  if (!affectsAttribution(before, after)) return;
  ctx.changed.add(after.id);
  const error = workItemErrorAfterSync(after.status, deleted);
  ctx.totals.workItemsFlagged += await deps.repository.setWorkItemError(after.id, error);
};
