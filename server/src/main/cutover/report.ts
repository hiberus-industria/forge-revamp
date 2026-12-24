// Lo que lee el usuario del corte de F4: la comprobación y los motivos para no borrar, en español.
// Y el fichero que guarda `check` y vuelve a leer `apply`.
import { z } from "zod";
import { err, fromThrowable, ok, type Result } from "../../shared/kernel/index.ts";
import {
  type CutoverFindings,
  type CutoverRefusal,
  type CutoverReport,
  DELETED_TABLES,
  KEPT_TABLES,
} from "./reset.ts";

const count = z.number().int().nonnegative();
const personDay = { personId: z.string(), person: z.string(), day: z.string() };

/** Todo es obligatorio: a un fichero a medias le faltaría algo que el usuario tenía que ver. */
const reportSchema = z.object({
  target: z.string(),
  checkedAt: z.iso.datetime(),
  day: z.string(),
  deleted: z.record(z.enum(Object.keys(DELETED_TABLES) as (keyof typeof DELETED_TABLES)[]), count),
  kept: z.record(z.enum(Object.keys(KEPT_TABLES) as (keyof typeof KEPT_TABLES)[]), count),
  openMonths: z.array(z.string()),
  unsent: z.array(
    z.object({
      ...personDay,
      chargeCodeId: z.string(),
      task: z.string(),
      project: z.string(),
      taskNumber: z.string().nullable(),
      hours: z.string(),
      status: z.enum(["pending", "failed"]),
      errorKind: z.enum(["transient", "rejected"]).nullable(),
    }),
  ),
  unconfirmed: z.array(z.object(personDay)),
  confirmedOnLaunchDay: z.array(z.object(personDay)),
});

/** Lee el fichero que guardó `check`. */
export const parseAccepted = (text: string): Result<CutoverReport, "invalid_file"> => {
  const json = fromThrowable(
    () => JSON.parse(text) as unknown,
    () => "invalid_file" as const,
  );
  if (!json.ok) return json;
  const parsed = reportSchema.safeParse(json.value);
  return parsed.success ? ok(parsed.data) : err("invalid_file");
};

const number = new Intl.NumberFormat("es-ES", { useGrouping: "always" });
const hours = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });

const spanishDay = (day: string): string => day.split("-").reverse().join("/");
const spanishMonth = (month: string): string => month.split("-").reverse().join("/");

const counts = <T extends string>(
  labels: Readonly<Record<T, string>>,
  values: Readonly<Record<T, number>>,
): string[] => {
  const width = Math.max(...Object.values<string>(labels).map((label) => label.length));
  return (Object.keys(labels) as T[]).map(
    (name) => `  ${labels[name].padEnd(width)}  ${number.format(values[name]).padStart(9)}`,
  );
};

/** Días de cada persona, en una línea por persona. */
const daysByPerson = (items: CutoverFindings["unconfirmed"]): string[] => {
  const people = new Map<string, { person: string; days: string[] }>();
  for (const { personId, person, day } of items) {
    const entry = people.get(personId) ?? { person, days: [] };
    entry.days.push(spanishDay(day));
    people.set(personId, entry);
  }
  return [...people.values()].map(({ person, days }) => `${person}: ${days.join(", ")}`);
};

const sendStatus = (e: CutoverFindings["unsent"][number]): string =>
  e.status === "pending"
    ? "sin enviar todavía"
    : e.errorKind === "rejected"
      ? "Redmine lo rechazó"
      : "falló y se iba a reintentar";

const unsentLine = (e: CutoverFindings["unsent"][number]): string => {
  const task = `${e.taskNumber ? `#${e.taskNumber} ` : ""}${e.task} (${e.project})`;
  return `${e.person}, ${spanishDay(e.day)}, ${task}: ${hours.format(Number(e.hours))} h, ${sendStatus(e)}`;
};

interface Section {
  readonly title: string;
  readonly meaning: string;
  readonly items: readonly string[];
}

const sectionsOf = (f: CutoverFindings): Section[] => [
  {
    title: "Meses anteriores sin cerrar",
    meaning: "Se quedan sin cierre ni informe de cliente, y en Proyectos saldrán con 0,00 €.",
    items: f.openMonths.map(spanishMonth),
  },
  {
    title: "Horas confirmadas que Redmine no tiene",
    meaning:
      "No se enviarán nunca: hay que apuntarlas a mano en Redmine (con 0 h, borrar allí la entrada de Forge, si está).",
    items: f.unsent.map(unsentLine),
  },
  {
    title: "Días pasados con uso de IA sin confirmar",
    meaning: "No se podrán confirmar y sus horas no llegarán a Redmine.",
    items: daysByPerson(f.unconfirmed),
  },
  {
    title: "Días de hoy ya confirmados o enviados a Redmine",
    meaning:
      "Se borran de Horas. Al confirmarlos otra vez, sus horas en Redmine bajarán a las del uso posterior al corte.",
    items: daysByPerson(f.confirmedOnLaunchDay),
  },
];

/**
 * Una lista vacía también se dice: el usuario acepta que no hay nada. Los nombres vienen de Keycloak y
 * de Redmine: sin caracteres de control, que podrían borrar o falsear líneas en el terminal.
 */
const describeSection = ({ title, meaning, items }: Section): string[] =>
  items.length === 0
    ? [`${title}: no hay.`, ""]
    : [
        `${title}:`,
        `  ${meaning}`,
        ...items.map((item) => `  - ${item.replace(/\p{Cc}/gu, " ")}`),
        "",
      ];

const describeCounts = (report: CutoverReport): string[] => [
  "Se borra:",
  ...counts(DELETED_TABLES, report.deleted),
  "",
  "Se conserva:",
  ...counts(KEPT_TABLES, report.kept),
  "",
];

export const describeRefusal = (r: CutoverRefusal): string => {
  switch (r.kind) {
    case "not_launch_day":
      return r.launch
        ? `Hoy es ${spanishDay(r.today)} y FORGE_LAUNCH_DATE es ${spanishDay(r.launch)}: solo se borra el día del corte, con el compose nuevo levantado.`
        : "No hay FORGE_LAUNCH_DATE: solo se borra el día del corte, con el compose nuevo levantado.";
    case "schema_mismatch":
      return r.applied === 0
        ? "No es una base de Forge: no tiene sus migraciones."
        : `La base tiene ${r.applied} migraciones y esta imagen trae ${r.expected}: levanta forge-api con esta misma imagen.`;
    case "already_done":
      return `El borrado ya se hizo, en el corte del ${spanishDay(r.day)}. No se repite.`;
    case "worker_running":
      return `forge-worker, o una versión anterior de Forge, está en marcha (conexiones: ${r.connections}): solo se borra con la versión nueva y forge-worker parado.`;
    case "other_database":
      return `Lo aceptado es de ${r.accepted} y esta base es ${r.target}.`;
    case "stale_check":
      return `Lo aceptado es del ${spanishDay(r.accepted)} y hoy es ${spanishDay(r.today)}: repite la comprobación.`;
    case "wrong_count":
      return `Has escrito ${number.format(r.asked)} usos y la comprobación contó ${number.format(r.accepted)}.`;
    case "unexpected_events":
      return `La comprobación contó ${number.format(r.accepted)} usos. Ahora hay ${number.format(r.total)}, y ${number.format(r.known)} son anteriores a ella: no parece la misma base.`;
    case "not_accepted":
      return [
        "Ha aparecido algo que no estaba en lo aceptado:",
        "",
        ...sectionsOf(r.missing)
          .filter((section) => section.items.length > 0)
          .flatMap(describeSection),
        "Repite la comprobación y acéptala otra vez.",
      ].join("\n");
    case "busy":
      return "Alguien está usando esas tablas (una persona guardando, una copia de seguridad o forge-worker). Repite la orden en unos segundos.";
  }
};

export const describeCheck = (
  report: CutoverReport,
  blockers: readonly CutoverRefusal[],
): string => {
  const events = report.deleted["usage.usage_events"];
  return [
    `Comprobación del corte del ${spanishDay(report.day)}. No se ha borrado nada.`,
    "",
    ...describeCounts(report),
    "Se pierde para siempre:",
    "",
    ...sectionsOf(report).flatMap(describeSection),
    ...(blockers.length > 0
      ? [
          "Ahora mismo no se podría borrar:",
          ...blockers.map((b) => `  - ${describeRefusal(b)}`),
          "",
        ]
      : []),
    `Para borrar, el usuario tiene que aceptar todo lo anterior. La orden lleva: apply --events ${events}`,
  ].join("\n");
};

export const describeReset = (report: CutoverReport): string =>
  [
    `Corte del ${spanishDay(report.day)} hecho.`,
    "",
    "Se ha borrado:",
    ...counts(DELETED_TABLES, report.deleted),
    "",
    "Se ha conservado:",
    ...counts(KEPT_TABLES, report.kept),
    "",
    "Ya se puede arrancar forge-worker.",
  ].join("\n");
