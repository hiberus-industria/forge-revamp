import {
  addDays,
  addDecimal,
  compareDecimal,
  type Day,
  DECIMAL_ZERO,
  type Decimal,
  decimal,
  divDecimal,
  mulDecimal,
  type Period,
  type WorkCalendar,
} from "../../../shared/kernel/index.ts";

/** Euros de un día y una suscripción: la suma exacta de `v_event_costs.cost_eur` (D142). */
export interface DailyCost {
  readonly day: Day;
  readonly subscriptionId: string;
  readonly subscriptionName: string;
  readonly costEur: Decimal;
}

export interface SpendDay {
  readonly day: Day;
  readonly costEur: Decimal;
  readonly workingDay: boolean;
  /** Si el día está confirmado en «Horas». Hasta P2.4a1 no hay días confirmados. */
  readonly confirmed: boolean;
}

export interface SubscriptionSpend {
  readonly id: string;
  readonly name: string;
  readonly costEur: Decimal;
}

/** «Tu gasto en <mes>» (D82): por día, por suscripción, total y previsión lineal a fin de mes. */
export interface MonthSpend {
  readonly period: Period;
  readonly days: readonly SpendDay[];
  /** Las que tienen gasto en el mes, de más a menos. */
  readonly subscriptions: readonly SubscriptionSpend[];
  readonly totalEur: Decimal;
  /** Solo en el mes de hoy y desde su primer día laborable; si no, `null`. */
  readonly forecastEur: Decimal | null;
}

/** Decimales con los que viajan los euros: los de `v_event_costs`; se redondea al presentar (D142). */
export const EUR_SCALE = 6;

const periodOfDay = (day: Day): Period => day.slice(0, 7) as Period;

const daysOf = (period: Period): Day[] => {
  const days: Day[] = [];
  for (let d = `${period}-01` as Day; d.startsWith(period); d = addDays(d, 1)) days.push(d);
  return days;
};

export const isMonday = (day: Day): boolean => new Date(`${day}T00:00:00Z`).getUTCDay() === 1;

/** Lunes de la semana de `day`. */
export const mondayOf = (day: Day): Day =>
  addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** El mes de la hoja (09 § Dashboards): el de hoy si la semana es la actual; si no, el de su domingo. */
export const monthOfWeek = (monday: Day, today: Day): Period => {
  const sunday = addDays(monday, 6);
  return monday <= today && today <= sunday ? periodOfDay(today) : periodOfDay(sunday);
};

/**
 * Previsión lineal (D82, decidida con el usuario en P2.2b): lo gastado entre los laborables
 * transcurridos (hoy incluido), por los laborables del mes. Lo de un fin de semana o festivo suma al
 * total pero no cuenta como día. Sin laborables transcurridos no hay ritmo: `null`.
 */
export const linearForecast = (
  total: Decimal,
  period: Period,
  today: Day,
  calendar: WorkCalendar,
): Decimal | null => {
  if (periodOfDay(today) !== period) return null;
  const working = daysOf(period).filter((d) => calendar.isWorkingDay(d));
  const elapsed = working.filter((d) => d <= today).length;
  if (elapsed === 0) return null;
  return divDecimal(
    mulDecimal(total, decimal(BigInt(working.length))),
    decimal(BigInt(elapsed)),
    EUR_SCALE,
  );
};

export const monthSpend = (input: {
  period: Period;
  today: Day;
  costs: readonly DailyCost[];
  calendar: WorkCalendar;
  /** Días confirmados en «Horas» (P2.4a1). */
  confirmed?: ReadonlySet<Day>;
}): MonthSpend => {
  const { period, today, costs, calendar } = input;
  const byDay = new Map<Day, Decimal>();
  const bySubscription = new Map<string, SubscriptionSpend>();
  let total = DECIMAL_ZERO;
  for (const c of costs) {
    if (periodOfDay(c.day) !== period) continue;
    byDay.set(c.day, addDecimal(byDay.get(c.day) ?? DECIMAL_ZERO, c.costEur));
    const s = bySubscription.get(c.subscriptionId);
    bySubscription.set(c.subscriptionId, {
      id: c.subscriptionId,
      name: c.subscriptionName,
      costEur: addDecimal(s?.costEur ?? DECIMAL_ZERO, c.costEur),
    });
    total = addDecimal(total, c.costEur);
  }
  return {
    period,
    days: daysOf(period).map((day) => ({
      day,
      costEur: byDay.get(day) ?? DECIMAL_ZERO,
      workingDay: calendar.isWorkingDay(day),
      confirmed: input.confirmed?.has(day) ?? false,
    })),
    subscriptions: [...bySubscription.values()].sort(
      (a, b) => compareDecimal(b.costEur, a.costEur) || a.name.localeCompare(b.name, "es"),
    ),
    totalEur: total,
    forecastEur: linearForecast(total, period, today, calendar),
  };
};
