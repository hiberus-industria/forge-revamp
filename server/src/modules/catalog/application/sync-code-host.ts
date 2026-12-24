import {
  type AsyncResult,
  type Clock,
  err,
  issueNumberFromBranch,
  ok,
} from "../../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../../shared/sweeps/index.ts";
import {
  type ChangeRequestId,
  isIntegrationBranch,
  type UpstreamChangeRequest,
} from "../domain/change-request.ts";
import type { ProjectId } from "../domain/project.ts";
import {
  type ChargeCodeField,
  type ChargeCodeLink,
  type ChargeCodeResolution,
  chargeCodeFieldOf,
  fieldChanged,
  isTaskRef,
  linkAffectsAttribution,
  linkOf,
  type RepositoryId,
  type UpstreamIssue,
  type WorkItemId,
} from "../domain/work-item.ts";
import type {
  CatalogRepository,
  CodeHost,
  CodeHostError,
  CodeHostSignal,
  CodeRepository,
  StoredRepository,
  TrackerKeySource,
  WorkItemChange,
  WorkTracker,
} from "./ports.ts";
import { TrackerReaders } from "./tracker-readers.ts";

export const SYNC_CODE_HOST_JOB = "catalog.syncGithub";
export const CODE_HOST_SIGNAL_JOB = "catalog.githubSignal";

/** Margen al leer las issues cambiadas desde la última pasada (relojes y escrituras en curso). */
const SINCE_MARGIN_MS = 10 * 60 * 1000;
/** Lo que se recuerda un aviso de webhook para deduplicarlo (GitHub reenvía en horas, no semanas). */
const DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Usos por job de recálculo: el ámbito viaja entero en los datos del job. */
const IDS_PER_JOB = 500;

export interface CodeSyncResult {
  readonly repositories: number;
  /** Repos de la instalación cuyo contenido no se puede leer: no se toca nada suyo. */
  readonly hiddenRepositories: number;
  readonly issues: number;
  /** Issues guardadas como abiertas que no venían entre las abiertas y se pidieron una a una. */
  readonly missing: number;
  readonly created: number;
  readonly relinked: number;
  readonly recomputes: number;
  /** PRs leídas y guardadas. */
  readonly changeRequests: number;
  /** PRs cuyo CI no se pudo leer (p. ej. sin *Checks* o *Actions: read*); se reintenta en la siguiente lectura. */
  readonly checksFailed: number;
}

export type CodeSyncError = CodeHostError;

interface Deps {
  readonly code: CodeRepository;
  readonly catalog: Pick<CatalogRepository, "linkedProjects" | "upsertChargeCodes">;
  readonly host: CodeHost;
  /** Para saber por qué no está en el catálogo un id del campo «Redmine»; sin él, `not_found`. */
  readonly tracker: { readonly source: WorkTracker; readonly keys: TrackerKeySource } | null;
  readonly sweeps: SweepRecorder;
  readonly clock: Clock;
  readonly recompute: (change: WorkItemChange) => Promise<void>;
  /** Una PR acaba de mergearse: su comentario se publica ya, sin esperar (05 § Coste por PR). */
  readonly merged: (id: ChangeRequestId) => Promise<void>;
}

/** Cambios de una pasada o un aviso, agrupados para encolar pocos recálculos. */
class Changes {
  private readonly workItems = new Set<WorkItemId>();
  private readonly branches = new Map<RepositoryId, Set<string>>();
  private readonly issues = new Map<RepositoryId, Set<number>>();
  /** Repos con issues cerradas que la siguiente pasada tiene que releer, y desde cuándo. */
  private readonly reread = new Map<RepositoryId, Date>();
  /** Repos cuyas ramas de integración hay que revisar (05 § Ramas de integración). */
  readonly repositories = new Set<RepositoryId>();
  readonly merged = new Set<ChangeRequestId>();
  created = 0;
  missing = 0;
  relinked = 0;
  changeRequests = 0;
  checksFailed = 0;

  workItem(id: WorkItemId): void {
    this.workItems.add(id);
  }

  branch(repositoryId: RepositoryId, names: readonly string[]): void {
    if (names.length === 0) return;
    const set = this.branches.get(repositoryId) ?? new Set();
    for (const n of names) set.add(n);
    this.branches.set(repositoryId, set);
  }

  issue(repositoryId: RepositoryId, number: number): void {
    this.created += 1;
    const set = this.issues.get(repositoryId) ?? new Set();
    set.add(number);
    this.issues.set(repositoryId, set);
  }

  rereadFrom(repositoryId: RepositoryId, updatedAt: Date): void {
    const current = this.reread.get(repositoryId);
    if (!current || updatedAt < current) this.reread.set(repositoryId, updatedAt);
  }

  /** Hasta cuándo quedan leídas las issues de un repo que se leyó en `at`. */
  issuesReadUntil(repositoryId: RepositoryId, at: Date): Date {
    const from = this.reread.get(repositoryId);
    return from && from < at ? from : at;
  }

  scopes(): WorkItemChange[] {
    const ids = [...this.workItems];
    const out: WorkItemChange[] = [];
    for (let i = 0; i < ids.length; i += IDS_PER_JOB) {
      out.push({ kind: "work_items", ids: ids.slice(i, i + IDS_PER_JOB) });
    }
    for (const [repositoryId, set] of this.branches) {
      out.push({ kind: "branches", repositoryId, branches: [...set] });
    }
    for (const [repositoryId, set] of this.issues) {
      out.push({ kind: "issues", repositoryId, numbers: [...set] });
    }
    return out;
  }
}

/**
 * Partida de un id del campo «Redmine» (D67): la del catálogo; si no está, se pregunta al gestor
 * para distinguir «no existe» de «su proyecto no está dado de alta»; una tarea de un proyecto del
 * catálogo que aún no se sincronizó se da de alta ya. `null`: el gestor no contestó (D153).
 */
const resolveRef = async (deps: Deps, ref: string): Promise<ChargeCodeResolution | null> => {
  if (!isTaskRef(ref)) return { kind: "not_found" };
  const known = await deps.code.resolveChargeCodeRef(ref);
  if (known) return known;
  if (!deps.tracker) return { kind: "not_found" };
  const readers = await TrackerReaders.open(deps.tracker.source, deps.tracker.keys);
  if (readers.count === 0) return { kind: "not_found" };
  const lookup = await readers.task(ref);
  if (lookup.kind === "unanswered") return null;
  if (lookup.kind === "gone") return { kind: "not_found" };
  if (lookup.kind === "hidden") return { kind: "unknown_project" };
  const projects = await deps.catalog.linkedProjects();
  const project = projects.find((p) => p.externalId === lookup.task.projectExternalId);
  if (!project) return { kind: "unknown_project" };
  const [change] = await deps.catalog.upsertChargeCodes(
    project.id as ProjectId,
    [lookup.task],
    deps.clock.now(),
  );
  const after = change?.after;
  if (!after) return (await deps.code.resolveChargeCodeRef(ref)) ?? { kind: "not_found" };
  return { kind: "known", id: after.id, status: after.status, deleted: after.deletedAt !== null };
};

/** Enlace del campo «Redmine»; `null` si el gestor no contestó y hay que volver a preguntar. */
const linkFor = async (deps: Deps, field: ChargeCodeField): Promise<ChargeCodeLink | null> => {
  if (field.kind !== "ref") return linkOf(field, null);
  const resolution = await resolveRef(deps, field.ref);
  return resolution && linkOf(field, resolution);
};

/** Lo guardado de una issue nueva cuyo campo aún no se pudo comprobar: como si estuviera vacío. */
const UNLINKED: ChargeCodeLink = { chargeCodeId: null, error: null, ref: null };

/**
 * El valor del campo no se guarda, así que la siguiente pasada vuelve a preguntar al releer la issue
 * (D153). Las abiertas se releen siempre; una cerrada, solo si la lectura incremental la alcanza.
 */
const askAgain = async (
  deps: Deps,
  changes: Changes,
  repository: StoredRepository,
  issue: UpstreamIssue,
): Promise<void> => {
  if (issue.state === "open") return;
  changes.rereadFrom(repository.id, issue.updatedAt);
  if (repository.issuesSyncedAt !== null && issue.updatedAt < repository.issuesSyncedAt) {
    await deps.code.setIssuesSyncedAt(repository.id, issue.updatedAt);
  }
};

/**
 * Guarda una issue leída del alojamiento. `expected` es dónde se pidió: si la issue está en otro
 * sitio, se transfirió (D118) y el work item de origen pasa al destino.
 */
const applyIssue = async (
  deps: Deps,
  changes: Changes,
  issue: UpstreamIssue,
  expected?: { readonly repositoryId: RepositoryId; readonly number: number },
): Promise<void> => {
  const { code } = deps;
  const repository = await code.upsertRepository(issue.repository);
  if (expected && (expected.repositoryId !== repository.id || expected.number !== issue.number)) {
    const origin = await code.findWorkItem(expected.repositoryId, expected.number);
    if (origin) {
      const moved = await code.moveWorkItem(origin.id, repository, issue.number);
      if (moved) changes.workItem(origin.id);
      else await code.markWorkItemDeleted(origin.id, deps.clock.now());
    }
  }
  const stored = await code.findWorkItem(repository.id, issue.number);
  const field = chargeCodeFieldOf(issue.chargeCodeRefs);
  const read =
    stored && !fieldChanged(stored.link, field) ? stored.link : await linkFor(deps, field);
  if (read === null) await askAgain(deps, changes, repository, issue);
  const link = read ?? stored?.link ?? UNLINKED;
  const saved = await code.saveIssue(repository, issue, link);
  if (saved.created) changes.issue(repository.id, issue.number);
  changes.branch(repository.id, saved.newBranches);
  // Una issue nueva o una rama vinculada puede sacar una rama de las de integración.
  if (saved.created || saved.newBranches.length > 0) changes.repositories.add(repository.id);
  if (!saved.created && linkAffectsAttribution(stored?.link ?? null, link)) {
    changes.workItem(saved.workItem.id);
  }
};

/**
 * Relee una issue por su número y aplica lo que haya pasado: cambios, transferencia o borrado (D118).
 * De un repo que no se ve no se sabe nada, y no se toca.
 */
const rereadIssue = async (
  deps: Deps,
  changes: Changes,
  repository: StoredRepository,
  number: number,
): AsyncResult<void, CodeHostError> => {
  const read = await deps.host.issue(repository.canonical, number);
  if (!read.ok) return read;
  const expected = { repositoryId: repository.id, number };
  if (read.value.kind === "found") await applyIssue(deps, changes, read.value.issue, expected);
  if (read.value.kind === "gone") await markDeleted(deps, expected);
  return ok(undefined);
};

/**
 * Guarda una PR con sus issues de cierre (las que aún no están se leen ya) y el CI de su head. Una
 * que Forge no conoce solo entra si se creó tras instalar la App (D75); una guardada se actualiza
 * siempre, aunque la App se haya reinstalado después. Un CI que no se puede leer no corta la pasada:
 * se cuenta y la siguiente lectura de la PR lo vuelve a intentar.
 */
const applyChangeRequest = async (
  deps: Deps,
  changes: Changes,
  cr: UpstreamChangeRequest,
  installedAt: Date,
): AsyncResult<void, CodeHostError> => {
  const { code, host } = deps;
  const repository = await code.upsertRepository(cr.repository);
  if (cr.createdAt < installedAt && !(await code.hasChangeRequest(repository.id, cr.number))) {
    return ok(undefined);
  }
  const closing: WorkItemId[] = [];
  for (const ref of cr.closingIssues) {
    const repo = await code.upsertRepository(ref.repository);
    let item = await code.findWorkItem(repo.id, ref.number);
    if (!item) {
      const read = await host.issue(repo.canonical, ref.number);
      if (!read.ok) return read;
      if (read.value.kind === "found") await applyIssue(deps, changes, read.value.issue);
      item = await code.findWorkItem(repo.id, ref.number);
    }
    if (item) closing.push(item.id);
  }
  const saved = await code.saveChangeRequest(repository, cr, closing);
  changes.changeRequests += 1;
  changes.repositories.add(repository.id);
  if (cr.state === "merged" && saved.previousState !== "merged") changes.merged.add(saved.id);
  const checks = await host.checks(repository.canonical, cr.headSha);
  if (checks.ok) await code.saveChecks(saved.id, checks.value);
  else changes.checksFailed += 1;
  return ok(undefined);
};

/**
 * Ramas de integración (05, D75): revisa la head de cada PR del repo y marca o desmarca las que
 * cambian, con lo que su coste (la vista lo lee al momento) y su comentario se recalculan.
 */
export const refreshIntegration = async (
  code: Pick<CodeRepository, "integrationFacts" | "setHeadIntegration">,
  repositoryId: RepositoryId,
): Promise<ChangeRequestId[]> => {
  const facts = await code.integrationFacts(repositoryId);
  const bases = new Set(facts.changeRequests.map((c) => c.baseBranch));
  const belongsToIssue = (branch: string): boolean => {
    if (facts.linkedBranches.has(branch)) return true;
    const n = issueNumberFromBranch(branch);
    return n !== null && facts.issueNumbers.has(n);
  };
  const on: ChangeRequestId[] = [];
  const off: ChangeRequestId[] = [];
  for (const cr of facts.changeRequests) {
    const integration = isIntegrationBranch(cr.headBranch, {
      defaultBranch: facts.defaultBranch,
      isBase: bases.has(cr.headBranch),
      belongsToIssue: belongsToIssue(cr.headBranch),
    });
    if (integration !== cr.headIntegration) (integration ? on : off).push(cr.id);
  }
  await code.setHeadIntegration(on, true);
  await code.setHeadIntegration(off, false);
  return [...on, ...off];
};

/**
 * Pide lo que sigue a los cambios guardados: ramas de integración, comentario de las PRs mergeadas y
 * recálculos. También si la pasada o el aviso se cortó: al repetirse, lo guardado ya no es un cambio.
 */
const dispatch = async (deps: Deps, changes: Changes): Promise<number> => {
  for (const repositoryId of changes.repositories) {
    await refreshIntegration(deps.code, repositoryId);
  }
  for (const id of changes.merged) await deps.merged(id);
  const scopes = changes.scopes();
  for (const scope of scopes) await deps.recompute(scope);
  return scopes.length;
};

/** Relee las issues abiertas de un repo: así se ven a tiempo las ramas recién vinculadas (F027). */
const refreshOpenIssues = async (
  deps: Deps,
  changes: Changes,
  repository: StoredRepository,
): AsyncResult<void, CodeHostError> => {
  const open = await deps.host.issues(repository.canonical, { state: "open" });
  if (!open.ok) return open;
  for (const issue of open.value ?? []) await applyIssue(deps, changes, issue);
  return ok(undefined);
};

/**
 * Lee las issues abiertas de cada repo ya leído alguna vez y pide una a una las que Forge tiene
 * abiertas y no vienen: cerradas, transferidas o borradas sin que llegara su webhook (D118, D121).
 * Va antes de guardar las listas: si el destino de una transferida se guardara primero, sería otra
 * issue y la de origen perdería la suya. `null` en un repo: la App no lo ve.
 */
const readOpenIssues = async (
  deps: Deps,
  changes: Changes,
  repositories: readonly StoredRepository[],
): AsyncResult<Map<RepositoryId, UpstreamIssue[] | null>, CodeHostError> => {
  const out = new Map<RepositoryId, UpstreamIssue[] | null>();
  for (const repository of repositories) {
    // La primera lectura de un repo ya las trae todas.
    if (repository.issuesSyncedAt === null) continue;
    const open = await deps.host.issues(repository.canonical, { state: "open" });
    if (!open.ok) return open;
    out.set(repository.id, open.value);
    if (open.value === null) continue;
    const listed = new Set(open.value.map((i) => i.number));
    for (const number of await deps.code.openIssueNumbers(repository.id)) {
      if (listed.has(number)) continue;
      const reread = await rereadIssue(deps, changes, repository, number);
      if (!reread.ok) return reread;
      changes.missing += 1;
    }
  }
  return ok(out);
};

/**
 * Issues cuyo id del campo «Redmine» no casaba con ninguna partida: si la partida ya está en el
 * catálogo (proyecto dado de alta, tarea sincronizada), se enlazan. Sin llamadas externas.
 */
const relinkPending = async (deps: Deps, changes: Changes): Promise<void> => {
  for (const pending of await deps.code.pendingLinks()) {
    const known = isTaskRef(pending.ref) ? await deps.code.resolveChargeCodeRef(pending.ref) : null;
    if (!known) continue;
    const link = linkOf({ kind: "ref", ref: pending.ref }, known);
    await deps.code.setLink(pending.id, link);
    changes.relinked += 1;
    if (link.chargeCodeId !== null) changes.workItem(pending.id);
  }
};

/**
 * Job `catalog.syncGithub`, respaldo de los webhooks (D121, D151): repos de la instalación, issues
 * cambiadas desde la última pasada de cada repo (todas la primera vez) y, siempre, las abiertas
 * (ramas vinculadas y campo «Redmine», que no cambian la fecha de la issue) y las que han dejado de
 * estarlo. Repetirla no duplica, y una pasada cortada recalcula lo que ya guardó.
 */
export const syncCodeHost =
  (deps: Deps) => async (): AsyncResult<CodeSyncResult, CodeSyncError> => {
    await deps.sweeps.started(SYNC_CODE_HOST_JOB);
    const result = await runSync(deps);
    if (result.ok) {
      const r = result.value;
      await deps.sweeps.succeeded(SYNC_CODE_HOST_JOB, { processed: r.issues });
    } else {
      await deps.sweeps.failed(SYNC_CODE_HOST_JOB, result.error.reason);
    }
    return result;
  };

const runSync = async (deps: Deps): AsyncResult<CodeSyncResult, CodeSyncError> => {
  const changes = new Changes();
  const read = await readInstallation(deps, changes);
  const recomputes = await dispatch(deps, changes);
  if (!read.ok) return read;
  return ok({
    ...read.value,
    missing: changes.missing,
    created: changes.created,
    relinked: changes.relinked,
    recomputes,
    changeRequests: changes.changeRequests,
    checksFailed: changes.checksFailed,
  });
};

/** Lee y guarda lo de cada repo de la instalación; lo que hay que recalcular queda en `changes`. */
const readInstallation = async (
  deps: Deps,
  changes: Changes,
): AsyncResult<
  Pick<CodeSyncResult, "repositories" | "hiddenRepositories" | "issues">,
  CodeSyncError
> => {
  const startedAt = deps.clock.now();
  const listed = await deps.host.repositories();
  if (!listed.ok) return listed;
  const installed = await deps.host.installedAt();
  if (!installed.ok) return installed;
  const repositories: StoredRepository[] = [];
  for (const upstream of listed.value) {
    repositories.push(await deps.code.upsertRepository(upstream));
  }
  const openIssues = await readOpenIssues(deps, changes, repositories);
  if (!openIssues.ok) return openIssues;
  let issues = 0;
  let hiddenRepositories = 0;
  for (const repository of repositories) {
    const open = openIssues.value.get(repository.id) ?? [];
    const since = repository.issuesSyncedAt
      ? new Date(repository.issuesSyncedAt.getTime() - SINCE_MARGIN_MS)
      : null;
    const changed = await deps.host.issues(repository.canonical, { since });
    if (!changed.ok) return changed;
    // Sin verlo no se da nada por leído: cuando se vuelva a ver, se lee desde la última vez.
    if (changed.value === null) {
      hiddenRepositories += 1;
      continue;
    }
    // Las cambiadas se leyeron después: su estado es el último.
    for (const issue of [...open, ...changed.value]) await applyIssue(deps, changes, issue);
    issues += open.length + changed.value.length;
    await deps.code.setIssuesSyncedAt(
      repository.id,
      changes.issuesReadUntil(repository.id, startedAt),
    );
    const prsSince = repository.changeRequestsSyncedAt
      ? new Date(repository.changeRequestsSyncedAt.getTime() - SINCE_MARGIN_MS)
      : installed.value;
    const prs = await deps.host.changeRequests(repository.canonical, prsSince);
    if (!prs.ok) return prs;
    for (const cr of prs.value) {
      const applied = await applyChangeRequest(deps, changes, cr, installed.value);
      if (!applied.ok) return applied;
    }
    await deps.code.setChangeRequestsSyncedAt(repository.id, startedAt);
    // Rama por defecto o PRs de otra pasada: se revisa siempre.
    changes.repositories.add(repository.id);
  }
  await relinkPending(deps, changes);
  await deps.code.pruneDeliveries(new Date(startedAt.getTime() - DELIVERY_RETENTION_MS));
  return ok({ repositories: repositories.length, hiddenRepositories, issues });
};

/** Job `catalog.githubSignal`: relee el recurso de un webhook y aplica su último estado (D121). */
export const handleCodeHostSignal =
  (deps: Deps) =>
  async (signal: CodeHostSignal): AsyncResult<{ recomputes: number }, CodeSyncError> => {
    const changes = new Changes();
    const handled = await handle(deps, changes, signal);
    const recomputes = await dispatch(deps, changes);
    return handled.ok ? ok({ recomputes }) : handled;
  };

const handle = async (
  deps: Deps,
  changes: Changes,
  signal: CodeHostSignal,
): AsyncResult<void, CodeSyncError> => {
  const { code, host } = deps;
  switch (signal.kind) {
    case "issue": {
      const repository = await code.upsertRepository(signal.repository);
      return rereadIssue(deps, changes, repository, signal.number);
    }
    case "issue_deleted": {
      const repository = await code.upsertRepository(signal.repository);
      await markDeleted(deps, { repositoryId: repository.id, number: signal.number });
      return ok(undefined);
    }
    case "issue_transferred": {
      const repository = await code.upsertRepository(signal.repository);
      const expected = { repositoryId: repository.id, number: signal.number };
      const read = await host.issue(signal.to.repository.canonical, signal.to.number);
      if (!read.ok) return read;
      // Fuera del alcance de la App (otra organización): como borrada; sus usos se conservan.
      if (read.value.kind === "found") await applyIssue(deps, changes, read.value.issue, expected);
      else await markDeleted(deps, expected);
      return ok(undefined);
    }
    case "branch_created": {
      const repository = await code.upsertRepository(signal.repository);
      await code.insertBranch(repository.id, signal.branch, new Date(signal.at));
      return refreshOpenIssues(deps, changes, repository);
    }
    case "repository": {
      const read = await host.repository(signal.externalId);
      if (!read.ok) return read;
      if (read.value) await code.upsertRepository(read.value);
      return ok(undefined);
    }
    case "project_item": {
      const read = await host.issueByNodeId(signal.nodeId);
      if (!read.ok) return read;
      if (read.value) await applyIssue(deps, changes, read.value);
      return ok(undefined);
    }
    case "change_request": {
      const installed = await host.installedAt();
      if (!installed.ok) return installed;
      const read = await host.changeRequest(signal.repository.canonical, signal.number);
      if (!read.ok) return read;
      // Una PR no se borra en GitHub; si la App ya no la ve, se queda como estaba.
      return read.value
        ? applyChangeRequest(deps, changes, read.value, installed.value)
        : ok(undefined);
    }
    case "checks": {
      const repository = await code.upsertRepository(signal.repository);
      const ids = await code.changeRequestsAtHead(repository.id, signal.headSha, signal.headBranch);
      if (ids.length === 0) return ok(undefined);
      const checks = await host.checks(repository.canonical, signal.headSha);
      if (!checks.ok) return checks;
      for (const id of ids) await code.saveChecks(id, checks.value);
      return ok(undefined);
    }
  }
  return err({ kind: "unavailable", reason: "aviso desconocido" });
};

const markDeleted = async (
  deps: Deps,
  at: { readonly repositoryId: RepositoryId; readonly number: number },
): Promise<void> => {
  const item = await deps.code.findWorkItem(at.repositoryId, at.number);
  if (item && !item.deleted) await deps.code.markWorkItemDeleted(item.id, deps.clock.now());
};
