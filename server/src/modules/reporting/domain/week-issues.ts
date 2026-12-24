import { addDays, type Day, type Decimal, minDay } from "../../../shared/kernel/index.ts";
import { isDelivered } from "./reading-rules.ts";

/**
 * «Tus issues» de Tu trabajo (D36, D165): las issues de la persona en la semana, cada una con sus
 * sesiones sobre un calendario común de tres semanas. Los hitos de la PR, lo normal de su tipo, las
 * notas y las sesiones con contexto alto los añade la unidad de trabajo (P3.4a).
 */
export interface IssueSession {
  /** Día (Madrid) de la primera llamada de la sesión imputada a la issue dentro del calendario. */
  readonly day: Day;
  /** Coste de las llamadas de la sesión imputadas a la issue. */
  readonly costEur: Decimal;
  /** Sesión con contexto alto (11 § 1): en rojo en el trazo (P3.4a). */
  readonly highContext: boolean;
}

export interface WeekIssue {
  readonly id: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  /** Tipo de issue de GitHub; nulo = «Sin tipo» (D93). */
  readonly type: string | null;
  /** Entregada en la semana (cerrada como completada, D99) o en curso. */
  readonly delivered: boolean;
  readonly closedAt: Date | null;
  /** Coste de la persona en la issue hasta el final de la semana. */
  readonly costEur: Decimal;
  readonly sessions: readonly IssueSession[];
}

/** Lo que guarda el catálogo de una issue con uso de la persona. */
export interface IssueCandidate extends Omit<WeekIssue, "delivered" | "sessions"> {
  readonly state: string;
  readonly stateReason: string | null;
  /** Si la persona tuvo uso imputado a ella en la semana. */
  readonly usedInWeek: boolean;
}

export interface IssueWindow {
  /** Primer día del calendario: el lunes dos semanas antes. */
  readonly from: Day;
  /** Último día: el domingo de la semana o hoy, lo que llegue antes. */
  readonly to: Day;
  /** Lunes y domingo de la semana. */
  readonly weekStart: Day;
  readonly weekEnd: Day;
}

export const issueWindow = (monday: Day, today: Day): IssueWindow => {
  const sunday = addDays(monday, 6);
  return {
    from: addDays(monday, -14),
    to: minDay(sunday, today),
    weekStart: monday,
    weekEnd: sunday,
  };
};

const inWeek = (at: Date | null, startsAt: Date, endsAt: Date): boolean =>
  at !== null && at >= startsAt && at < endsAt;

/**
 * Entregada: cerrada como completada dentro de la semana y desde el lanzamiento (D99, D179).
 * En curso: con uso en la semana y abierta al acabarla. El resto (cerrada sin completar o antes)
 * no sale.
 */
export const classifyIssue = (
  issue: IssueCandidate,
  week: { readonly startsAt: Date; readonly endsAt: Date },
  launch: Date | null,
): "delivered" | "in_progress" | null => {
  if (isDelivered(issue, launch) && inWeek(issue.closedAt, week.startsAt, week.endsAt)) {
    return "delivered";
  }
  if (issue.usedInWeek && (issue.closedAt === null || issue.closedAt >= week.endsAt)) {
    return "in_progress";
  }
  return null;
};
