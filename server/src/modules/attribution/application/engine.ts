import { type Clock, type Day, dayOf, type Period } from "../../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../../shared/sweeps/index.ts";
import {
  type BranchKey,
  type CatalogLookups,
  type IssueKey,
  keyOf,
  type RepositoryId,
} from "../../catalog/index.ts";
import type { UsageReads, UsageRecord } from "../../usage/index.ts";
import {
  activeContextAt,
  type ChargeCodeId,
  type ManualAssignment,
  type Resolution,
  resolve,
  sameResolution,
  type WorkItemId,
} from "../domain/attribution.ts";
import { issueNumberFromBranch } from "../domain/branch.ts";
import {
  type AttributionRepository,
  type AttributionWrite,
  dayKey,
  type PersonId,
  type UsageEventId,
} from "./ports.ts";

export const RESOLVE_JOB = "attribution.resolve";
export const RECOMPUTE_JOB = "attribution.recompute";

/** Usos por lote: cada lote se guarda (con el cursor) en una transacción. */
const PAGE = 500;

export interface EngineDeps {
  readonly repository: AttributionRepository;
  readonly usage: Pick<UsageReads, "changedAfter" | "byIds" | "onBranches" | "idsOnDay">;
  readonly catalog: CatalogLookups;
  readonly periods: { closedPeriods(): Promise<ReadonlySet<Period>> };
  readonly clock: Clock;
  /**
   * Días cuya imputación cambió (ya guardada): «Horas» rehace sus líneas. Un fallo aquí no deshace
   * la imputación; quien escucha debe poder rehacerlo más tarde.
   */
  readonly daysChanged?: (days: readonly PersonDay[]) => Promise<void>;
}

/** Un día de una persona. */
export interface PersonDay {
  readonly personId: PersonId;
  readonly day: Day;
}

/**
 * Ámbito mínimo de un recálculo (05 § Recálculo): lo que cambió y, de ahí, qué usos pueden moverse.
 * Siempre sin los usos congelados (D70) ni los de meses cerrados (invariante 7).
 */
export type RecomputeScope =
  /** Usos concretos (asignación manual, reapertura de un día). */
  | { readonly kind: "events"; readonly ids: readonly UsageEventId[] }
  /** Issues cuyo campo «Redmine» cambió: los usos que ya apuntan a ellas. */
  | { readonly kind: "work_items"; readonly ids: readonly WorkItemId[] }
  /** Partidas borradas, movidas, cerradas o reabiertas, o de un proyecto (des)archivado (D119, D147). */
  | { readonly kind: "charge_codes"; readonly ids: readonly ChargeCodeId[] }
  /** Ramas recién vinculadas a una issue (P2.3c). */
  | {
      readonly kind: "branches";
      readonly repositoryId: RepositoryId;
      readonly branches: readonly string[];
    }
  /** Issues nuevas de un repositorio: los usos en ramas que empiezan por su número (P2.3c). */
  | {
      readonly kind: "issues";
      readonly repositoryId: RepositoryId;
      readonly numbers: readonly number[];
    };

export interface ProcessResult {
  readonly seen: number;
  readonly written: number;
}

const unique = <T>(xs: Iterable<T>): T[] => [...new Set(xs)];

const chunks = <T>(xs: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
};

/**
 * Carga, por lotes, todo lo que `resolve` necesita de un grupo de usos: asignaciones manuales,
 * contextos activos, issue por rama (vínculo oficial o número) y la tarea de cada issue.
 */
/** Lo que `resolveAll` mira de cada uso. */
type ResolvableUse = Pick<
  UsageRecord,
  "id" | "personId" | "deviceId" | "occurredAt" | "ctxRepo" | "ctxBranch"
>;

const resolveAll = async (
  deps: Pick<EngineDeps, "repository" | "catalog">,
  records: readonly ResolvableUse[],
  options: { readonly withManual: boolean } = { withManual: true },
): Promise<Map<UsageEventId, Resolution>> => {
  const { repository, catalog } = deps;
  const ids = records.map((r) => r.id);
  const manual = options.withManual
    ? await repository.manualFor(ids)
    : new Map<UsageEventId, ManualAssignment>();
  const times = records.map((r) => r.occurredAt.getTime());
  const contexts = await repository.activeContexts(
    unique(records.map((r) => r.personId)),
    new Date(Math.min(...times)),
    new Date(Math.max(...times)),
  );

  // Issue por rama (05, A.3): vínculo oficial y, si no, número al principio del nombre.
  const repos = await catalog.repositoriesByName(
    unique(records.flatMap((r) => (r.ctxRepo && r.ctxBranch ? [r.ctxRepo] : []))),
  );
  const branchKeys = new Map<UsageEventId, BranchKey>();
  const issueKeys = new Map<UsageEventId, IssueKey>();
  for (const r of records) {
    const repositoryId = r.ctxRepo ? repos.get(r.ctxRepo) : undefined;
    if (!repositoryId || !r.ctxBranch) continue;
    branchKeys.set(r.id, { repositoryId, branch: r.ctxBranch });
    const number = issueNumberFromBranch(r.ctxBranch);
    if (number !== null) issueKeys.set(r.id, { repositoryId, number });
  }
  const linked = await catalog.workItemsByLinkedBranch([...branchKeys.values()]);
  const numbered = await catalog.workItemsByNumber([...issueKeys.values()]);
  const branchWorkItem = (id: UsageEventId): WorkItemId | null => {
    const b = branchKeys.get(id);
    const i = issueKeys.get(id);
    return (b && linked.get(keyOf(b))) ?? (i && numbered.get(keyOf(i))) ?? null;
  };

  const contextOf = (r: ResolvableUse) =>
    activeContextAt(contexts.get(r.personId as PersonId) ?? [], r.occurredAt, r.deviceId)?.target ??
    null;

  // Tarea de cada issue en juego y qué partidas admiten imputación.
  const workItemIds = new Set<WorkItemId>();
  const chargeCodeIds = new Set<ChargeCodeId>();
  for (const r of records) {
    const m = manual.get(r.id);
    if (m?.workItemId) workItemIds.add(m.workItemId);
    if (m?.chargeCodeId) chargeCodeIds.add(m.chargeCodeId);
    const c = contextOf(r);
    if (c?.kind === "work_item") workItemIds.add(c.id);
    if (c?.kind === "charge_code") chargeCodeIds.add(c.id);
    const w = branchWorkItem(r.id);
    if (w) workItemIds.add(w);
  }
  const workItemTasks = await catalog.workItemChargeCodes([...workItemIds]);
  for (const cc of workItemTasks.values()) if (cc) chargeCodeIds.add(cc);
  const usable = await catalog.usableChargeCodes([...chargeCodeIds]);
  const view = {
    chargeCodeOf: (id: WorkItemId) => workItemTasks.get(id) ?? null,
    usable: (id: ChargeCodeId) => usable.has(id),
  };

  return new Map(
    records.map((r) => [
      r.id,
      resolve({
        manual: manual.get(r.id) ?? null,
        context: contextOf(r),
        branchWorkItem: branchWorkItem(r.id),
        catalog: view,
      }),
    ]),
  );
};

/** Dónde se imputaría ahora un uso en ese repo y rama: lo que muestra la statusline (05, D33). */
export interface ResolveNowQuery {
  readonly deviceId: string | null;
  readonly repo: string | null;
  readonly branch: string | null;
}

/**
 * `resolve` para un uso que aún no existe (05 § Contexto para statusline): sin asignación manual,
 * con el contexto activo de este instante y la issue de la rama. Sin dispositivo solo cuentan los
 * contextos de todos los dispositivos.
 */
export const resolveNow =
  (deps: Pick<EngineDeps, "repository" | "catalog" | "clock">) =>
  async (personId: PersonId, query: ResolveNowQuery): Promise<Resolution> => {
    const use: ResolvableUse = {
      id: "now" as UsageEventId,
      personId,
      deviceId: (query.deviceId ?? "") as UsageRecord["deviceId"],
      occurredAt: deps.clock.now(),
      ctxRepo: query.repo,
      ctxBranch: query.branch,
    };
    const resolved = await resolveAll(deps, [use], { withManual: false });
    const resolution = resolved.get(use.id);
    if (!resolution) throw new Error("resolveNow: sin resultado para el uso pedido");
    return resolution;
  };

/**
 * Imputa un lote y guarda lo que cambia. Los usos congelados no se evalúan (paso 0, D70); los de
 * un día ya confirmado nacen congelados (un dispositivo que estaba sin red, D70): lo decide el
 * repositorio con el día bloqueado (F010).
 */
export const processBatch = async (
  deps: EngineDeps,
  records: readonly UsageRecord[],
  cursor?: AttributionWrite["cursor"],
  options: { readonly openOnly?: boolean } = {},
): Promise<ProcessResult> => {
  const { repository, clock } = deps;
  const current = await repository.current(records.map((r) => r.id));
  const live = records.filter((r) => !current.get(r.id)?.frozenAt);
  const resolutions = live.length > 0 ? await resolveAll(deps, live) : new Map();
  const resolved: AttributionWrite["resolved"][number][] = [];
  const days = new Map<string, PersonDay>();
  for (const r of live) {
    const resolution = resolutions.get(r.id);
    if (!resolution) continue;
    const before = current.get(r.id);
    if (before && sameResolution(before.resolution, resolution)) continue;
    const personId = r.personId as PersonId;
    const day = dayOf(r.occurredAt);
    resolved.push({ id: r.id, resolution, personId, day });
    days.set(dayKey(personId, day), { personId, day });
  }
  if (resolved.length > 0 || cursor) {
    await repository.apply(
      { resolved, ...(cursor ? { cursor } : {}), ...(options.openOnly ? { openOnly: true } : {}) },
      clock.now(),
    );
  }
  if (days.size > 0 && deps.daysChanged) await deps.daysChanged([...days.values()]);
  return { seen: records.length, written: resolved.length };
};

/** Recalcula estos usos, por lotes, saltando los de meses cerrados (invariante 7). */
const recomputeIds = async (
  deps: EngineDeps,
  ids: readonly UsageEventId[],
): Promise<ProcessResult> => {
  const closed = await deps.periods.closedPeriods();
  let seen = 0;
  let written = 0;
  for (const batch of chunks(unique(ids), PAGE)) {
    const records = (await deps.usage.byIds(batch)).filter((r) => !closed.has(r.period));
    if (records.length === 0) continue;
    const r = await processBatch(deps, records, undefined, { openOnly: true });
    seen += r.seen;
    written += r.written;
  }
  return { seen, written };
};

/** Usos que un cambio puede mover (ámbito mínimo). */
const idsInScope = async (
  deps: EngineDeps,
  scope: RecomputeScope,
): Promise<readonly UsageEventId[]> => {
  const { repository, catalog, usage } = deps;
  switch (scope.kind) {
    case "events":
      return scope.ids;
    case "work_items":
      return repository.idsReferencing({ workItemIds: scope.ids, chargeCodeIds: [] });
    case "charge_codes":
      // Los que ya van a esas partidas y los de issues que apuntan a ellas (p. ej. reabierta).
      return repository.idsReferencing({
        workItemIds: await catalog.workItemsWithChargeCodes(scope.ids),
        chargeCodeIds: scope.ids,
      });
    case "branches": {
      const names = await catalog.repositoryNames(scope.repositoryId);
      return (await usage.onBranches(names, scope.branches)).map((u) => u.id);
    }
    case "issues": {
      const names = await catalog.repositoryNames(scope.repositoryId);
      const numbers = new Set(scope.numbers);
      return (await usage.onBranches(names, null))
        .filter((u) => {
          const n = u.branch === null ? null : issueNumberFromBranch(u.branch);
          return n !== null && numbers.has(n);
        })
        .map((u) => u.id);
    }
  }
};

/** `attribution.recompute`: recalcula el ámbito afectado en los meses abiertos (05, D70). */
export const recompute =
  (deps: EngineDeps) =>
  async (scope: RecomputeScope): Promise<ProcessResult> =>
    recomputeIds(deps, await idsInScope(deps, scope));

/** Recalcula estos usos ya (lo usan las órdenes de la persona: asignar, reabrir). */
export const recomputeEvents = recomputeIds;

export interface ResolveRunResult {
  /** Usos nuevos leídos de la lista de cambios. */
  readonly changed: number;
  /** Usos sin resolver de los meses abiertos vueltos a evaluar (red de seguridad). */
  readonly retried: number;
  /** Imputaciones escritas (nuevas o que cambiaron). */
  readonly written: number;
  readonly resolved: number;
  readonly unresolved: number;
}

/**
 * Barrido `attribution.resolve` (D102): imputa todo uso sin imputación vigente. Dos pasos, cada
 * lote en su transacción:
 *
 * 1. **Cambios**: los usos nuevos desde el cursor de la lista de cambios (D143), de cualquier mes:
 *    un uso tardío de un mes cerrado también se imputa (invariante 7).
 * 2. **Sin resolver**: los de los meses abiertos sin congelar, por si se perdió el aviso de un
 *    recálculo (una issue que ya tiene tarea, una rama vinculada). Solo se escribe lo que cambia.
 *
 * Idempotente: repetirlo sin cambios no escribe nada.
 */
export const runResolve =
  (deps: EngineDeps & { readonly sweeps: SweepRecorder }) =>
  async (): Promise<ResolveRunResult> => {
    const { repository, usage, sweeps } = deps;
    await sweeps.started(RESOLVE_JOB);
    let written = 0;

    let changed = 0;
    let cursor = await repository.cursor();
    for (;;) {
      const page = await usage.changedAfter(cursor, PAGE);
      if (page.items.length === 0 || !page.next) break;
      written += (await processBatch(deps, page.items, page.next)).written;
      changed += page.items.length;
      cursor = page.next;
    }

    let retried = 0;
    const closed = await deps.periods.closedPeriods();
    let afterId: UsageEventId | null = null;
    for (;;) {
      const ids = await repository.unresolvedIds(afterId, PAGE);
      if (ids.length === 0) break;
      const records = (await usage.byIds(ids)).filter((r) => !closed.has(r.period));
      if (records.length > 0) {
        written += (await processBatch(deps, records, undefined, { openOnly: true })).written;
      }
      retried += ids.length;
      afterId = ids.at(-1) ?? null;
    }

    const counts = await repository.counts();
    await sweeps.succeeded(RESOLVE_JOB, { processed: changed + retried });
    return { changed, retried, written, ...counts };
  };
