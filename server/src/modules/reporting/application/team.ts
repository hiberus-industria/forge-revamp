// `GET /v1/dashboards/team` (09 § Dashboards, D91): Equipo. Todos ven el agregado; las comparaciones
// entre personas y sus nombres, solo los managers (D92): al resto no se le calculan ni se le envían.
import {
  type Clock,
  type Day,
  type Decimal,
  dayOf,
  nextPeriod,
  type Period,
} from "../../../shared/kernel/index.ts";
import { comparableRange, monthsOf, type PeriodRange } from "../domain/projects.ts";
import type { ReadingThresholds } from "../domain/reading-rules.ts";
import {
  deliveredIn,
  type Finding,
  type TeamFilters,
  type TeamPerson,
  type TeamSummary,
  type TeamType,
  teamFacets,
  teamSummary,
} from "../domain/team.ts";
import type { IssueSession } from "../domain/week-issues.ts";
import { measuresOf } from "../domain/work-units.ts";
import type { TeamRepository, WorkUnitRepository } from "./ports.ts";
import { type Milestones, milestonesOf, periodStart, type Viewer } from "./work-units.ts";

/** Una issue típica con su trazo (11 § 5.3), sin personas (D92). */
export interface TypicalIssue {
  readonly id: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly costEur: Decimal;
  /** Nulas sin PR mergeada (D99). */
  readonly durationDays: number | null;
  readonly reviewRounds: number | null;
  readonly sessions: readonly IssueSession[];
  readonly milestones: Milestones;
  readonly ciRedAt: Date | null;
}

export interface NamedPerson extends TeamPerson {
  readonly name: string;
}

interface Named {
  readonly id: string;
  readonly name: string;
}

export interface TeamDashboard {
  readonly range: PeriodRange;
  readonly today: Day;
  /** `closed`: todos los meses cerrados, cifras definitivas. */
  readonly status: "open" | "closed";
  /** El periodo con el que se compara; nulo si empezó antes del lanzamiento (D201). */
  readonly previous: PeriodRange | null;
  readonly minSample: number;
  readonly delivered: number;
  readonly facets: {
    readonly clients: readonly Named[];
    readonly toolKinds: readonly string[];
    /** Solo para managers (D92); nulo para el resto. */
    readonly persons: readonly Named[] | null;
  };
  readonly findings: readonly Finding[];
  readonly types: readonly TeamType[];
  readonly tools: TeamSummary["tools"];
  /** Los trazos de los grupos del titular y de cada tipo con referencia, por issue. */
  readonly typical: ReadonlyMap<string, TypicalIssue>;
  /** Solo para managers (D92); nulo para el resto. */
  readonly persons: { readonly type: string; readonly rows: readonly NamedPerson[] } | null;
}

export type GetTeamDashboard = (
  viewer: Viewer,
  query: { readonly range: PeriodRange; readonly filters: TeamFilters },
) => Promise<TeamDashboard>;

const byName = (a: Pick<Named, "name">, b: Pick<Named, "name">): number =>
  a.name.localeCompare(b.name, "es");

export const getTeamDashboard =
  (deps: {
    units: WorkUnitRepository;
    team: TeamRepository;
    closedPeriods: () => Promise<ReadonlySet<Period>>;
    /** Fecha de lanzamiento: qué cuenta como entregada (D179) y con qué se compara (D201). */
    launch: Date | null;
    /** Tipo de issue de la tabla por persona (11 § 5.4). */
    personType: string;
    thresholds: ReadingThresholds;
    clock: Clock;
  }): GetTeamDashboard =>
  async (viewer, { range, filters }) => {
    const now = deps.clock.now();
    const previous = comparableRange(range, deps.launch);
    const [closed, units] = await Promise.all([deps.closedPeriods(), deps.units.workUnits(null)]);
    const wanted = deliveredIn(
      units,
      { from: previous?.from ?? range.from, to: range.to },
      deps.launch,
    );
    const ids = wanted.map((u) => u.workItemId);
    const window = {
      startsAt: periodStart(range.from),
      endsAt: periodStart(nextPeriod(range.to)),
    };
    const [uses, sessions, changeRequests, activePersonIds] = await Promise.all([
      deps.team.uses(ids),
      deps.team.sessions(ids),
      deps.team.changeRequests(ids),
      viewer.manager ? deps.team.personsWithUse(window, filters) : [],
    ]);
    const input = {
      units: wanted,
      uses,
      sessions,
      changeRequests,
      launch: deps.launch,
      now,
      thresholds: deps.thresholds,
    };
    const summary = teamSummary({
      ...input,
      range,
      previous,
      // Quien no es manager no filtra por persona (el adaptador ya responde 403) ni recibe la tabla.
      filters: viewer.manager ? filters : { ...filters, personId: null },
      personType: viewer.manager ? deps.personType : null,
      activePersonIds,
    });

    const facets = teamFacets(input, range);
    const personIds = viewer.manager
      ? [...new Set([...facets.personIds, ...summary.persons.map((p) => p.personId)])]
      : [];
    const [headline] = summary.findings;
    const typicalIds = [
      ...new Set(
        [
          headline?.group.typicalId,
          headline?.rest.typicalId,
          ...summary.types.map((t) => t.typicalId),
        ].filter((id): id is string => typeof id === "string"),
      ),
    ];
    const [clientNames, personNames, traces, ...prs] = await Promise.all([
      deps.team.clientNames(facets.clientIds),
      deps.units.personNames(personIds),
      deps.units.traces(typicalIds, { startsAt: new Date(0), endsAt: now }, null),
      ...typicalIds.map((id) => deps.units.changeRequestsOf(id)),
    ]);
    const personName = (id: string) => personNames.get(id) ?? "Persona desconocida";
    const typical = new Map(
      typicalIds.flatMap((id, i): [string, TypicalIssue][] => {
        const unit = wanted.find((u) => u.workItemId === id);
        if (!unit) return [];
        const { durationDays, reviewRounds } = measuresOf(unit, now);
        const red = (prs[i] ?? []).flatMap((cr) => (cr.ciRedAt ? [cr.ciRedAt.getTime()] : []));
        return [
          [
            id,
            {
              id,
              repository: unit.repository,
              number: unit.number,
              title: unit.title,
              costEur: unit.costEur,
              durationDays,
              reviewRounds,
              sessions: traces.get(id) ?? [],
              milestones: milestonesOf(unit),
              ciRedAt: red.length > 0 ? new Date(Math.min(...red)) : null,
            },
          ],
        ];
      }),
    );

    return {
      range,
      today: dayOf(now),
      status: monthsOf(range).every((p) => closed.has(p)) ? "closed" : "open",
      previous,
      minSample: deps.thresholds.minSample,
      delivered: summary.delivered,
      facets: {
        clients: [...clientNames].map(([id, name]) => ({ id, name })).sort(byName),
        toolKinds: facets.toolKinds,
        persons: viewer.manager
          ? facets.personIds.map((id) => ({ id, name: personName(id) })).sort(byName)
          : null,
      },
      findings: summary.findings,
      types: summary.types,
      tools: summary.tools,
      typical,
      persons: viewer.manager
        ? {
            type: deps.personType,
            rows: summary.persons.map((p) => ({ ...p, name: personName(p.personId) })).sort(byName),
          }
        : null,
    };
  };
