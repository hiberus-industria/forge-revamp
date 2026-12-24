import {
  type AsyncResult,
  addDays,
  type Clock,
  compareDecimal,
  type Day,
  type Decimal,
  dayOf,
  err,
  type Id,
  minDay,
  nextPeriod,
  ok,
  type Period,
  startOfDay,
} from "../../../shared/kernel/index.ts";
import { mondayOf } from "../domain/month-spend.ts";
import {
  isDelivered,
  issueNote,
  type Measured,
  type Normal,
  type Note,
  type ReadingThresholds,
} from "../domain/reading-rules.ts";
import type { IssueSession } from "../domain/week-issues.ts";
import {
  compareUnit,
  type MeasureKey,
  normalsFor,
  redmineOverEstimate as overEstimate,
  type TypeNormals,
  typeNormals,
  type WorkUnit,
} from "../domain/work-units.ts";
import type {
  ModelShare,
  TimeWindow,
  UnitChangeRequest,
  UnitPlacement,
  UnitSession,
  WorkUnitRepository,
} from "./ports.ts";

export interface WorkUnitsConfig {
  /** Fecha de lanzamiento (D179); sin ella, sin corte. */
  readonly launch: Date | null;
  readonly thresholds: ReadingThresholds;
}

/** Quién mira: los nombres de otras personas solo los ve un manager (D92). */
export interface Viewer {
  readonly personId: Id<"Person">;
  readonly manager: boolean;
}

/** Una persona de la issue: con nombre solo para managers o si es quien mira; si no, «Otra persona». */
export interface UnitPerson {
  readonly id: Id<"Person"> | null;
  readonly name: string | null;
  readonly me: boolean;
}

/** Hitos de la PR en el trazo (D90): rama creada → lista → primera revisión → merge. */
export interface Milestones {
  readonly branchCreatedAt: Date | null;
  readonly readyAt: Date | null;
  readonly firstReviewAt: Date | null;
  readonly mergedAt: Date | null;
}

/** Lo normal del tipo para la fila: coste y duración (la banda del trazo, 11 § 3). */
export interface RowNormal {
  readonly costEur: Normal;
  readonly durationDays: Normal;
}

/** Lo que Tu trabajo e Issues añaden a cada issue (09 § Pantallas, 11 § 4). */
export interface UnitAnnotation {
  readonly totalCostEur: Decimal;
  readonly milestones: Milestones;
  readonly normal: RowNormal;
  /** «X,X veces lo normal» (coste; también en curso, con el coste hasta hoy). */
  readonly timesNormal: number | null;
  /** Issue cara (R5): en rojo. */
  readonly expensive: boolean;
  readonly note: Note | null;
}

export const milestonesOf = (u: WorkUnit): Milestones => ({
  branchCreatedAt: u.branchCreatedAt,
  readyAt: u.readyAt,
  firstReviewAt: u.firstReviewAt,
  mergedAt: u.mergedAt,
});

/** La semana (lunes a lunes) de un instante, en Madrid. */
export const weekOf = (at: Date): TimeWindow => {
  const monday = mondayOf(dayOf(at));
  return { startsAt: startOfDay(monday), endsAt: startOfDay(addDays(monday, 7)) };
};

/** Normales de todos los tipos y anotaciones (sin nota) de unas issues. */
const annotateUnits = (
  units: readonly WorkUnit[],
  normals: TypeNormals,
  now: Date,
  t: ReadingThresholds,
): Map<string, Omit<UnitAnnotation, "note">> =>
  new Map(
    units.map((u) => {
      const measured = compareUnit(u, normals, now, t);
      const normal = normalsFor(normals, u.type);
      return [
        u.workItemId,
        {
          totalCostEur: u.costEur,
          milestones: milestonesOf(u),
          normal: { costEur: normal.cost, durationDays: normal.durationDays },
          timesNormal: measured.cost.times,
          expensive: measured.cost.red,
        },
      ];
    }),
  );

interface WeekIssues {
  readonly week: TimeWindow;
  readonly ids: readonly string[];
}

/** Las issues por la semana de su último uso: la de su nota (D186). */
const byLastWeek = (lastUse: ReadonlyMap<string, Date>): WeekIssues[] => {
  const weeks = new Map<number, { week: TimeWindow; ids: string[] }>();
  for (const [id, at] of lastUse) {
    const week = weekOf(at);
    const entry = weeks.get(week.startsAt.getTime()) ?? { week, ids: [] };
    entry.ids.push(id);
    weeks.set(week.startsAt.getTime(), entry);
  }
  return [...weeks.values()];
};

/** Notas de cada issue en su semana (D186); de la persona o de todos. */
const notesOf = async (
  repository: WorkUnitRepository,
  weeks: readonly WeekIssues[],
  personId: Id<"Person"> | null,
  t: ReadingThresholds,
): Promise<Map<string, Note | null>> => {
  const notes = new Map<string, Note | null>();
  for (const { week, ids } of weeks) {
    const facts = await repository.weekFacts(ids, { ...week, personId });
    for (const id of ids) {
      const f = facts.get(id);
      notes.set(id, f ? issueNote(f, t) : null);
    }
  }
  return notes;
};

/**
 * Lo que P3.4a añade a «Tus issues» de Tu trabajo (09 § Dashboards): hitos, lo normal de su tipo,
 * veces lo normal y la nota de la semana de la persona (11 § 4).
 */
export type AnnotateWeekIssues = (
  personId: Id<"Person">,
  week: TimeWindow,
  ids: readonly string[],
) => Promise<ReadonlyMap<string, UnitAnnotation>>;

export const annotateWeekIssues =
  (deps: {
    repository: WorkUnitRepository;
    config: WorkUnitsConfig;
    clock: Clock;
  }): AnnotateWeekIssues =>
  async (personId, week, ids) => {
    if (ids.length === 0) return new Map();
    const now = deps.clock.now();
    const all = await deps.repository.workUnits(null);
    const normals = typeNormals(all, {
      launch: deps.config.launch,
      now,
      thresholds: deps.config.thresholds,
    });
    const wanted = new Set(ids);
    const annotations = annotateUnits(
      all.filter((u) => wanted.has(u.workItemId)),
      normals,
      now,
      deps.config.thresholds,
    );
    const notes = await notesOf(deps.repository, [{ week, ids }], personId, deps.config.thresholds);
    return new Map([...annotations].map(([id, a]) => [id, { ...a, note: notes.get(id) ?? null }]));
  };

// ── Issues (`GET /v1/dashboards/work-items`) ──────────────────────────────────────────────────

export interface WorkItemsQuery {
  readonly scope: "mine" | "team";
  /** Tipo de issue; `""` = «Sin tipo»; ausente = todos. */
  readonly type: string | undefined;
  readonly projectId: string | undefined;
  readonly from: Period;
  readonly to: Period;
}

export interface WorkItemRow extends UnitAnnotation {
  readonly id: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly type: string | null;
  readonly projectId: string | null;
  readonly state: string;
  readonly delivered: boolean;
  readonly closedAt: Date | null;
  /** Último uso; en «Mías», el de quien mira. */
  readonly lastUseAt: Date;
  /** Parte de quien mira, en «Mías» (D180); nula en «Todo el equipo». */
  readonly myCostEur: Decimal | null;
  readonly sessions: number;
  readonly highContextSessions: number;
  readonly persons: readonly UnitPerson[];
  /** Sesiones dentro del calendario (de quien mira, en «Mías»): el trazo de la fila. */
  readonly trace: readonly IssueSession[];
}

export interface WorkItemsList {
  readonly from: Period;
  readonly to: Period;
  readonly today: Day;
  /**
   * Calendario común del trazo: del lunes de la semana del día 1 del periodo a su último día o a
   * hoy, lo que llegue antes.
   */
  readonly calendar: { readonly from: Day; readonly to: Day };
  readonly inProgress: number;
  readonly delivered: number;
  /** Tipos y proyectos del periodo y del ámbito, sin los filtros de tipo y proyecto (la barra). */
  readonly facets: {
    readonly types: readonly (string | null)[];
    readonly projects: readonly { readonly id: string; readonly name: string }[];
  };
  readonly items: readonly WorkItemRow[];
}

export type GetWorkItems = (viewer: Viewer, query: WorkItemsQuery) => Promise<WorkItemsList>;

/** El primer instante de un mes, en Madrid. */
export const periodStart = (p: Period): Date => startOfDay(`${p}-01` as Day);

const personsView = async (
  repository: WorkUnitRepository,
  ids: readonly string[],
  viewer: Viewer,
): Promise<Map<string, UnitPerson[]>> => {
  const byItem = await repository.personsOf(ids);
  const everyone = [...new Set([...byItem.values()].flat())];
  const names = viewer.manager ? await repository.personNames(everyone) : new Map();
  const mine = viewer.manager ? new Map() : await repository.personNames([viewer.personId]);
  return new Map(
    [...byItem].map(([id, persons]) => [
      id,
      persons
        .map((p): UnitPerson => {
          const me = p === viewer.personId;
          if (viewer.manager || me) {
            return { id: p, name: (names.get(p) ?? mine.get(p) ?? null) as string | null, me };
          }
          return { id: null, name: null, me: false };
        })
        .sort((a, b) => Number(b.me) - Number(a.me)),
    ]),
  );
};

/**
 * Issues (09 § Pantallas): las entregadas en el periodo (D99, D179) y las en curso con usos en él;
 * en «Mías», las que tienen usos de quien mira (D180). De más a menos coste.
 */
export const getWorkItems =
  (deps: { repository: WorkUnitRepository; config: WorkUnitsConfig; clock: Clock }): GetWorkItems =>
  async (viewer, query) => {
    const now = deps.clock.now();
    const window = { startsAt: periodStart(query.from), endsAt: periodStart(nextPeriod(query.to)) };
    const all = await deps.repository.workUnits(null);
    const t = deps.config.thresholds;
    const normals = typeNormals(all, { launch: deps.config.launch, now, thresholds: t });
    const scopePerson = query.scope === "mine" ? viewer.personId : null;
    const used = await deps.repository.usedIn(window, scopePerson);
    const myCosts = await deps.repository.personCosts(viewer.personId, null);

    const inPeriod = all.filter((u) => {
      if (scopePerson && !myCosts.has(u.workItemId)) return false;
      const closed = u.closedAt;
      const deliveredIn =
        isDelivered(u, deps.config.launch) &&
        closed !== null &&
        closed >= window.startsAt &&
        closed < window.endsAt;
      return deliveredIn || (u.state === "open" && used.has(u.workItemId));
    });
    const listed = inPeriod.filter(
      (u) =>
        (query.type === undefined || (u.type ?? "") === query.type) &&
        (query.projectId === undefined || u.projectId === query.projectId),
    );
    const ids = listed.map((u) => u.workItemId);
    const today = dayOf(now);
    const lastDay = dayOf(new Date(window.endsAt.getTime() - 1));
    const calendar = { from: mondayOf(`${query.from}-01` as Day), to: minDay(lastDay, today) };
    const traces = await deps.repository.traces(
      ids,
      { startsAt: startOfDay(calendar.from), endsAt: startOfDay(addDays(calendar.to, 1)) },
      scopePerson,
    );
    const projectIds = [
      ...new Set(inPeriod.flatMap((u) => (u.projectId === null ? [] : [u.projectId]))),
    ];
    const projectNames = await deps.repository.projectNames(projectIds);
    const facets = {
      types: [...new Set(inPeriod.map((u) => u.type))].sort((a, b) =>
        a === null ? 1 : b === null ? -1 : a.localeCompare(b, "es"),
      ),
      projects: [...projectNames]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, "es")),
    };
    const annotations = annotateUnits(listed, normals, now, t);
    const lastUse = await deps.repository.lastUseAt(ids, scopePerson);
    const notes = await notesOf(deps.repository, byLastWeek(lastUse), scopePerson, t);
    const persons = await personsView(deps.repository, ids, viewer);

    const items = listed
      .map((u): WorkItemRow => {
        const a = annotations.get(u.workItemId) as Omit<UnitAnnotation, "note">;
        return {
          ...a,
          note: notes.get(u.workItemId) ?? null,
          id: u.workItemId,
          repository: u.repository,
          number: u.number,
          title: u.title,
          type: u.type,
          projectId: u.projectId,
          state: u.state,
          delivered: u.state !== "open",
          closedAt: u.closedAt,
          lastUseAt: lastUse.get(u.workItemId) ?? u.lastUseAt,
          myCostEur: scopePerson ? (myCosts.get(u.workItemId) ?? null) : null,
          sessions: u.sessions,
          highContextSessions: u.highContextSessions,
          persons: persons.get(u.workItemId) ?? [],
          trace: traces.get(u.workItemId) ?? [],
        };
      })
      .sort((a, b) => compareDecimal(b.totalCostEur, a.totalCostEur));
    const delivered = items.filter((i) => i.delivered).length;
    return {
      from: query.from,
      to: query.to,
      today,
      calendar,
      inProgress: items.length - delivered,
      delivered,
      facets,
      items,
    };
  };

// ── Ficha (`GET /v1/work-items/{id}/unit`) ────────────────────────────────────────────────────

export interface FichaSession extends Omit<UnitSession, "personId"> {
  readonly person: UnitPerson;
}

export interface WorkUnitSheet {
  readonly today: Day;
  readonly unit: WorkUnit;
  readonly labels: readonly string[];
  readonly delivered: boolean;
  readonly placement: UnitPlacement | null;
  readonly measures: Record<MeasureKey, Measured>;
  readonly timesNormal: number | null;
  readonly expensive: boolean;
  readonly hours: {
    readonly forgeMinutes: number | null;
    readonly redmineHours: number | null;
    readonly estimatedHours: number | null;
    /** Más de 2× la estimación (11 § 3). */
    readonly overEstimate: boolean;
  };
  readonly milestones: Milestones;
  readonly changeRequests: readonly UnitChangeRequest[];
  readonly sessions: readonly FichaSession[];
  readonly models: readonly ModelShare[];
  readonly persons: readonly UnitPerson[];
  /** Nota de la última semana con usos, de todos (D186). */
  readonly note: Note | null;
}

export type WorkUnitError = { readonly kind: "not_found" };

export type GetWorkUnit = (
  viewer: Viewer,
  workItemId: string,
) => AsyncResult<WorkUnitSheet, WorkUnitError>;

export const getWorkUnit =
  (deps: { repository: WorkUnitRepository; config: WorkUnitsConfig; clock: Clock }): GetWorkUnit =>
  async (viewer, workItemId) => {
    const now = deps.clock.now();
    const t = deps.config.thresholds;
    const all = await deps.repository.workUnits(null);
    const unit = all.find((u) => u.workItemId === workItemId);
    if (!unit) return err({ kind: "not_found" });
    const normals = typeNormals(all, { launch: deps.config.launch, now, thresholds: t });
    const measures = compareUnit(unit, normals, now, t);
    const sessions = await deps.repository.unitSessions(workItemId);
    const persons =
      (await personsView(deps.repository, [workItemId], viewer)).get(workItemId) ?? [];
    const personOf = (id: Id<"Person">): UnitPerson =>
      persons.find((p) => p.id === id) ??
      (id === viewer.personId ? { id, name: null, me: true } : { id: null, name: null, me: false });
    const lastUse = await deps.repository.lastUseAt([workItemId], null);
    const notes = await notesOf(deps.repository, byLastWeek(lastUse), null, t);
    return ok({
      today: dayOf(now),
      unit,
      labels: await deps.repository.labelsOf(workItemId),
      delivered: isDelivered(unit, deps.config.launch),
      placement: await deps.repository.placement(workItemId),
      measures,
      timesNormal: measures.cost.times,
      expensive: measures.cost.red,
      hours: {
        forgeMinutes: unit.forgeMinutes,
        redmineHours: unit.redmineHours,
        estimatedHours: unit.estimatedHours,
        overEstimate: overEstimate(unit, t),
      },
      milestones: milestonesOf(unit),
      changeRequests: await deps.repository.changeRequestsOf(workItemId),
      sessions: sessions.map(({ personId, ...s }) => ({ ...s, person: personOf(personId) })),
      models: await deps.repository.modelMix(workItemId),
      persons,
      note: notes.get(workItemId) ?? null,
    });
  };
