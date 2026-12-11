// Textos y formatos de Catálogo (P2.1b): sin React, para probarlos solos.
import type { components } from "../api/schema.gen.ts";
import { type CivilDate, madridDate, monthName } from "../locale.ts";

export type ModelAlias = components["schemas"]["ModelAlias"];
export type Subscription = components["schemas"]["Subscription"];
export type Client = components["schemas"]["Client"];
export type Project = components["schemas"]["Project"];
export type Candidate = components["schemas"]["RedmineCandidate"];

const WORDS = ["Nada", "Una cosa", "Dos cosas", "Tres cosas", "Cuatro cosas", "Cinco cosas"];

const capitalize = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * La conclusión de la pantalla: cuántas cosas esperan una decisión (visual-direction § Catálogo).
 * Los proyectos sin cliente impiden imputar; los modelos sin decidir, valorar.
 */
export const catalogHeadline = (
  open: { projects: number; models: number },
  month: string,
): { title: string; lead: string } => {
  const total = open.projects + open.models;
  if (total === 0) {
    return {
      title: "Nada por decidir.",
      lead: "Los proyectos de Redmine con horas recientes y los modelos que Forge no reconozca aparecerán aquí.",
    };
  }
  const what = WORDS[total] ?? `${total} cosas`;
  const goal = open.projects > 0 ? "imputar" : "valorar";
  const parts = [
    open.projects === 0
      ? ""
      : open.projects === 1
        ? "un proyecto de Redmine sin cliente"
        : `${open.projects} proyectos de Redmine sin cliente`,
    open.models === 0
      ? ""
      : open.models === 1
        ? "un modelo que Forge no reconoce"
        : `${open.models} modelos que Forge no reconoce`,
  ].filter(Boolean);
  return {
    title: `${what} ${total === 1 ? "espera" : "esperan"} a que decidas para ${goal} bien ${month}.`,
    lead: `${capitalize(parts.join(" y "))}.`,
  };
};

/** `2026-12-09` → «9 de diciembre». */
export const formatShortDay = (iso: string): string => {
  const [, month, day] = iso.split("-").map(Number);
  return `${day} de ${monthName(month ?? 1)}`;
};

/** Candidato que está «por decidir» (D148): sin descartar y con horas recientes. */
export const isOpenCandidate = (c: Candidate): boolean => !c.dismissed && c.recentHours;

/** Debajo del nombre: «Redmine #412, horas el 9 de diciembre». */
export const candidateMeta = (c: Candidate): string => {
  const id = `Redmine #${c.redmineProjectId}`;
  if (c.dismissed) return `${id}, descartado`;
  if (c.lastHoursOn === null) return `${id}, sin horas recientes`;
  return `${id}, horas el ${formatShortDay(c.lastHoursOn)}`;
};

/** La hora de la última sincronización con Redmine, junto a «Sincronizar». */
export const syncedAgo = (lastSyncAt: string | null, now: Date): string => {
  if (lastSyncAt === null) return "Redmine, sin sincronizar";
  const minutes = Math.floor((now.getTime() - Date.parse(lastSyncAt)) / 60_000);
  if (minutes < 1) return "Redmine, hace un momento";
  if (minutes < 60) return `Redmine, hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Redmine, hace ${hours} h`;
  const day = madridDate(new Date(lastSyncAt));
  return `Redmine, el ${day.day} de ${monthName(day.month)}`;
};

/** Clientes activos por nombre y, al final, los archivados (visual-direction § Catálogo › Clientes). */
export const sortClients = (clients: readonly Client[]): Client[] =>
  [...clients].sort(
    (a, b) =>
      Number(a.archived) - Number(b.archived) ||
      a.name.localeCompare(b.name, "es", { numeric: true }),
  );

export interface ProjectGroup {
  readonly client: Client;
  readonly projects: Project[];
}

/** Proyectos agrupados por cliente, tipo libro mayor: los archivados al final de su grupo. */
export const projectGroups = (
  clients: readonly Client[],
  projects: readonly Project[],
): ProjectGroup[] =>
  sortClients(clients)
    .map((client) => ({
      client,
      projects: projects
        .filter((p) => p.clientId === client.id)
        .sort(
          (a, b) =>
            Number(a.archived) - Number(b.archived) ||
            a.name.localeCompare(b.name, "es", { numeric: true }),
        ),
    }))
    .filter((g) => g.projects.length > 0);

/** «1 proyecto», «3 proyectos» (y archivados aparte). */
export const projectCount = (projects: readonly Project[]): string => {
  const active = projects.filter((p) => !p.archived).length;
  const archived = projects.length - active;
  const main = active === 1 ? "1 proyecto" : `${active} proyectos`;
  return archived === 0 ? main : `${main}, ${archived} archivado${archived === 1 ? "" : "s"}`;
};

/** Texto de búsqueda sin mayúsculas ni tildes. */
export const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("es-ES")
    .trim();

/** Filtra candidatos por nombre, identificador o número de Redmine. */
export const matchesCandidate = (c: Candidate, query: string): boolean => {
  const q = fold(query);
  if (q === "") return true;
  return (
    fold(c.name).includes(q) ||
    fold(c.identifier).includes(q) ||
    String(c.redmineProjectId).includes(q.replace(/^#/, ""))
  );
};

const usd = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
  useGrouping: "always",
});

/** `0.012` → «0,012 $» (DESIGN.md: `1.234,56 $`; Intl en es-ES diría «US$»). */
export const formatUsd = (decimal: string): string => `${usd.format(Number(decimal))} $`;

/**
 * Lo que escribe un manager en el precio por crédito («0,012» o «0.012») → decimal con punto para
 * la API; `null` si no es un número positivo de hasta 6 decimales.
 */
export const parseUnitPrice = (input: string): string | null => {
  const value = input.trim().replace(",", ".");
  if (!/^\d{1,6}(?:\.\d{1,6})?$/.test(value) || Number(value) <= 0) return null;
  return value;
};

/** `2026-06-01` → «1 de junio de 2026». */
export const formatIsoDay = (iso: string): string => {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} de ${monthName(month ?? 1)} de ${year}`;
};

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/** «viernes 11 de diciembre». */
export const formatDayWithWeekday = (d: CivilDate): string => {
  const weekday = WEEKDAYS[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()] ?? "";
  return `${weekday} ${d.day} de ${monthName(d.month)}`;
};

/** El precio de la suscripción, en una línea (visual-direction § Catálogo › Suscripciones). */
export const subscriptionPrice = (s: Subscription): string => {
  if (s.unit === "credits") {
    return s.currentUnitPriceUsd === null
      ? "Sin precio por crédito"
      : `${formatUsd(s.currentUnitPriceUsd)} por crédito`;
  }
  return s.fallbackPriceProvider === null
    ? "Tarifa API del modelo"
    : `Lo que reporta la herramienta o la tarifa de ${s.fallbackPriceProvider}`;
};

/** De dónde sale el precio. */
export const subscriptionOrigin = (s: Subscription): string => {
  if (s.unit !== "credits") return "models.dev, cada día";
  const since = s.unitPrices.find((p) => p.unitPriceUsd === s.currentUnitPriceUsd)?.validFrom;
  return since ? `manual, desde el ${formatIsoDay(since)}` : "manual";
};

export const unitLabel = (s: Subscription): string =>
  s.unit === "credits" ? "Créditos" : "Dólares";

const count = new Intl.NumberFormat("es-ES", { useGrouping: "always" });

/** El efecto al margen de un modelo por decidir («41 usos sin valorar.») o recién decidido. */
export const aliasNote = (alias: ModelAlias): string => {
  switch (alias.status) {
    case "pending":
      if (alias.unvaluedUses === 0) return "Sus usos esperan para valorarse.";
      return `${count.format(alias.unvaluedUses)} ${alias.unvaluedUses === 1 ? "uso" : "usos"} sin valorar.`;
    case "unpriced":
      return "Sin tarifa API; sin coste si la herramienta no lo reporta.";
    default:
      return "Se valora a su precio.";
  }
};

/** La respuesta en tinta, en el sitio del `select`. */
export const aliasAnswer = (alias: ModelAlias): string =>
  alias.status === "unpriced" ? "Sin precio" : (alias.model?.displayName ?? "");

export const UNPRICED = "__unpriced";
export const SEARCH = "__search";

/** Opciones del `select` de un modelo por decidir: la sugerencia preseleccionada y a lápiz. */
export const aliasOptions = (alias: ModelAlias): { value: string; label: string }[] => [
  {
    value: "",
    label: alias.suggestion ? "Elige modelo…" : "Ninguno se parece. Elige…",
  },
  ...(alias.suggestion
    ? [{ value: alias.suggestion.id, label: `Parece ${alias.suggestion.displayName}` }]
    : []),
  { value: UNPRICED, label: "Sin precio" },
  { value: SEARCH, label: "Otro modelo…" },
];
