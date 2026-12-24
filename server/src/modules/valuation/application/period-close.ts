// Cierre de mes (06 § Cierre de periodo; D21, D50, D55, D103, D104, D192–D196): lista de meses,
// checklist, cerrar (snapshot + ajustes de meses anteriores) y reabrir.
import type { AuditRecorder } from "../../../shared/audit/index.ts";
import type { Database, Transaction } from "../../../shared/db/client.ts";
import {
  type AsyncResult,
  type Clock,
  comparePeriods,
  type Day,
  err,
  type Id,
  isPeriodBeforeLaunch,
  isZero,
  nextPeriod,
  ok,
  type Period,
  periodOf,
  startOfDay,
  type WorkCalendar,
} from "../../../shared/kernel/index.ts";
import type { PeriodState } from "../../periods/index.ts";
import {
  adjustmentRows,
  type CloseContext,
  type CloseError,
  canClose,
  canReopen,
  firstClosable,
  type ReopenError,
  type SnapshotAmounts,
  type SnapshotRow,
  totalOf,
} from "../domain/period-close.ts";

type Executor = Database | Transaction;
type PersonId = Id<"Person">;

export interface CloseBlockers {
  /** Alias por decidir con usos del mes (D140): impiden cerrar. */
  readonly undecidedModels: number;
  /** Usos del mes sin valorar, por cualquier motivo (D144): impiden cerrar. */
  readonly unvalued: number;
}

export interface UndecidedModel {
  readonly aliasId: string;
  readonly raw: string;
  readonly toolKind: string | null;
  readonly uses: number;
}

/** Días con uso de una persona en el mes, confirmados o no (D62); no bloquean (D50). */
export interface PersonDays {
  readonly personId: string;
  readonly name: string;
  readonly confirmed: readonly Day[];
  readonly unconfirmed: readonly Day[];
}

export interface SubscriptionInfo {
  readonly subscriptionId: string;
  readonly code: string;
  readonly name: string;
  readonly unit: "credits" | "usd";
}

export interface PeriodCloseRepository {
  transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>;
  oldestUsePeriod(): Promise<Period | null>;
  periodsWithUses(): Promise<Period[]>;
  blockers(period: Period, ex?: Executor): Promise<CloseBlockers>;
  undecidedModels(period: Period): Promise<UndecidedModel[]>;
  unvaluedByReason(period: Period): Promise<Record<string, number>>;
  personDays(period: Period): Promise<PersonDays[]>;
  liveRows(period: Period, ex?: Executor): Promise<SnapshotRow[]>;
  snapshotRows(period: Period, version: number, ex?: Executor): Promise<SnapshotRow[]>;
  adjustmentsByPeriod(
    period: Period,
    version: number,
    ex?: Executor,
  ): Promise<{ adjusts: Period; row: SnapshotRow }[]>;
  /** Ajustes de `adjusted` en la última versión de los cierres que no son `excluding` (D194). */
  published(adjusted: Period, excluding: Period, ex?: Executor): Promise<SnapshotRow[]>;
  insertRows(
    tx: Transaction,
    period: Period,
    version: number,
    adjusts: Period | null,
    rows: readonly SnapshotRow[],
  ): Promise<void>;
  /** Horas de Redmine del mes por tarea, congeladas (D195). */
  freezeHours(tx: Transaction, period: Period, version: number): Promise<void>;
  subscriptions(ids: readonly string[]): Promise<SubscriptionInfo[]>;
  personNames(ids: readonly string[]): Promise<Map<string, string>>;
}

/** Lo que necesita del módulo periods (D115). */
export interface PeriodsPort {
  states(): Promise<PeriodState[]>;
  lockForClose(tx: Transaction, period: Period): Promise<PeriodState | null>;
  markClosed(tx: Transaction, period: Period, version: number, by: string, at: Date): Promise<void>;
  markReopened(
    tx: Transaction,
    period: Period,
    by: string,
    reason: string,
    at: Date,
  ): Promise<void>;
}

/**
 * Dispositivo sin conexión, o herramienta sin telemetría o con llamadas que faltan: aviso que no
 * bloquea (D55, D104).
 */
export interface CloseWarning {
  readonly kind: "offline" | "no_telemetry" | "missing_calls";
  readonly personId: string;
  readonly personName: string;
  readonly deviceLabel: string;
  readonly toolKind: string | null;
  readonly since: Date;
}

export interface PeriodSummary {
  readonly period: Period;
  readonly status: "open" | "closed";
  readonly snapshotVersion: number;
  readonly closedAt: Date | null;
  readonly closedBy: string | null;
  readonly reopenedAt: Date | null;
  readonly reopenedBy: string | null;
  readonly reopenReason: string | null;
  /** Fecha objetivo de cierre (D100); nula sin calendario. */
  readonly target: Day | null;
  /** Por qué no se puede cerrar ahora; nulo si se puede (o ya está cerrado). */
  readonly closeBlockedBy: CloseError["kind"] | null;
  /** Cerrado antes del lanzamiento: solo lectura, sin nada que se lea de los usos (D214). */
  readonly beforeLaunch: boolean;
}

export type SubscriptionTotal = SubscriptionInfo & Omit<SnapshotAmounts, "apiCostEur">;

export interface AdjustmentTotal extends SubscriptionInfo {
  readonly adjustsPeriod: Period;
  readonly costUsd: SnapshotAmounts["costUsd"];
  readonly costEur: SnapshotAmounts["costEur"];
  readonly events: number;
}

export interface Checklist {
  readonly summary: PeriodSummary;
  readonly undecidedModels: readonly UndecidedModel[];
  readonly unvalued: { readonly total: number; readonly byReason: Record<string, number> };
  readonly people: readonly PersonDays[];
  readonly warnings: readonly CloseWarning[];
  /** Del snapshot si está cerrado; de lo vivo si no (cifra provisional). */
  readonly subscriptions: readonly SubscriptionTotal[];
  /**
   * Ajustes que publica este cierre (D194): los publicados, o los que publicaría al cerrar. Sin los
   * que suman 0 €, como el de un proyecto que cambia de cliente: cada informe enseña el suyo.
   */
  readonly adjustments: readonly AdjustmentTotal[];
}

export type ChecklistError = { readonly kind: "not_found" };

export interface PeriodClose {
  list(): Promise<PeriodSummary[]>;
  checklist(period: Period): AsyncResult<Checklist, ChecklistError>;
  close(period: Period, by: PersonId): AsyncResult<PeriodSummary, CloseError | ChecklistError>;
  reopen(period: Period, by: PersonId, reason: string): AsyncResult<PeriodSummary, ReopenError>;
}

const groupAdjustments = (
  list: readonly { adjusts: Period; row: SnapshotRow }[],
): { adjusts: Period; rows: SnapshotRow[] }[] => {
  const out = new Map<Period, SnapshotRow[]>();
  for (const a of list) out.set(a.adjusts, [...(out.get(a.adjusts) ?? []), a.row]);
  return [...out]
    .sort(([a], [b]) => comparePeriods(a, b))
    .map(([adjusts, rows]) => ({ adjusts, rows }));
};

export const periodClose = (deps: {
  repository: PeriodCloseRepository;
  periods: PeriodsPort;
  audit: AuditRecorder;
  calendar: WorkCalendar;
  clock: Clock;
  /** Mes del lanzamiento (D179, D192); nulo: desde el primer mes con usos. */
  launch: Period | null;
  /** Avisos de dispositivos y herramientas con problemas desde antes de `before`. */
  warnings: (before: Date) => Promise<readonly CloseWarning[]>;
}): PeriodClose => {
  const { repository, periods, audit, clock } = deps;

  const context = async (): Promise<{ ctx: CloseContext; states: Map<Period, PeriodState> }> => {
    const states = new Map((await periods.states()).map((s) => [s.period, s]));
    const closed = new Set(
      [...states.values()].filter((s) => s.status === "closed").map((s) => s.period),
    );
    const first = firstClosable(deps.launch, await repository.oldestUsePeriod());
    return { ctx: { current: periodOf(clock.now()), first, closed }, states };
  };

  const summaryOf = async (
    period: Period,
    ctx: CloseContext,
    state: PeriodState | undefined,
    names: Map<string, string>,
  ): Promise<PeriodSummary> => {
    const status = state?.status ?? "open";
    let closeBlockedBy: CloseError["kind"] | null = null;
    if (status === "open") {
      const r = canClose(period, ctx);
      if (!r.ok) closeBlockedBy = r.error.kind;
      else {
        const b = await repository.blockers(period);
        if (b.undecidedModels > 0 || b.unvalued > 0) closeBlockedBy = "blocked";
      }
    }
    return {
      period,
      status,
      snapshotVersion: state?.snapshotVersion ?? 0,
      closedAt: state?.closedAt ?? null,
      closedBy: state?.closedBy ? (names.get(state.closedBy) ?? null) : null,
      reopenedAt: state?.reopenedAt ?? null,
      reopenedBy: state?.reopenedBy ? (names.get(state.reopenedBy) ?? null) : null,
      reopenReason: state?.reopenReason ?? null,
      target: deps.calendar.nthWorkingDay(nextPeriod(period), 2),
      closeBlockedBy,
      beforeLaunch: isPeriodBeforeLaunch(period, deps.launch),
    };
  };

  const namesOf = (states: Iterable<PeriodState>) =>
    repository.personNames([
      ...new Set(
        [...states].flatMap((s) => [s.closedBy, s.reopenedBy].filter((x): x is string => !!x)),
      ),
    ]);

  /**
   * Meses que salen en Cierre de mes: desde el primero que se cierra hasta el de hoy (D192), y los que
   * ya estaban cerrados al mover la fecha de lanzamiento (D214).
   */
  const visible = async (ctx: CloseContext): Promise<Period[]> => {
    const { first } = ctx;
    const open = first
      ? [ctx.current, ...(await repository.periodsWithUses())].filter(
          (p) => comparePeriods(p, first) >= 0,
        )
      : [];
    return [...new Set([...open, ...ctx.closed])]
      .filter((p) => comparePeriods(p, ctx.current) <= 0)
      .sort(comparePeriods)
      .reverse();
  };

  /**
   * Ajustes que publicaría cerrar `period` ahora (D194), por mes ajustado. Los meses anteriores al
   * lanzamiento no se ajustan: sin sus usos, el ajuste restaría el mes entero (D214).
   */
  const adjustmentsFor = async (
    period: Period,
    ctx: CloseContext,
    states: Map<Period, PeriodState>,
    ex?: Executor,
  ): Promise<{ adjusts: Period; rows: SnapshotRow[] }[]> => {
    const out: { adjusts: Period; rows: SnapshotRow[] }[] = [];
    for (const q of [...ctx.closed].sort(comparePeriods)) {
      if (comparePeriods(q, period) >= 0 || isPeriodBeforeLaunch(q, deps.launch)) continue;
      const version = states.get(q)?.snapshotVersion ?? 0;
      const rows = adjustmentRows(
        await repository.liveRows(q, ex),
        await repository.snapshotRows(q, version, ex),
        await repository.published(q, period, ex),
      );
      if (rows.length > 0) out.push({ adjusts: q, rows });
    }
    return out;
  };

  const bySubscription = async (rows: readonly SnapshotRow[]): Promise<SubscriptionTotal[]> => {
    const info = await repository.subscriptions([...new Set(rows.map((r) => r.subscriptionId))]);
    return info.map((s) => {
      const { apiCostEur: _, ...t } = totalOf(
        rows.filter((r) => r.subscriptionId === s.subscriptionId),
      );
      return { ...s, ...t };
    });
  };

  const adjustmentTotals = async (
    groups: readonly { adjusts: Period; rows: readonly SnapshotRow[] }[],
  ): Promise<AdjustmentTotal[]> => {
    const info = new Map(
      (
        await repository.subscriptions([
          ...new Set(groups.flatMap((g) => g.rows.map((r) => r.subscriptionId))),
        ])
      ).map((s) => [s.subscriptionId, s]),
    );
    return groups.flatMap((g) =>
      [...new Set(g.rows.map((r) => r.subscriptionId))].flatMap((id) => {
        const s = info.get(id);
        if (!s) return [];
        const t = totalOf(g.rows.filter((r) => r.subscriptionId === id));
        if (isZero(t.costEur)) return [];
        return [
          {
            ...s,
            adjustsPeriod: g.adjusts,
            costUsd: t.costUsd,
            costEur: t.costEur,
            events: t.events,
          },
        ];
      }),
    );
  };

  return {
    async list() {
      const { ctx, states } = await context();
      const names = await namesOf(states.values());
      return Promise.all((await visible(ctx)).map((p) => summaryOf(p, ctx, states.get(p), names)));
    },

    async checklist(period) {
      const { ctx, states } = await context();
      if (!(await visible(ctx)).includes(period)) return err({ kind: "not_found" });
      const state = states.get(period);
      const summary = await summaryOf(period, ctx, state, await namesOf(states.values()));
      const closed = summary.status === "closed";
      const rows = closed
        ? await repository.snapshotRows(period, summary.snapshotVersion)
        : await repository.liveRows(period);
      const adjustments = closed
        ? groupAdjustments(await repository.adjustmentsByPeriod(period, summary.snapshotVersion))
        : await adjustmentsFor(period, ctx, states);
      const unvaluedByReason = await repository.unvaluedByReason(period);
      const endOfMonth = startOfDay(`${nextPeriod(period)}-01` as Day);
      return ok({
        summary,
        undecidedModels: await repository.undecidedModels(period),
        unvalued: {
          total: Object.values(unvaluedByReason).reduce((a, b) => a + b, 0),
          byReason: unvaluedByReason,
        },
        people: await repository.personDays(period),
        warnings: closed ? [] : await deps.warnings(endOfMonth),
        subscriptions: await bySubscription(rows),
        adjustments: await adjustmentTotals(adjustments),
      });
    },

    async close(period, by) {
      const { ctx, states } = await context();
      const allowed = canClose(period, ctx);
      if (!allowed.ok) return allowed;
      const at = clock.now();
      const result = await repository.transaction(async (tx): AsyncResult<number, CloseError> => {
        // Con el bloqueo exclusivo del mes, nada que lo cambie escribe a la vez (D193).
        const state = await periods.lockForClose(tx, period);
        if (state?.status === "closed") return err({ kind: "already_closed" });
        const blockers = await repository.blockers(period, tx);
        if (blockers.undecidedModels > 0 || blockers.unvalued > 0) {
          return err({ kind: "blocked", ...blockers });
        }
        const version = (state?.snapshotVersion ?? 0) + 1;
        await repository.insertRows(
          tx,
          period,
          version,
          null,
          await repository.liveRows(period, tx),
        );
        await repository.freezeHours(tx, period, version);
        for (const { adjusts, rows } of await adjustmentsFor(period, ctx, states, tx)) {
          await repository.insertRows(tx, period, version, adjusts, rows);
        }
        await periods.markClosed(tx, period, version, by, at);
        return ok(version);
      });
      if (!result.ok) return result;
      await audit.record({
        actorPersonId: by,
        action: "periods.close",
        entityType: "period",
        entityId: period,
        payload: { snapshotVersion: result.value },
      });
      const after = await context();
      const state = after.states.get(period);
      return ok(await summaryOf(period, after.ctx, state, await namesOf(after.states.values())));
    },

    async reopen(period, by, reason) {
      const result = await repository.transaction(async (tx): AsyncResult<string, ReopenError> => {
        await periods.lockForClose(tx, period);
        const closed = new Set(
          (await periods.states()).filter((s) => s.status === "closed").map((s) => s.period),
        );
        const allowed = canReopen(period, closed, reason, deps.launch);
        if (!allowed.ok) return allowed;
        await periods.markReopened(tx, period, by, allowed.value, clock.now());
        return allowed;
      });
      if (!result.ok) return result;
      await audit.record({
        actorPersonId: by,
        action: "periods.reopen",
        entityType: "period",
        entityId: period,
        payload: { reason: result.value },
      });
      const { ctx, states } = await context();
      return ok(await summaryOf(period, ctx, states.get(period), await namesOf(states.values())));
    },
  };
};
