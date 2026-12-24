import {
  type AsyncResult,
  addDays,
  type Clock,
  type Day,
  dayOf,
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
import type { CatalogRepository, TrackerKeySource, TrackerProject, WorkTracker } from "./ports.ts";
import { TrackerReaders } from "./tracker-readers.ts";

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
  /** Dadas por borradas en una pasada anterior y que existen. */
  readonly chargeCodesRestored: number;
  readonly workItemsFlagged: number;
  readonly timeEntriesWritten: number;
  readonly timeEntriesDeleted: number;
  readonly invalidKeys: number;
}

type Totals = { -readonly [K in Exclude<keyof SyncResult, "keys" | "invalidKeys">]: number };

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

/** Cuánto se sigue preguntando por una tarea dada por borrada, por si existe (D119). */
const RECHECK_DELETED_MS = 60 * 24 * 60 * 60 * 1000;

/** Lo que comparten los pasos de una pasada. */
interface Pass {
  readonly readers: TrackerReaders;
  readonly catalogProjects: ReadonlyMap<string, ProjectId>;
  readonly persons: ReadonlyMap<string, PersonId>;
  readonly range: { readonly from: Day; readonly to: Day };
  /** Partidas cuyos usos hay que recalcular. */
  readonly changed: Set<ChargeCodeId>;
  /** Partidas dadas por borradas en esta pasada: no se vuelve a preguntar por ellas. */
  readonly deleted: Set<ChargeCodeId>;
  readonly totals: Totals;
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
 * lectura a medias no borra nada, y una pasada cortada recalcula lo que ya guardó.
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
  const readers = await TrackerReaders.open(deps.tracker, deps.keys);
  const totals: Totals = {
    candidates: 0,
    projects: 0,
    unreadableProjects: 0,
    chargeCodesWritten: 0,
    chargeCodesDeleted: 0,
    chargeCodesMoved: 0,
    chargeCodesRestored: 0,
    workItemsFlagged: 0,
    timeEntriesWritten: 0,
    timeEntriesDeleted: 0,
  };

  // 1. Candidatos: la unión de lo que ve cada clave, con el último día en que su dueño imputó
  //    horas a cada uno (D148: solo cuentan como «por decidir» los que tienen horas recientes).
  const seen = new Map<string, TrackerProject>();
  const lastHours = new Map<string, Day>();
  const today = dayOf(clock.now());
  let complete = readers.count > 0;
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
  const pass: Pass = {
    readers,
    catalogProjects,
    persons: await deps.keys.personsByTrackerUser(),
    range: { from: timeEntriesFrom(today), to: today },
    changed: new Set(),
    deleted: new Set(),
    totals,
  };

  const synced = await syncProjects(deps, pass, linked);
  // 3. Reparación: las que se dieron por borradas y existen.
  if (synced.ok) await restoreDeleted(deps, pass, linked, startedAt);

  // También si se cortó: la siguiente pasada no verá como un cambio lo que ya está guardado.
  if (pass.changed.size > 0) await deps.chargeCodesChanged([...pass.changed]);
  if (!synced.ok) return synced;
  return ok({ ...totals, keys: readers.count, invalidKeys: readers.invalidCount });
};

const syncProjects = async (
  deps: Deps,
  pass: Pass,
  linked: readonly Project[],
): AsyncResult<void, SyncError> => {
  for (const project of linked) {
    if (project.archivedAt !== null || project.externalId === null) continue;
    const synced = await syncProject(deps, pass, project as Project & { externalId: string });
    if (!synced.ok) return synced;
    pass.totals.projects += 1;
  }
  return ok(undefined);
};

const syncProject = async (
  deps: Deps,
  pass: Pass,
  project: Project & { externalId: string },
): AsyncResult<void, SyncError> => {
  const { repository, clock } = deps;
  const { readers, persons, range, totals } = pass;
  const now = clock.now();
  const known = await repository.memberUsersOf(project.id);
  const knownMembers = new Set(known.flatMap((u) => persons.get(u) ?? []));

  const members = await readers.first((s) => s.members(project.externalId), knownMembers);
  if (!members.ok) return members;
  if (members.value === null) {
    // Ninguna clave ve el proyecto: no se toca nada (una lectura que no existe no borra).
    totals.unreadableProjects += 1;
    return ok(undefined);
  }
  const users = members.value.value;
  await repository.replaceMembers(
    project.id,
    users.map((u) => ({ externalUser: u, personId: persons.get(u) ?? null })),
    now,
  );
  const memberPersons = new Set(users.flatMap((u) => persons.get(u) ?? []));

  const tasks = await readers.first((s) => s.tasks(project.externalId), memberPersons);
  if (!tasks.ok) return tasks;
  if (tasks.value !== null) {
    const before = await repository.liveChargeCodesOf(project.id);
    const changes = await repository.upsertChargeCodes(project.id, tasks.value.value, now);
    totals.chargeCodesWritten += changes.length;
    for (const { before: b, after } of changes) {
      await afterChange(deps, pass, b, after, false);
    }
    const listed = new Set(tasks.value.value.map((t) => t.externalId));
    for (const missing of before.filter((c) => !listed.has(c.externalId))) {
      await resolveMissing(deps, pass, missing, memberPersons);
    }
  }

  const entries = await readers.first(
    (s) => s.timeEntries(project.externalId, range.from, range.to),
    memberPersons,
  );
  if (!entries.ok) return entries;
  if (entries.value !== null) {
    const written = await repository.syncTimeEntries(
      project.id,
      entries.value.value
        .filter((e) => e.projectExternalId === project.externalId)
        .map((e) => ({ ...e, personId: persons.get(e.externalUser) ?? null })),
      // Quien no es miembro puede no verlas todas: lo que falta en su lectura no está borrado (D52).
      { ...range, complete: memberPersons.has(entries.value.readBy) },
      now,
    );
    totals.timeEntriesWritten += written.written;
    totals.timeEntriesDeleted += written.deleted;
  }
  return ok(undefined);
};

/**
 * Una tarea conocida que ya no está en el listado de su proyecto (D119): quien lo leyó puede no
 * verla, así que se pregunta a todas las claves; si no se sabe, no se toca.
 */
const resolveMissing = async (
  deps: Deps,
  pass: Pass,
  missing: ChargeCode,
  members: ReadonlySet<PersonId>,
): Promise<void> => {
  const answer = await pass.readers.task(missing.externalId, members);
  if (answer.kind === "unanswered") return;
  const fate = fateOfMissing(answer, pass.catalogProjects);
  const now = deps.clock.now();
  if (fate.kind === "moved") {
    const [change] = await deps.repository.upsertChargeCodes(fate.projectId, [fate.task], now);
    if (!change) return;
    // En su mismo proyecto, solo cambió: no la ve quien leyó el listado.
    if (fate.projectId === missing.projectId) pass.totals.chargeCodesWritten += 1;
    else pass.totals.chargeCodesMoved += 1;
    await afterChange(deps, pass, change.before, change.after, false);
    return;
  }
  const after = await deps.repository.markChargeCodeDeleted(missing.id, now);
  pass.deleted.add(missing.id);
  pass.totals.chargeCodesDeleted += 1;
  await afterChange(deps, pass, missing, after, fate.error);
};

/** Vuelve a preguntar por las dadas por borradas hace poco y recupera las que existen (D119). */
const restoreDeleted = async (
  deps: Deps,
  pass: Pass,
  linked: readonly Project[],
  startedAt: Date,
): Promise<void> => {
  const active = new Set(linked.filter((p) => p.archivedAt === null).map((p) => p.id));
  const since = new Date(startedAt.getTime() - RECHECK_DELETED_MS);
  for (const deleted of await deps.repository.chargeCodesDeletedSince(since)) {
    if (pass.deleted.has(deleted.id) || !active.has(deleted.projectId)) continue;
    const answer = await pass.readers.task(deleted.externalId);
    if (answer.kind !== "found") continue;
    const fate = fateOfMissing(answer, pass.catalogProjects);
    if (fate.kind !== "moved") continue;
    const [change] = await deps.repository.upsertChargeCodes(
      fate.projectId,
      [fate.task],
      deps.clock.now(),
    );
    if (!change) continue;
    pass.totals.chargeCodesRestored += 1;
    await afterChange(deps, pass, change.before, change.after, false);
  }
};

const afterChange = async (
  deps: Deps,
  pass: Pass,
  before: ChargeCode | null,
  after: ChargeCode,
  deleted: false | "not_found" | "unknown_project",
): Promise<void> => {
  if (!affectsAttribution(before, after)) return;
  pass.changed.add(after.id);
  const error = workItemErrorAfterSync(after.status, deleted);
  pass.totals.workItemsFlagged += await deps.repository.setWorkItemError(after.id, error);
};
