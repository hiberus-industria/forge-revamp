import { createHash } from "node:crypto";
import {
  type AsyncResult,
  addDays,
  type Clock,
  type Day,
  type Decimal,
  dayOf,
  daysBetween,
  err,
  ok,
  type Period,
  startOfDay,
  type WorkCalendar,
  type WorkDayKind,
} from "../../../shared/kernel/index.ts";
import type {
  AttributionCommands,
  ChargeCodeSource,
  ResolveNowQuery,
  StoredAttribution,
  Target,
  WorkItemSource,
} from "../../attribution/index.ts";
import type { CatalogDirectory, ChargeCodeLabel, WorkItemLabel } from "../../catalog/index.ts";
import type { UsageRecord } from "../../usage/index.ts";
import type { EventCosts } from "../../valuation/index.ts";
import {
  chargeCodeOfKey,
  type DayUse,
  type GroupUses,
  isLate,
  isResolved,
  type LineOrigin,
  lineKeyOf,
  splitDay,
} from "../domain/day-sheet.ts";
import { GAP_MS, suggestDay, type TimedUse } from "../domain/suggested-hours.ts";
import { type DayExportStatus, dayExportStatus } from "../domain/time-entry-export.ts";
import type {
  DaySnapshot,
  ExportErrorKind,
  ExportRepository,
  ExportStatus,
  LineId,
  PersonId,
  StoredDay,
  StoredExport,
  StoredLine,
  TimesheetRepository,
} from "./ports.ts";

type UsageEventId = UsageRecord["id"];

export interface TimesheetDeps {
  readonly repository: TimesheetRepository;
  readonly usage: {
    between(personId: PersonId, from: Date, to: Date): Promise<UsageRecord[]>;
    activeDays(
      personId: PersonId,
      from: Day,
      to: Day,
    ): Promise<{ readonly day: Day; readonly uses: number }[]>;
  };
  readonly attribution: Pick<
    AttributionCommands,
    "assign" | "unassign" | "confirmDay" | "reopenDay" | "attributionsFor" | "resolveNow"
  >;
  /** Huella de la imputación de un día (la de `attribution`, que la vuelve a calcular al confirmar). */
  readonly fingerprint: (
    ids: readonly UsageEventId[],
    current: ReadonlyMap<UsageEventId, StoredAttribution>,
  ) => string;
  readonly catalog: CatalogDirectory;
  readonly costs: EventCosts;
  readonly periods: { closedPeriods(): Promise<ReadonlySet<Period>> };
  readonly calendar: WorkCalendar;
  readonly clock: Clock;
  /** Ejecuta `fn` con el bloqueo exclusivo de `key` (una orden de «Horas» por persona-día, F034). */
  readonly lock: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
  /** Envíos al gestor del día (D160). */
  readonly exports: Pick<ExportRepository, "rows" | "dayExports" | "rejectedDays">;
  /** Tras confirmar: encola el envío del día (`timesheets.export`). Reabrir no envía nada (F036). */
  readonly confirmed: (personId: PersonId, day: Day) => void;
}

export type TimesheetError =
  /** El día cambió desde que la persona lo leyó (otra versión, F034). */
  | { readonly kind: "stale" }
  /** Día confirmado: hay que reabrirlo antes (F037). */
  | { readonly kind: "day_confirmed" }
  | { readonly kind: "period_closed" }
  /** Quedan usos «Sin tarea»: no se puede confirmar. */
  | { readonly kind: "unresolved"; readonly count: number }
  | { readonly kind: "not_found" }
  /** La issue no existe o la tarea no admite imputación. */
  | { readonly kind: "unknown_target" }
  /** Un día sin usos no se confirma. */
  | { readonly kind: "empty_day" }
  | { readonly kind: "future_day" };

/** Una procedencia de una línea, con sus etiquetas. */
export interface OriginView extends Omit<LineOrigin, "workItemId"> {
  readonly workItem: WorkItemLabel | null;
}

/** Cómo va el envío al gestor de una línea (D160). */
export interface LineExport {
  readonly status: ExportStatus;
  readonly errorKind: ExportErrorKind | null;
  readonly error: string | null;
  readonly sentAt: Date | null;
}

export interface LineView {
  readonly id: LineId;
  readonly chargeCode: ChargeCodeLabel | null;
  readonly minutesSuggested: number;
  readonly minutesFinal: number | null;
  /** Los editados o, si no, los sugeridos: lo que se confirma. */
  readonly minutes: number;
  readonly uses: number;
  readonly costEur: Decimal | null;
  readonly origins: readonly OriginView[];
  /** Nulo si el día nunca se confirmó con esta tarea. */
  readonly export: LineExport | null;
}

export interface GroupView extends Omit<GroupUses, "workItemIds"> {
  readonly workItems: readonly WorkItemLabel[];
}

export interface DayView {
  readonly day: Day;
  readonly status: "open" | "confirmed";
  readonly confirmedAt: Date | null;
  readonly periodClosed: boolean;
  /** Versión del día: se devuelve al confirmar o editar minutos (F034). */
  readonly version: string;
  readonly uses: number;
  readonly lines: readonly LineView[];
  readonly unassigned: { readonly uses: number; readonly groups: readonly GroupView[] };
  /**
   * Envío del día al gestor: `failed` si el gestor rechazó algo, `retrying` si solo hay fallos
   * pasajeros, `pending` si queda algo por enviar, `sent` si todo está enviado y `none` si nunca se
   * confirmó (D160).
   */
  readonly export: "none" | DayExportStatus;
  /** Usos que llegaron después de confirmar: no cambian las horas confirmadas (05). */
  readonly newSinceConfirm: { readonly uses: number; readonly unresolved: number };
  /** Aviso de jornada (05 § Horas sugeridas, D84, D108). */
  readonly workday: {
    readonly kind: WorkDayKind;
    readonly hours: number;
    /** Horas de la persona en el gestor ese día, sin las entradas de Forge (F039). */
    readonly trackerHours: number;
    readonly linesMinutes: number;
    /** Jornada − (líneas + gestor); negativo: se pasa. */
    readonly remainingMinutes: number;
  };
}

export interface DaySummary {
  readonly day: Day;
  /** `empty`: sin usos ese día. */
  readonly status: "open" | "confirmed" | "empty";
  readonly uses: number;
  readonly unresolved: number;
  readonly minutes: number;
  readonly workHours: number;
  /** Envío del día confirmado a Redmine (D160); `none` si nunca se confirmó. */
  readonly export: "none" | DayExportStatus;
}

/** Lo pendiente de «Horas» de una persona (menú y Tu trabajo, D167). */
export interface PendingDays {
  /** Días pasados con actividad sin confirmar, del más antiguo al más reciente, con sus minutos. */
  readonly unconfirmed: readonly { readonly day: Day; readonly minutes: number }[];
  /** Días confirmados con algún envío rechazado. */
  readonly rejected: readonly Day[];
}

export type AssignTargetView =
  | ({ readonly kind: "charge_code" } & ChargeCodeLabel)
  | ({ readonly kind: "work_item"; readonly chargeCode: ChargeCodeLabel | null } & WorkItemLabel);

export interface AssignTargets {
  /** Lo usado en los últimos días, lo más reciente primero (solo sin búsqueda). */
  readonly recent: readonly AssignTargetView[];
  /** Tareas abiertas asignadas a la persona en el gestor (solo sin búsqueda). */
  readonly assigned: readonly AssignTargetView[];
  /** Resultado de la búsqueda (solo con búsqueda). */
  readonly results: readonly AssignTargetView[];
}

/** Qué usos: unos concretos, un grupo «Sin tarea» o (para deshacer) los asignados a mano de una línea. */
export type UseSelection =
  | { readonly usageEventIds: readonly string[] }
  | { readonly groupKey: string }
  | { readonly lineId: string };

/** Días con imputación que «Horas» lee para recientes. */
const RECENT_DAYS = 14;
const RECENT_LIMIT = 10;
const TARGET_LIMIT = 20;

const opLockKey = (personId: string, day: Day): string => `timesheet|${personId}|${day}`;

const linesFingerprint = (lines: readonly StoredLine[]): string => {
  const hash = createHash("sha256");
  for (const l of [...lines].sort((a, b) => a.chargeCodeId.localeCompare(b.chargeCodeId))) {
    hash.update(`${l.id}:${l.chargeCodeId}:${l.minutesSuggested}:${l.minutesFinal ?? ""};`);
  }
  return hash.digest("hex").slice(0, 16);
};

const periodOfDay = (day: Day): Period => day.slice(0, 7) as Period;

const lineExport = (e: StoredExport | undefined): LineExport | null =>
  e ? { status: e.status, errorKind: e.errorKind, error: e.error, sentAt: e.sentAt } : null;

export const timesheets = (deps: TimesheetDeps) => {
  const { repository, attribution, catalog, calendar, clock } = deps;
  const today = (): Day => dayOf(clock.now());

  /** Usos del día con su imputación y coste, y los instantes de la media hora de antes y después. */
  const loadUses = async (personId: PersonId, day: Day) => {
    const start = startOfDay(day);
    const end = startOfDay(addDays(day, 1));
    const around = await deps.usage.between(
      personId,
      new Date(start.getTime() - GAP_MS),
      new Date(end.getTime() + GAP_MS),
    );
    const records = around.filter((r) => r.occurredAt >= start && r.occurredAt < end);
    const ids = records.map((r) => r.id);
    const current = await attribution.attributionsFor(ids);
    const costs = await deps.costs(ids);
    const uses: DayUse[] = records.map((r) => {
      const a = current.get(r.id);
      return {
        id: r.id,
        at: r.occurredAt,
        toolKind: r.toolKind,
        repository: r.ctxRepo,
        branch: r.ctxBranch,
        path: r.ctxPath,
        attribution: a
          ? {
              status: a.resolution.status,
              source: a.resolution.source,
              chargeCodeId: a.resolution.chargeCodeId,
              workItemId: a.resolution.workItemId,
              workItemSource: a.resolution.workItemSource,
              frozenAt: a.frozenAt,
            }
          : null,
        costEur: costs.get(r.id) ?? null,
      };
    });
    const neighbors = around.filter((r) => r.occurredAt < start || r.occurredAt >= end);
    return {
      start,
      end,
      uses,
      neighbors: neighbors.map((r) => r.occurredAt),
      fingerprint: deps.fingerprint(ids, current),
    };
  };

  const snapshotOf = (loaded: Awaited<ReturnType<typeof loadUses>>): DaySnapshot => {
    const timed: TimedUse[] = [
      ...loaded.uses.map((u) => ({ at: u.at, line: lineKeyOf(u) })),
      ...loaded.neighbors.map((at) => ({ at, line: null })),
    ];
    const suggested = suggestDay(timed, loaded.start, loaded.end);
    const counts = new Map<string, number>();
    for (const u of loaded.uses) {
      const key = lineKeyOf(u);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const lines = [...counts].flatMap(([key, uses]) => {
      const chargeCodeId = chargeCodeOfKey(key);
      return chargeCodeId
        ? [
            {
              chargeCodeId,
              minutesSuggested: suggested.minutes.get(key) ?? 0,
              uses,
              windows: suggested.windows.get(key) ?? [],
            },
          ]
        : [];
    });
    return {
      uses: loaded.uses.length,
      unresolved: loaded.uses.filter((u) => !isResolved(u)).length,
      lines,
    };
  };

  /** Rehace las líneas de un día abierto (los confirmados no se tocan). */
  const refreshDay = async (personId: PersonId, day: Day): Promise<void> => {
    await repository.refresh(
      personId,
      day,
      async () => snapshotOf(await loadUses(personId, day)),
      clock.now(),
    );
  };

  /** Lo guardado no cuadra con los usos: falta la pasada de un cambio (o nunca se hizo). */
  const outdated = (
    stored: { day: StoredDay | null; lines: StoredLine[] },
    snapshot: DaySnapshot,
  ): boolean => {
    if (!stored.day) return snapshot.uses > 0;
    if (stored.day.status === "confirmed") return false;
    if (stored.day.uses !== snapshot.uses || stored.day.unresolved !== snapshot.unresolved) {
      return true;
    }
    const byCode = new Map(stored.lines.map((l) => [l.chargeCodeId, l]));
    return (
      byCode.size !== snapshot.lines.length ||
      snapshot.lines.some(
        (l) =>
          byCode.get(l.chargeCodeId)?.uses !== l.uses ||
          byCode.get(l.chargeCodeId)?.minutesSuggested !== l.minutesSuggested,
      )
    );
  };

  const view = async (personId: PersonId, day: Day): Promise<DayView> => {
    let loaded = await loadUses(personId, day);
    let stored = await repository.day(personId, day);
    if (outdated(stored, snapshotOf(loaded))) {
      await refreshDay(personId, day);
      [loaded, stored] = await Promise.all([
        loadUses(personId, day),
        repository.day(personId, day),
      ]);
    }
    const confirmedAt = stored.day?.status === "confirmed" ? stored.day.confirmedAt : null;
    const late = loaded.uses.filter((u) => isLate(u, confirmedAt));
    const counted = loaded.uses.filter((u) => !isLate(u, confirmedAt));
    const split = splitDay(counted);

    const chargeCodeIds = new Set([
      ...stored.lines.map((l) => l.chargeCodeId),
      ...split.lines.map((l) => l.chargeCodeId),
    ]);
    const workItemIds = new Set([
      ...split.lines.flatMap((l) => l.origins.flatMap((o) => (o.workItemId ? [o.workItemId] : []))),
      ...split.groups.flatMap((g) => g.workItemIds),
    ]);
    const [codeLabels, itemLabels] = await Promise.all([
      catalog.chargeCodeLabels([...chargeCodeIds] as never[]),
      catalog.workItemLabels([...workItemIds] as never[]),
    ]);
    const codeLabel = (id: string) => codeLabels.get(id as never) ?? null;
    const itemLabel = (id: string | null) => (id ? (itemLabels.get(id as never) ?? null) : null);

    const usesByCode = new Map(split.lines.map((l) => [l.chargeCodeId, l]));
    const exports = await deps.exports.rows(personId, day);
    const exportByCode = new Map(exports.map((e) => [e.chargeCodeId, e]));
    const lines: LineView[] = stored.lines
      .map((l) => {
        const live = usesByCode.get(l.chargeCodeId);
        return {
          id: l.id,
          chargeCode: codeLabel(l.chargeCodeId),
          minutesSuggested: l.minutesSuggested,
          minutesFinal: l.minutesFinal,
          minutes: l.minutesFinal ?? l.minutesSuggested,
          uses: live?.uses ?? l.uses,
          costEur: live?.costEur ?? null,
          origins: (live?.origins ?? []).map(({ workItemId, ...o }) => ({
            ...o,
            workItem: itemLabel(workItemId),
          })),
          export: lineExport(exportByCode.get(l.chargeCodeId)),
        };
      })
      .sort((a, b) => b.minutes - a.minutes || b.uses - a.uses);
    const groups: GroupView[] = split.groups.map(({ workItemIds: ids, ...g }) => ({
      ...g,
      workItems: ids.flatMap((id) => {
        const label = itemLabel(id);
        return label ? [label] : [];
      }),
    }));
    const linesMinutes = lines.reduce((sum, l) => sum + l.minutes, 0);
    const hours = calendar.hoursOn(day);
    // Las entradas de Forge ya son las líneas: no cuentan dos veces (F039).
    const trackerHours = await catalog.trackerHours(
      personId,
      day,
      exports.flatMap((e) => (e.externalId ? [e.externalId] : [])),
    );
    const live = exports.filter((e) => e.status !== "deleted");
    const closed = await deps.periods.closedPeriods();
    return {
      day,
      status: stored.day?.status ?? "open",
      confirmedAt,
      periodClosed: closed.has(periodOfDay(day)),
      version: `${loaded.fingerprint}.${linesFingerprint(stored.lines)}`,
      uses: loaded.uses.length,
      lines,
      unassigned: { uses: groups.reduce((sum, g) => sum + g.uses, 0), groups },
      export:
        live.length === 0
          ? "none"
          : dayExportStatus({
              rejected: live.some((e) => e.errorKind === "rejected"),
              transient: live.some((e) => e.errorKind === "transient"),
              pending: live.some((e) => e.status === "pending"),
            }),
      newSinceConfirm: {
        uses: late.length,
        unresolved: late.filter((u) => !isResolved(u)).length,
      },
      workday: {
        kind: calendar.kindOf(day),
        hours,
        trackerHours,
        linesMinutes,
        remainingMinutes: Math.round(hours * 60 - linesMinutes - trackerHours * 60),
      },
    };
  };

  /** Una orden sobre un día: de una en una por persona-día, y con el mes abierto. */
  const command = async <T>(
    personId: PersonId,
    day: Day,
    fn: (current: DayView) => AsyncResult<T, TimesheetError>,
  ): AsyncResult<T, TimesheetError> =>
    deps.lock(opLockKey(personId, day), async () => {
      if (day > today()) return err({ kind: "future_day" });
      const current = await view(personId, day);
      if (current.periodClosed) return err({ kind: "period_closed" });
      return fn(current);
    });

  /** Los usos elegidos, todos de este día. */
  const selectUses = (
    current: DayView,
    selection: UseSelection,
    dayIds: ReadonlySet<string>,
  ): string[] | null => {
    if ("groupKey" in selection) {
      const group = current.unassigned.groups.find((g) => g.key === selection.groupKey);
      return group ? [...group.usageEventIds] : null;
    }
    if ("lineId" in selection) {
      const line = current.lines.find((l) => l.id === selection.lineId);
      return line ? line.origins.flatMap((o) => o.manualUsageEventIds) : null;
    }
    const ids = [...new Set(selection.usageEventIds)];
    return ids.length > 0 && ids.every((id) => dayIds.has(id)) ? ids : null;
  };

  const dayUseIds = async (personId: PersonId, day: Day): Promise<Set<string>> =>
    new Set((await loadUses(personId, day)).uses.map((u) => u.id));

  const targetView = async (
    codes: readonly ChargeCodeLabel[],
    items: readonly WorkItemLabel[],
  ): Promise<{ codes: AssignTargetView[]; items: AssignTargetView[] }> => {
    const itemCodes = await catalog.chargeCodeLabels(
      items.flatMap((i) => (i.chargeCodeId ? [i.chargeCodeId] : [])),
    );
    return {
      codes: codes.map((c) => ({ kind: "charge_code" as const, ...c })),
      items: items.map((i) => ({
        kind: "work_item" as const,
        ...i,
        chargeCode: i.chargeCodeId ? (itemCodes.get(i.chargeCodeId) ?? null) : null,
      })),
    };
  };

  const pending = async (personId: PersonId): Promise<PendingDays> => {
    const closed = await deps.periods.closedPeriods();
    const open = (day: Day) => !closed.has(periodOfDay(day));
    const rejected = (await deps.exports.rejectedDays(personId)).filter(open);
    const yesterday = addDays(today(), -1);
    const from = `${periodOfDay(addDays(`${periodOfDay(today())}-01` as Day, -1))}-01` as Day;
    if (yesterday < from) return { unconfirmed: [], rejected };
    const active = await deps.usage.activeDays(personId, from, yesterday);
    let stored = await repository.days(personId, from, yesterday);
    // Un día sin líneas guardadas (o con usos nuevos) se rehace para tener sus minutos, como en `list`.
    const stale = active.filter((d) => {
      const s = stored.get(d.day);
      return open(d.day) && (!s || (s.status === "open" && s.uses !== d.uses));
    });
    if (stale.length > 0) {
      for (const d of stale) await refreshDay(personId, d.day);
      stored = await repository.days(personId, from, yesterday);
    }
    const unconfirmed = active
      .filter((d) => stored.get(d.day)?.status !== "confirmed" && open(d.day))
      .map((d) => ({ day: d.day, minutes: stored.get(d.day)?.minutes ?? 0 }))
      .sort((a, b) => (a.day < b.day ? -1 : 1));
    return { unconfirmed, rejected };
  };

  return {
    /** El día de una persona (`GET /me/timesheets/{date}`). */
    view,
    /** Rehace las líneas de los días cuya imputación cambió (lo llama attribution). */
    async refreshDays(days: readonly { personId: PersonId; day: Day }[]): Promise<void> {
      for (const d of days) await refreshDay(d.personId, d.day);
    },

    /** Estado de cada día del rango (`GET /me/timesheets?from&to`). */
    async list(personId: PersonId, from: Day, to: Day): Promise<DaySummary[]> {
      const active = new Map(
        (await deps.usage.activeDays(personId, from, to)).map((d) => [d.day, d.uses]),
      );
      let stored = await repository.days(personId, from, to);
      const missing = [...active.keys()].filter((d) => {
        const s = stored.get(d);
        return !s || (s.status === "open" && s.uses !== active.get(d));
      });
      if (missing.length > 0) {
        for (const d of missing) await refreshDay(personId, d);
        stored = await repository.days(personId, from, to);
      }
      const exports = await deps.exports.dayExports(personId, from, to);
      return daysBetween(from, to).map((day) => {
        const s = stored.get(day);
        const uses = active.get(day) ?? 0;
        return {
          export: s?.status === "confirmed" ? (exports.get(day) ?? "none") : "none",
          day,
          status: s?.status === "confirmed" ? "confirmed" : uses > 0 ? "open" : "empty",
          uses,
          unresolved: s?.status === "confirmed" ? 0 : (s?.unresolved ?? 0),
          minutes: s?.minutes ?? 0,
          workHours: calendar.hoursOn(day),
        };
      });
    },

    /**
     * Días pasados con actividad sin confirmar (contador del menú, 05 § Recordatorio): desde el
     * día 1 del mes anterior hasta ayer, sin los meses cerrados.
     */
    async unconfirmedDays(personId: PersonId): Promise<number> {
      const { unconfirmed, rejected } = await pending(personId);
      return new Set([...unconfirmed.map((d) => d.day), ...rejected]).size;
    },

    /**
     * Lo pendiente de «Horas»: días pasados con actividad sin confirmar (desde el día 1 del mes
     * anterior hasta ayer) y días confirmados con un envío rechazado (D167), sin los meses cerrados.
     */
    pending,

    /** Confirmar (D70): exige la versión que vio la persona y que no quede nada «Sin tarea». */
    confirm: (personId: PersonId, day: Day, expected: string) =>
      command(personId, day, async (current): AsyncResult<DayView, TimesheetError> => {
        if (current.status === "confirmed") return ok(current);
        if (current.uses === 0) return err({ kind: "empty_day" });
        if (current.version !== expected) return err({ kind: "stale" });
        const [attributionVersion] = expected.split(".");
        const r = await attribution.confirmDay(personId, day, {
          ...(attributionVersion ? { expected: attributionVersion } : {}),
          within: (tx, at) => repository.markConfirmed(tx, personId, day, at),
        });
        if (!r.ok) return err(r.error);
        deps.confirmed(personId, day);
        return ok(await view(personId, day));
      }),

    /** Reabrir (mes abierto): descongela y recalcula; los minutos editados se conservan (F037). */
    reopen: (personId: PersonId, day: Day) =>
      command(personId, day, async (current): AsyncResult<DayView, TimesheetError> => {
        if (current.status === "open") return ok(current);
        const r = await attribution.reopenDay(personId, day, {
          within: (tx, at) => repository.markOpen(tx, personId, day, at),
        });
        if (!r.ok) return err(r.error);
        return ok(await view(personId, day));
      }),

    /** Minutos de una línea (D71): múltiplo de 15; `null` vuelve a los sugeridos. */
    setMinutes: (
      personId: PersonId,
      day: Day,
      lineId: string,
      minutes: number | null,
      expected: string,
    ) =>
      command(personId, day, async (current): AsyncResult<DayView, TimesheetError> => {
        if (current.status === "confirmed") return err({ kind: "day_confirmed" });
        if (current.version !== expected) return err({ kind: "stale" });
        if (!(await repository.setMinutes(personId, day, lineId as LineId, minutes))) {
          return err({ kind: "not_found" });
        }
        return ok(await view(personId, day));
      }),

    /** Asignar usos del día a una tarea o issue (05 § Asignar, D85: no se recuerda para otros días). */
    assign: (personId: PersonId, day: Day, selection: UseSelection, target: Target) =>
      command(personId, day, async (current): AsyncResult<DayView, TimesheetError> => {
        if (current.status === "confirmed") return err({ kind: "day_confirmed" });
        const ids = selectUses(current, selection, await dayUseIds(personId, day));
        if (!ids || ids.length === 0) return err({ kind: "not_found" });
        const r = await attribution.assign(personId, ids as UsageEventId[], target);
        if (!r.ok) return err(r.error);
        return ok(await view(personId, day));
      }),

    /** Deshacer una asignación manual (F072): los usos vuelven a su rama o a «Sin tarea». */
    unassign: (personId: PersonId, day: Day, selection: UseSelection) =>
      command(personId, day, async (current): AsyncResult<DayView, TimesheetError> => {
        if (current.status === "confirmed") return err({ kind: "day_confirmed" });
        const ids = selectUses(current, selection, await dayUseIds(personId, day));
        if (!ids) return err({ kind: "not_found" });
        if (ids.length > 0) {
          const r = await attribution.unassign(personId, ids as UsageEventId[]);
          if (!r.ok) return err(r.error);
        }
        return ok(await view(personId, day));
      }),

    /** Selector de «Asignar» (`GET /me/assign-targets?q`). */
    async assignTargets(personId: PersonId, query: string): Promise<AssignTargets> {
      if (query.trim() !== "") {
        const found = await catalog.searchTargets(personId, query, TARGET_LIMIT);
        const v = await targetView(found.chargeCodes, found.workItems);
        return { recent: [], assigned: [], results: [...v.codes, ...v.items] };
      }
      const now = clock.now();
      const records = await deps.usage.between(
        personId,
        new Date(now.getTime() - RECENT_DAYS * 86_400_000),
        now,
      );
      const current = await attribution.attributionsFor(records.map((r) => r.id));
      // Lo más reciente primero: el uso más nuevo de cada tarea o issue.
      const recent: { kind: "charge_code" | "work_item"; id: string }[] = [];
      const seen = new Set<string>();
      for (const r of [...records].reverse()) {
        const a = current.get(r.id)?.resolution;
        for (const t of [
          a?.workItemId ? { kind: "work_item" as const, id: a.workItemId } : null,
          a?.chargeCodeId ? { kind: "charge_code" as const, id: a.chargeCodeId } : null,
        ]) {
          if (!t || seen.has(t.id)) continue;
          seen.add(t.id);
          recent.push(t);
        }
      }
      const codes = await catalog.chargeCodeLabels(
        recent.flatMap((t) => (t.kind === "charge_code" ? [t.id as never] : [])),
      );
      const items = await catalog.workItemLabels(
        recent.flatMap((t) => (t.kind === "work_item" ? [t.id as never] : [])),
      );
      const v = await targetView(
        [...codes.values()].filter((c) => c.usable),
        [...items.values()],
      );
      const byId = new Map([...v.codes, ...v.items].map((t) => [t.id as string, t]));
      const recentViews = recent
        .flatMap((t) => {
          const found = byId.get(t.id);
          return found ? [found] : [];
        })
        .slice(0, RECENT_LIMIT);
      const assigned = (await catalog.assignedChargeCodes(personId, TARGET_LIMIT))
        .filter((c) => !seen.has(c.id))
        .map((c) => ({ kind: "charge_code" as const, ...c }));
      return { recent: recentViews, assigned, results: [] };
    },

    /**
     * Dónde se imputaría ahora un uso en ese repo y rama, con sus etiquetas (05 § Contexto para
     * statusline): la tarea resuelta y su issue, o «sin tarea» con la issue de la rama si la hay.
     */
    async currentTarget(personId: PersonId, query: ResolveNowQuery): Promise<CurrentTarget> {
      const r = await attribution.resolveNow(personId, query);
      const code = r.chargeCodeId
        ? ((await catalog.chargeCodeLabels([r.chargeCodeId])).get(r.chargeCodeId) ?? null)
        : null;
      const item = r.workItemId
        ? ((await catalog.workItemLabels([r.workItemId])).get(r.workItemId) ?? null)
        : null;
      return {
        status: code ? r.status : "unresolved",
        source: code ? r.source : null,
        chargeCode: code,
        workItem: item,
        workItemSource: item ? r.workItemSource : null,
      };
    },
  };
};

/** `currentTarget`: la tarea y la issue de un uso hecho ahora, con sus etiquetas. */
export interface CurrentTarget {
  readonly status: "resolved" | "unresolved";
  readonly source: ChargeCodeSource | null;
  readonly chargeCode: ChargeCodeLabel | null;
  readonly workItem: WorkItemLabel | null;
  readonly workItemSource: WorkItemSource | null;
}

export type Timesheets = ReturnType<typeof timesheets>;
