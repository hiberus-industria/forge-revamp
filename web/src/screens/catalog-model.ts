// Textos y formatos de Catálogo (P2.1b): sin React, para probarlos solos.
import type { components } from "../api/schema.gen.ts";
import { type IsoDay, madridDate, monthName } from "../locale.ts";
import { type PeriodChecklist, type PeriodSummary, periodMonthName } from "./period-close-model.ts";

export type ModelAlias = components["schemas"]["ModelAlias"];
export type Subscription = components["schemas"]["Subscription"];
export type Client = components["schemas"]["Client"];
export type Project = components["schemas"]["Project"];
export type Candidate = components["schemas"]["RedmineCandidate"];

const WORDS = ["Nada", "Una cosa", "Dos cosas", "Tres cosas", "Cuatro cosas", "Cinco cosas"];

const _capitalize = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * La conclusión de la pantalla: cuántas cosas esperan una decisión (visual-direction § Catálogo).
 * Los proyectos sin cliente impiden imputar; los modelos sin decidir, valorar.
 */
export const catalogHeadline = (open: { projects: number; models: number }): string => {
  const total = open.projects + open.models;
  return total === 0 ? "Nada por decidir" : `${WORDS[total] ?? `${total} cosas`} por decidir`;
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
  if (lastSyncAt === null) return "Sin sincronizar con Redmine";
  const minutes = Math.floor((now.getTime() - Date.parse(lastSyncAt)) / 60_000);
  if (minutes < 1) return "Sincronizado con Redmine hace un momento";
  if (minutes < 60) return `Sincronizado con Redmine hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Sincronizado con Redmine hace ${hours} h`;
  const day = madridDate(new Date(lastSyncAt));
  return `Sincronizado con Redmine el ${day.day} de ${monthName(day.month)}`;
};

/** Clientes activos por nombre y, al final, los archivados (visual-direction § Catálogo › Clientes). */
export const sortClients = (clients: readonly Client[]): Client[] =>
  [...clients].sort(
    (a, b) =>
      Number(a.archived) - Number(b.archived) ||
      a.name.localeCompare(b.name, "es", { numeric: true }),
  );

/** El cliente en Cierre de mes y en el Informe: un archivado lo dice (D86). */
export const clientLabel = (c: Client): string => (c.archived ? `${c.name} (archivado)` : c.name);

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

/** El precio de la suscripción, en una línea (visual-direction § Catálogo › Suscripciones). */
export const subscriptionPrice = (s: Subscription): string => {
  if (!s.paidByCompany) return "0\u00a0€: la paga cada persona";
  if (s.unit === "credits") {
    return s.currentUnitPriceUsd === null
      ? "Sin precio por crédito"
      : `${formatUsd(s.currentUnitPriceUsd)} por crédito`;
  }
  return s.fallbackPriceProvider === null
    ? "Tarifa API del modelo"
    : `Lo que reporta la herramienta o la tarifa de ${s.fallbackPriceProvider}`;
};

/** De dónde sale el precio; si no la paga Hiberus, de ningún sitio. */
export const subscriptionOrigin = (s: Subscription): string => {
  if (!s.paidByCompany) return "—";
  if (s.unit !== "credits") return "models.dev, cada día";
  const since = s.unitPrices.find((p) => p.unitPriceUsd === s.currentUnitPriceUsd)?.validFrom;
  return since ? `manual, desde el ${formatIsoDay(since)}` : "manual";
};

export const unitLabel = (s: Subscription): string =>
  s.unit === "credits" ? "Créditos" : "Dólares";

const count = new Intl.NumberFormat("es-ES", { useGrouping: "always" });

/** Lo que pasa con los usos de un modelo «Sin precio» (D103): al elegirlo y ya decidido. */
export const UNPRICED_NOTE = "Sin tarifa API; sin coste si la herramienta no lo reporta.";

/** El efecto al margen de un modelo por decidir («41 usos sin valorar.») o recién decidido. */
export const aliasNote = (alias: ModelAlias): string => {
  switch (alias.status) {
    case "pending":
      if (alias.unvaluedUses === 0) return "Sus usos esperan para valorarse.";
      return `${count.format(alias.unvaluedUses)} ${alias.unvaluedUses === 1 ? "uso" : "usos"} sin valorar.`;
    case "unpriced":
      return UNPRICED_NOTE;
    default:
      return "Se valora a su precio.";
  }
};

/** La respuesta en tinta, en el sitio del `select`. */
export const aliasAnswer = (alias: ModelAlias): string =>
  alias.status === "unpriced" ? "Sin precio" : (alias.model?.displayName ?? "");

/** El mes abierto más antiguo que la API da por bloqueado: por modelos, por otros usos o por ambos. */
export const blockedPeriod = (periods: readonly PeriodSummary[]): string | null =>
  periods
    .filter((p) => p.closeBlockedBy === "blocked")
    .map((p) => p.period)
    .sort()[0] ?? null;

/**
 * El mes que los modelos sin decidir impiden cerrar (11 § 12): el bloqueado, si lo está por ellos, o
 * el mes en curso. Nulo mientras no se ha leído: no se nombra un mes que podría no ser (D220).
 */
export const monthBlockedByModels = (
  periods: readonly PeriodSummary[] | undefined,
  /** Lo que bloquea `blockedPeriod(periods)`. */
  checklist: Pick<PeriodChecklist, "undecidedModels"> | undefined,
  today: IsoDay,
): string | null => {
  if (!periods) return null;
  const blocked = blockedPeriod(periods);
  if (blocked !== null && !checklist) return null;
  return periodMonthName(
    blocked !== null && checklist && checklist.undecidedModels.length > 0 ? blocked : today,
  );
};
