// Salud (visual-direction § Salud, 11-insights § 7, D105, D170–D172): titular y filas de cada hoja,
// sin React.
import type { components } from "../api/schema.gen.ts";
import {
  formatNumber,
  formatWeekdayDay,
  isoDay,
  listOf,
  madridDate,
  monthName,
  parseIsoDay,
} from "../locale.ts";
import { ago, osName } from "./settings-model.ts";
import { repoName, toolName } from "./timesheet-model.ts";

export type HealthReport = components["schemas"]["HealthReport"];
export type HarnessVersion = HealthReport["versions"][number];
export type ResyncProgress = components["schemas"]["ResyncRequestProgress"];
export type ProblemDevice = HealthReport["devices"][number];
export type ChargeCodeIssue = HealthReport["chargeCodeIssues"][number];
export type ServerHealth = components["schemas"]["ServerHealth"];

/** Un dato del detalle: qué es, con algo debajo, y su valor. */
export interface Fact {
  readonly label: string;
  readonly sub?: string;
  readonly value?: string;
}

/** Una fila: qué es y su estado. La nota y los datos (qué pasa y qué hacer), en su detalle. */
export interface Row {
  readonly key: string;
  readonly name: string;
  readonly meta: string;
  readonly state: string;
  /** El estado en lápiz rojo: pendiente o error. */
  readonly problem: boolean;
  readonly note: string;
  readonly noteProblem?: boolean;
  readonly facts?: readonly Fact[];
  /** Un comando que lo arregla o dice qué falla. */
  readonly command?: string;
  /** La nota enlaza a otra pantalla (Catálogo, la ficha de la issue). */
  readonly link?:
    | { readonly to: "/catalog" }
    | { readonly to: "/work-items/$id"; readonly id: string };
}

const plural = (n: number, one: string, many: string) =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** Los nombres, cada uno una vez: «Marta, Javier y Ana». */
const namesOf = (names: readonly string[]): string => listOf([...new Set(names)]);

/** «martes 15». */
const shortDay = (iso: string): string => formatWeekdayDay(isoDay(madridDate(new Date(iso))));

/** «20 nov». */
const shortDate = (day: string): string => {
  const d = parseIsoDay(day as Parameters<typeof parseIsoDay>[0]);
  return `${d.day} ${monthName(d.month).slice(0, 3)}`;
};

const versionName = (v: { toolKind: string; harnessVersion: string | null }): string =>
  v.harnessVersion ? `${toolName(v.toolKind)} ${v.harnessVersion}` : toolName(v.toolKind);

// ---- Versiones por revisar (D104)

const daysLeftOf = (v: HarnessVersion): number | null => {
  const left = v.paused.map((p) => p.daysLeft).filter((d): d is number => d !== null);
  return left.length ? Math.min(...left) : null;
};

const versionFacts = (v: HarnessVersion): Fact[] => [
  ...(v.testedMax ? [{ label: "Última versión probada", value: v.testedMax }] : []),
  ...(v.malformed > 0
    ? [{ label: "Registros descartados", value: formatNumber(v.malformed) }]
    : []),
];

/** Las versiones en pausa o sin probar; las demás van en una línea aparte. */
export const versionRows = (versions: readonly HarnessVersion[]): Row[] =>
  versions
    .filter((v) => v.state !== "ok")
    .map((v) => {
      const key = `${v.toolKind}|${v.harnessVersion ?? ""}`;
      if (v.state === "untested") {
        return {
          key,
          name: versionName(v),
          meta: plural(v.devices, "dispositivo", "dispositivos"),
          state: "Sin probar",
          problem: false,
          note: "Se lee, aún sin comprobar.",
          facts: versionFacts(v),
        };
      }
      const since = v.paused.map((p) => p.since).sort()[0];
      const left = daysLeftOf(v);
      return {
        key,
        name: versionName(v),
        meta: namesOf(v.paused.map((p) => p.personName)),
        state: since ? `En pausa desde el ${madridDate(new Date(since)).day}` : "En pausa",
        problem: true,
        note:
          v.retentionDays === null
            ? `${toolName(v.toolKind)} no borra nada.`
            : left === 0
              ? "Ya puede haber datos perdidos."
              : `Se pierde en ${plural(left ?? v.retentionDays, "día", "días")}.`,
        noteProblem: v.retentionDays !== null,
        facts: [
          ...v.paused.map((p) => ({
            label: p.deviceLabel,
            sub: p.personName,
            value: `desde el ${madridDate(new Date(p.since)).day}`,
          })),
          ...versionFacts(v),
        ],
      };
    });

/** «Al día: Claude Code 2.1.339 y opencode 2.4.3.»; nulo si no hay ninguna. */
export const upToDateLine = (versions: readonly HarnessVersion[]): string | null => {
  const ok = versions.filter((v) => v.state === "ok").map(versionName);
  if (ok.length === 0) return null;
  return `${versions.some((v) => v.state !== "ok") ? "Al día" : "Todas al día"}: ${namesOf(ok)}.`;
};

// ---- Relecturas (D104, D170)

export const resyncRow = (r: ResyncProgress, now: Date): Row => {
  const what = `${r.toolVersion ? `${toolName(r.toolKind)} ${r.toolVersion}` : toolName(r.toolKind)}, desde el ${shortDate(r.since)}`;
  const finished = r.total > 0 && r.done === r.total;
  return {
    key: r.id,
    name: what,
    meta: r.reason,
    state: r.total === 0 ? "Sin dispositivos" : finished ? "Hecha" : `${r.done} de ${r.total}`,
    problem: false,
    note: `${r.reason.replace(/[.\s]+$/, "")}. La pidió ${r.requestedBy} ${ago(r.requestedAt, now)}.`,
    facts: r.missing.map((m) => ({
      label: m.deviceLabel,
      sub: m.personName,
      value:
        m.state === "old_cli"
          ? "Forge antiguo, no la ejecuta"
          : m.deliveredAt
            ? "En marcha"
            : "Con su próximo envío",
    })),
  };
};

// ---- Dispositivos con problemas (11 § 7)

const VSCODE_CHECKS = new Set(["vscode.settings", "vscode.server_env", "vscode.telemetry_file"]);

type DeviceProblem = ProblemDevice["problems"][number];

/** Por qué rechaza el servidor un uso (D114): de uno y de varios. */
const REJECT_REASONS: Record<string, readonly [string, string]> = {
  invalid: ["no tiene la forma que Forge espera", "no tienen la forma que Forge espera"],
  conflict: ["ya consta a nombre de otra persona", "ya constan a nombre de otra persona"],
  immutable_changed: [
    "llegó otra vez con otra fecha u otro contexto",
    "llegaron otra vez con otra fecha u otro contexto",
  ],
  clock: ["la hora del equipo va adelantada", "la hora del equipo va adelantada"],
};

type RejectedUsage = Extract<DeviceProblem, { kind: "rejected" }>["usages"][number];

const rejectReason = ({ reason, count }: RejectedUsage): string => {
  const known = REJECT_REASONS[reason];
  if (known) return known[count === 1 ? 0 : 1];
  const status = /^http_(\d+)$/.exec(reason)?.[1];
  return status ? `el servidor no admitió el envío (${status})` : reason;
};

const rejectedTotal = (usages: readonly RejectedUsage[]): number =>
  usages.reduce((a, u) => a + u.count, 0);

/** «2 de Claude Code: la hora del equipo va adelantada.», una frase por herramienta y motivo. */
const rejectedNote = (usages: readonly RejectedUsage[]): string =>
  usages
    .map((u) => `${formatNumber(u.count)} de ${toolName(u.toolKind)}: ${rejectReason(u)}.`)
    .join(" ");

const deviceProblemRow = (d: ProblemDevice, p: DeviceProblem, now: Date): Row => {
  const base = {
    key: `${d.id}|${p.kind}`,
    name: d.label,
    meta: d.personName,
    facts: [
      { label: "Sistema", value: osName(d.os) },
      ...(d.lastSeenAt ? [{ label: "Última señal", value: ago(d.lastSeenAt, now) }] : []),
    ],
  };
  switch (p.kind) {
    case "offline":
      return {
        ...base,
        state: `Sin conexión desde el ${shortDay(p.since)}`,
        problem: true,
        note: "Lo que use en él llegará cuando vuelva. Si está encendido, que lo compruebe con:",
        command: "forge doctor",
      };
    case "old_cli":
      return {
        ...base,
        state: `Forge ${p.cliVersion}, por debajo del mínimo`,
        problem: true,
        note: "No recibe relecturas. Se actualiza con:",
        command: "forge update",
      };
    case "doctor": {
      const vscode = p.checks.some((c) => VSCODE_CHECKS.has(c));
      return {
        ...base,
        state: vscode ? "VS Code sin configurar" : "forge doctor falla",
        problem: true,
        note: vscode
          ? "No llega su Copilot de VS Code. Se repara con:"
          : `Falla: ${p.checks.join(", ")}. El detalle, con:`,
        command: vscode ? "forge doctor --fix" : "forge doctor",
      };
    }
    case "discarded": {
      const total = p.channels.reduce((a, c) => a + c.count, 0);
      return {
        ...base,
        state: plural(total, "uso descartado", "usos descartados"),
        problem: false,
        note: `${namesOf(p.channels.map((c) => `${toolName(c.toolKind)} con ${c.providerRaw}`))}: no lo paga Hiberus.`,
      };
    }
    case "rejected":
      return {
        ...base,
        state: plural(rejectedTotal(p.usages), "uso rechazado", "usos rechazados"),
        problem: true,
        note: rejectedNote(p.usages),
      };
  }
};

/** Una fila por problema de cada dispositivo. */
export const deviceRows = (devices: readonly ProblemDevice[], now: Date): Row[] =>
  devices.flatMap((d) => d.problems.map((p) => deviceProblemRow(d, p, now)));

// ---- Issues con una tarea de Redmine que no vale (D67, D153)

const CHARGE_CODE_ERRORS: Record<ChargeCodeIssue["error"], (task: string) => string> = {
  not_found: (task) => `${task} no existe`,
  closed: (task) => `${task} está cerrada`,
  unknown_project: (task) => `${task} es de un proyecto fuera de Forge`,
  conflict: () => "El campo «Redmine» tiene valores distintos en sus proyectos",
};

export const chargeCodeRow = (i: ChargeCodeIssue): Row => ({
  key: i.workItemId,
  name: `${repoName(i.repository)}#${i.number}`,
  meta: i.title,
  state: CHARGE_CODE_ERRORS[i.error](i.chargeCodeRef ? `La tarea #${i.chargeCodeRef}` : "Su tarea"),
  problem: true,
  note: "Su uso de IA no llega a ninguna tarea hasta que se corrija su campo «Redmine» en GitHub.",
  link: { to: "/work-items/$id", id: i.workItemId },
});

// ---- Servidor (D105, D171)

const JOBS: Record<string, string> = {
  "valuation.value": "Valoración",
  "attribution.resolve": "Imputación",
  "pricing.snapshot": "Precios y tipo de cambio",
  "catalog.syncGithub": "Sincronización con GitHub",
  "catalog.githubSignal": "Avisos de GitHub",
  "catalog.syncRedmine": "Sincronización con Redmine",
  "timesheets.export": "Envío de horas a Redmine",
  "timesheets.exportPending": "Envío pendiente de horas",
  "attribution.recompute": "Reimputación",
  "reporting.prComment": "Comentario de coste en las PRs",
  "reporting.refresh": "Cifras de Equipo y Proyectos",
};

export const jobName = (job: string): string => JOBS[job] ?? job;

export const REASONS: Record<string, [string, string]> = {
  no_subscription: ["sin suscripción", "sin suscripción"],
  no_price: ["sin precio", "sin precio"],
  no_unit_price: ["sin precio por crédito", "sin precio por crédito"],
  no_fx: ["sin tipo de cambio", "sin tipo de cambio"],
};

/** Una fila del servidor. Su cuadro: rojo si falla o se retrasa, tinta si va bien, hueco si no se sabe. */
export interface ServerRow extends Omit<Row, "problem"> {
  readonly tone: "bad" | "good" | "quiet";
}

export const serverRows = (s: ServerHealth, now: Date): ServerRow[] => {
  const rows: ServerRow[] = s.sweeps.map((w) => {
    const meta = w.lastSucceededAt
      ? capital(ago(w.lastSucceededAt, now))
      : "Aún no ha terminado bien";
    const base = { key: w.job, name: jobName(w.job), meta };
    // Sin retraso: va bien si ya ha terminado alguna vez; si no, aún no se sabe.
    const onTime = w.lastSucceededAt ? "good" : "quiet";
    if (w.job === "valuation.value") {
      const pending = Object.values(s.valuation.byReason).reduce((a, b) => a + b, 0);
      const others = Object.entries(s.valuation.byReason)
        .filter(([r, n]) => r !== "model_pending" && n > 0)
        .map(([r, n]) => `${formatNumber(n)} ${REASONS[r]?.[0] ?? r}`);
      if (w.late) {
        return {
          ...base,
          state:
            s.valuation.unknown > 0
              ? plural(s.valuation.unknown, "uso sin valorar", "usos sin valorar")
              : (w.error ?? "Atrasada"),
          tone: "bad",
          note:
            s.valuation.unknown > 0
              ? "Llevan más de 1 h sin valorar y sin motivo."
              : `No termina bien desde hace más de ${w.lateAfterMinutes} min.`,
        };
      }
      if (s.valuation.undecidedModels > 0) {
        return {
          ...base,
          state: plural(pending, "uso pendiente", "usos pendientes"),
          tone: "quiet",
          note: `Falta${s.valuation.undecidedModels === 1 ? "" : "n"} ${plural(s.valuation.undecidedModels, "modelo", "modelos")} en Catálogo.`,
          link: { to: "/catalog" },
        };
      }
      return {
        ...base,
        state: pending > 0 ? plural(pending, "uso pendiente", "usos pendientes") : "Al día",
        tone: others.length ? "quiet" : onTime,
        note: others.length ? `${capital(namesOf(others))}.` : "",
      };
    }
    if (w.job === "attribution.resolve" && w.late && s.attribution.unknown > 0) {
      return {
        ...base,
        state: plural(s.attribution.unknown, "uso sin imputar", "usos sin imputar"),
        tone: "bad",
        note: "Llevan más de 1 h sin imputar.",
      };
    }
    return w.late
      ? {
          ...base,
          state: w.error ?? "Atrasada",
          tone: "bad",
          note: `No termina bien desde hace más de ${w.lateAfterMinutes >= 120 ? `${Math.round(w.lateAfterMinutes / 60)} h` : `${w.lateAfterMinutes} min`}.`,
        }
      : { ...base, state: "Al día", tone: onTime, note: "" };
  });
  for (const j of s.failedJobs) {
    rows.push({
      key: `failed|${j.queue}|${j.failedAt}`,
      name: jobName(j.queue),
      meta: `Falló ${ago(j.failedAt, now)}`,
      state: j.error ?? "Falló",
      tone: "bad",
      note: "Se reintentará en su próxima pasada.",
    });
  }
  if (s.missingPriceProviders.length > 0) {
    rows.push({
      key: "providers",
      name: "Precios de respaldo",
      meta: "models.dev",
      state: `Ya no publica ${namesOf(s.missingPriceProviders)}`,
      tone: "quiet",
      note: "Se valora con su último precio conocido.",
    });
  }
  rows.push({
    key: "webhooks",
    name: "Webhooks de GitHub",
    meta: s.lastWebhookAt ? `Último ${ago(s.lastWebhookAt, now)}` : "Ninguno recibido",
    state: s.lastWebhookAt ? "Recibiendo" : "Sin recibir",
    tone: s.lastWebhookAt ? "good" : "quiet",
    note: "",
  });
  if (s.missingCalendarYear !== null) {
    rows.push({
      key: "calendar",
      name: "Calendario laboral",
      meta: String(s.missingCalendarYear),
      state: `Falta el calendario laboral de ${s.missingCalendarYear}.`,
      tone: "bad",
      note: "Sin él, enero cuenta los festivos como laborables.",
    });
  }
  return rows;
};

// ---- Titular (11 § 7: el problema con el plazo más corto)

export const healthHeadline = (h: HealthReport, now: Date): { title: string; lead: string } => {
  const paused = h.versions.filter((v) => v.state === "paused");
  const first = [...paused].sort(
    (a, b) => (daysLeftOf(a) ?? Infinity) - (daysLeftOf(b) ?? Infinity),
  )[0];
  if (first) {
    const p = first.paused[0];
    const where =
      first.paused.length === 1 && p
        ? `el ${p.deviceLabel} de ${p.personName}`
        : plural(first.paused.length, "dispositivo", "dispositivos");
    const left = daysLeftOf(first);
    return {
      title: `Forge no lee ${versionName(first)} en ${where}.`,
      lead:
        left === null
          ? `${toolName(first.toolKind)} no borra nada: llegará todo cuando se arregle.`
          : `Hay ${plural(left, "día", "días")} para arreglarlo antes de que ${toolName(first.toolKind)} borre esos datos.`,
    };
  }
  const failed = h.server.failedJobs[0];
  if (failed) {
    return {
      title: `${jobName(failed.queue)} ha fallado.`,
      lead: failed.error
        ? `${failed.error}. Falló ${ago(failed.failedAt, now)}.`
        : `Falló ${ago(failed.failedAt, now)}.`,
    };
  }
  const late = h.server.sweeps.find((s) => s.late);
  if (late) {
    return {
      title: `${jobName(late.job)} va con retraso.`,
      lead: late.lastSucceededAt
        ? `Terminó bien por última vez ${ago(late.lastSucceededAt, now)}.`
        : "Aún no ha terminado bien ninguna vez.",
    };
  }
  const offline = h.devices.find((d) => d.problems.some((p) => p.kind === "offline"));
  const since = offline?.problems.find((p) => p.kind === "offline");
  if (offline && since?.kind === "offline") {
    return {
      title: `El ${offline.label} de ${offline.personName} no se conecta desde el ${shortDay(since.since)}.`,
      lead: "Lo que use en él llegará cuando vuelva.",
    };
  }
  for (const d of h.devices) {
    const rejected = d.problems.find((p) => p.kind === "rejected");
    if (rejected?.kind !== "rejected") continue;
    return {
      title: `Forge no admitió ${plural(rejectedTotal(rejected.usages), "uso", "usos")} del ${d.label} de ${d.personName}.`,
      lead: rejectedNote(rejected.usages),
    };
  }
  return {
    title: "Todo llega.",
    lead: "Las herramientas se leen, los dispositivos envían y los barridos van al día.",
  };
};

/** Título de la hoja de dispositivos: «4 dispositivos con problemas» o «Dispositivos». */
export const devicesTitle = (devices: readonly ProblemDevice[]): string =>
  devices.length === 0
    ? "Dispositivos"
    : `${plural(devices.length, "dispositivo", "dispositivos")} con problemas`;

export const versionsTitle = (versions: readonly HarnessVersion[]): string => {
  const n = versions.filter((v) => v.state !== "ok").length;
  return n === 0 ? "Herramientas" : `${plural(n, "versión", "versiones")} por revisar`;
};

/** El primer día del mes en curso: el «desde» que se propone al pedir una relectura. */
export const defaultSince = (now: Date): string => {
  const d = madridDate(now);
  return `${d.year}-${String(d.month).padStart(2, "0")}-01`;
};
