// Salud (D105, D171): junta la parte de identity (versiones, dispositivos, relecturas) con la del
// servidor (jobs, pendientes, integraciones) y calcula lo que suma al contador del menú.
import { type Clock, dayOf, type WorkCalendar } from "../../../shared/kernel/index.ts";
import type { TeamHealth } from "../../identity/index.ts";
import {
  isLate,
  missingCalendarYear,
  type SweepRule,
  type SweepRun,
  UNKNOWN_PENDING_AFTER_MINUTES,
} from "../domain/server-health.ts";
import type { ChargeCodeIssue, FailedJob, HealthRepository } from "./ports.ts";

/** Un trabajo fallido cuenta si terminó en los últimos 7 días (D171). */
const FAILED_JOBS_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SweepHealth {
  readonly job: string;
  readonly run: SweepRun | null;
  readonly late: boolean;
  readonly lateAfterMinutes: number;
}

export interface ServerHealth {
  readonly sweeps: readonly SweepHealth[];
  readonly failedJobs: readonly FailedJob[];
  readonly valuation: {
    /** Usos sin valorar por motivo (D144): no suman al contador. */
    readonly byReason: Readonly<Record<string, number>>;
    /** Modelos por decidir con usos esperando (enlace a Catálogo). */
    readonly undecidedModels: number;
    /** Sin valorar y sin motivo durante más de 1 h: atrasa el barrido. */
    readonly unknown: number;
  };
  readonly attribution: { readonly unknown: number };
  /** Proveedores de respaldo de las suscripciones que models.dev ya no publica (D137). */
  readonly missingPriceProviders: readonly string[];
  /** Último webhook de GitHub recibido; no suma (D171). */
  readonly lastWebhookAt: Date | null;
  /** Desde el 1 de noviembre, el año siguiente si no tiene calendario laboral (D108). */
  readonly missingCalendarYear: number | null;
}

export interface HealthReport {
  readonly generatedAt: Date;
  readonly team: TeamHealth;
  readonly chargeCodeIssues: readonly ChargeCodeIssue[];
  readonly server: ServerHealth;
  /** Lo mismo que el contador de Salud en el menú. */
  readonly counter: number;
}

export interface Health {
  report(): Promise<HealthReport>;
  /** Trabajos fallidos y barridos atrasados: la parte del servidor del contador (D105). */
  serverProblems(): Promise<number>;
}

/** Qué pendientes atrasan cada barrido de usos (D105). */
const USAGE_SWEEPS: Readonly<Record<string, "valuation" | "attribution">> = {
  "valuation.value": "valuation",
  "attribution.resolve": "attribution",
};

export const health = (deps: {
  repository: HealthRepository;
  team: () => Promise<TeamHealth>;
  rules: readonly SweepRule[];
  calendar: WorkCalendar;
  clock: Clock;
}): Health => {
  const { repository, clock } = deps;

  const server = async (now: Date): Promise<ServerHealth> => {
    const olderThan = new Date(now.getTime() - UNKNOWN_PENDING_AFTER_MINUTES * 60_000);
    const [runs, failedJobs, pending, unknown, missingPriceProviders, lastWebhookAt] =
      await Promise.all([
        repository.sweepRuns(),
        repository.failedJobs(new Date(now.getTime() - FAILED_JOBS_DAYS * DAY_MS)),
        repository.pendingValuations(),
        repository.unknownPending(olderThan),
        repository.missingPriceProviders(),
        repository.lastWebhookAt(),
      ]);
    const byJob = new Map(runs.map((r) => [r.job, r]));
    const sweeps = deps.rules
      .filter((rule) => rule.required || byJob.has(rule.job))
      .map((rule) => {
        const run = byJob.get(rule.job) ?? null;
        const usage = USAGE_SWEEPS[rule.job];
        return {
          job: rule.job,
          run,
          late: isLate(rule, run, now, usage ? unknown[usage] : 0),
          lateAfterMinutes: rule.lateAfterMinutes,
        };
      });
    return {
      sweeps,
      failedJobs,
      valuation: {
        byReason: pending.byReason,
        undecidedModels: pending.undecidedModels,
        unknown: unknown.valuation,
      },
      attribution: { unknown: unknown.attribution },
      missingPriceProviders,
      lastWebhookAt,
      missingCalendarYear: missingCalendarYear(dayOf(now), (y) => deps.calendar.covers(y)),
    };
  };

  const problems = (s: ServerHealth): number =>
    s.failedJobs.length + s.sweeps.filter((x) => x.late).length;

  return {
    async report() {
      const now = clock.now();
      const [team, chargeCodeIssues, srv] = await Promise.all([
        deps.team(),
        repository.chargeCodeIssues(),
        server(now),
      ]);
      return {
        generatedAt: now,
        team,
        chargeCodeIssues,
        server: srv,
        counter: team.attention + problems(srv),
      };
    },
    serverProblems: async () => problems(await server(clock.now())),
  };
};
