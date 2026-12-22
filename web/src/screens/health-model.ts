// Salud (visual-direction § Salud, 11-insights § 7, D105, D170–D172): titular y filas de cada hoja,
// sin React.
import type { components } from "../api/schema.gen.ts";
import {
  formatLongDay,
  formatNumber,
  isoDay,
  madridDate,
  monthName,
  parseIsoDay,
} from "../locale.ts";
import { ago } from "./settings-model.ts";
import { repoName, toolName } from "./timesheet-model.ts";

export type HealthReport = components["schemas"]["HealthReport"];
export type HarnessVersion = HealthReport["versions"][number];
export type ResyncProgress = components["schemas"]["ResyncRequestProgress"];
export type ProblemDevice = HealthReport["devices"][number];
export type ChargeCodeIssue = HealthReport["chargeCodeIssues"][number];
export type ServerHealth = components["schemas"]["ServerHealth"];

/** Una fila de la rejilla de tres columnas: qué es · su estado · la nota al margen. */
export interface Row {
  readonly key: string;
  readonly name: string;
  readonly meta: string;
  readonly state: string;
  /** El estado en lápiz rojo: pendiente o error. */
  readonly problem: boolean;
  readonly note: string;
  readonly noteProblem?: boolean;
  /** La nota enlaza a otra pantalla (Catálogo, la ficha de la issue). */
  readonly link?:
    | { readonly to: "/catalog" }
    | { readonly to: "/work-items/$id"; readonly id: string };
}

const plural = (n: number, one: string, many: string) =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** «Marta y Javier», «Marta, Javier y Ana». */
const listOf = (names: readonly string[]): string => {
  const unique = [...new Set(names)];
  if (unique.length <= 1) return unique[0] ?? "";
  return `${unique.slice(0, -1).join(", ")} y ${unique.at(-1)}`;
};

/** «martes 15». */
const shortDay = (iso: string): string =>
  formatLongDay(isoDay(madridDate(new Date(iso))))
    .split(" ")
    .slice(0, 2)
    .join(" ");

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

/** Las versiones en pausa o sin probar; las demás van en una línea debajo. */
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
          note: "Se lee. Falta su fixture.",
        };
      }
      const since = v.paused.map((p) => p.since).sort()[0];
      const left = daysLeftOf(v);
      return {
        key,
        name: versionName(v),
        meta: listOf(v.paused.map((p) => p.personName)),
        state: since ? `En pausa desde el ${madridDate(new Date(since)).day}` : "En pausa",
        problem: true,
        note:
          v.retentionDays === null
            ? `${toolName(v.toolKind)} no borra nada.`
            : left === 0
              ? "Ya puede haber datos perdidos."
              : `Se pierde en ${plural(left ?? v.retentionDays, "día", "días")}.`,
        noteProblem: v.retentionDays !== null,
      };
    });

/** «Al día: Claude Code 2.1.339 y opencode 2.4.3.»; nulo si no hay ninguna. */
export const upToDateLine = (versions: readonly HarnessVersion[]): string | null => {
  const ok = versions.filter((v) => v.state === "ok").map(versionName);
  if (ok.length === 0) return null;
  return `${versions.some((v) => v.state !== "ok") ? "Al día" : "Todas al día"}: ${listOf(ok)}.`;
};

// ---- Relecturas (D104, D170)

export const resyncRow = (r: ResyncProgress, now: Date): Row => {
  const what = `${r.toolVersion ? `${toolName(r.toolKind)} ${r.toolVersion}` : toolName(r.toolKind)}, desde el ${shortDate(r.since)}`;
  const finished = r.total > 0 && r.done === r.total;
  const missing = r.missing.map(
    (m) =>
      `${m.deviceLabel} de ${m.personName}${m.state === "old_cli" ? " (Forge antiguo, no la ejecuta)" : ""}`,
  );
  return {
    key: r.id,
    name: what,
    meta: `${r.requestedBy}, ${ago(r.requestedAt, now)}: ${r.reason}`,
    state: r.total === 0 ? "Sin dispositivos" : finished ? "Hecha" : `${r.done} de ${r.total}`,
    problem: false,
    note: finished
      ? ""
      : missing.length === 0
        ? ""
        : r.done === 0 && r.missing.every((m) => m.state === "pending" && !m.deliveredAt)
          ? "Llega con el próximo envío."
          : `Falta${missing.length === 1 ? "" : "n"}: ${listOf(missing)}.`,
    noteProblem: r.missing.some((m) => m.state === "old_cli"),
  };
};

// ---- Dispositivos con problemas (11 § 7)

const VSCODE_CHECKS = new Set(["vscode.settings", "vscode.server_env", "vscode.telemetry_file"]);

type DeviceProblem = ProblemDevice["problems"][number];

const deviceProblemRow = (d: ProblemDevice, p: DeviceProblem): Row => {
  const base = { key: `${d.id}|${p.kind}`, name: d.label, meta: d.personName };
  switch (p.kind) {
    case "offline":
      return {
        ...base,
        state: `Sin conexión desde el ${shortDay(p.since)}`,
        problem: true,
        note: "Lo que use en él llegará cuando vuelva. Si está encendido, que ejecute forge doctor.",
      };
    case "old_cli":
      return {
        ...base,
        state: `Forge ${p.cliVersion}, por debajo del mínimo`,
        problem: true,
        note: "No recibe relecturas.",
      };
    case "doctor": {
      const vscode = p.checks.some((c) => VSCODE_CHECKS.has(c));
      return {
        ...base,
        state: vscode ? "VS Code sin configurar" : "forge doctor falla",
        problem: true,
        note: vscode ? "No llega su Copilot de VS Code." : `Falla: ${p.checks.join(", ")}.`,
      };
    }
    case "discarded": {
      const total = p.channels.reduce((a, c) => a + c.count, 0);
      return {
        ...base,
        state: plural(total, "uso descartado", "usos descartados"),
        problem: false,
        note: `${listOf(p.channels.map((c) => `${toolName(c.toolKind)} con ${c.providerRaw}`))}: no lo paga Hiberus.`,
      };
    }
  }
};

/** Una fila por problema de cada dispositivo. */
export const deviceRows = (devices: readonly ProblemDevice[]): Row[] =>
  devices.flatMap((d) => d.problems.map((p) => deviceProblemRow(d, p)));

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
  note: "Sus usos no se imputan a ninguna tarea.",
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
};

export const jobName = (job: string): string => JOBS[job] ?? job;

export const REASONS: Record<string, [string, string]> = {
  no_subscription: ["sin suscripción", "sin suscripción"],
  no_price: ["sin precio", "sin precio"],
  no_unit_price: ["sin precio por crédito", "sin precio por crédito"],
  no_fx: ["sin tipo de cambio", "sin tipo de cambio"],
};

export const serverRows = (s: ServerHealth, now: Date): Row[] => {
  const rows: Row[] = s.sweeps.map((w) => {
    const meta = w.lastSucceededAt
      ? capital(ago(w.lastSucceededAt, now))
      : "Aún no ha terminado bien";
    const base = { key: w.job, name: jobName(w.job), meta };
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
          problem: true,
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
          problem: false,
          note: `Falta${s.valuation.undecidedModels === 1 ? "" : "n"} ${plural(s.valuation.undecidedModels, "modelo", "modelos")} en Catálogo.`,
          link: { to: "/catalog" },
        };
      }
      return {
        ...base,
        state: pending > 0 ? plural(pending, "uso pendiente", "usos pendientes") : "Al día",
        problem: false,
        note: others.length ? `${capital(listOf(others))}.` : "",
      };
    }
    if (w.job === "attribution.resolve" && w.late && s.attribution.unknown > 0) {
      return {
        ...base,
        state: plural(s.attribution.unknown, "uso sin imputar", "usos sin imputar"),
        problem: true,
        note: "Llevan más de 1 h sin imputar.",
      };
    }
    return w.late
      ? {
          ...base,
          state: w.error ?? "Atrasada",
          problem: true,
          note: `No termina bien desde hace más de ${w.lateAfterMinutes >= 120 ? `${Math.round(w.lateAfterMinutes / 60)} h` : `${w.lateAfterMinutes} min`}.`,
        }
      : { ...base, state: "Al día", problem: false, note: "" };
  });
  for (const j of s.failedJobs) {
    rows.push({
      key: `failed|${j.queue}|${j.failedAt}`,
      name: jobName(j.queue),
      meta: `Falló ${ago(j.failedAt, now)}`,
      state: j.error ?? "Falló",
      problem: true,
      note: "Se reintentará en su próxima pasada.",
    });
  }
  if (s.missingPriceProviders.length > 0) {
    rows.push({
      key: "providers",
      name: "Precios de respaldo",
      meta: "models.dev",
      state: `Ya no publica ${listOf(s.missingPriceProviders)}`,
      problem: false,
      note: "Se valora con su último precio conocido.",
    });
  }
  rows.push({
    key: "webhooks",
    name: "Webhooks de GitHub",
    meta: s.lastWebhookAt ? `Último ${ago(s.lastWebhookAt, now)}` : "Ninguno recibido",
    state: s.lastWebhookAt ? "Recibiendo" : "Sin recibir",
    problem: false,
    note: "",
  });
  if (s.missingCalendarYear !== null) {
    rows.push({
      key: "calendar",
      name: "Calendario laboral",
      meta: String(s.missingCalendarYear),
      state: `Falta el calendario laboral de ${s.missingCalendarYear}.`,
      problem: true,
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
