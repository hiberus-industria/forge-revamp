// Textos y formatos de Catálogo (P2.1b): sin React, para probarlos solos.
import type { components } from "../api/schema.gen.ts";
import { type CivilDate, monthName } from "../locale.ts";

export type ModelAlias = components["schemas"]["ModelAlias"];
export type Subscription = components["schemas"]["Subscription"];

const WORDS = ["Nada", "Una cosa", "Dos cosas", "Tres cosas", "Cuatro cosas", "Cinco cosas"];

/** La conclusión de la pantalla: cuántas cosas esperan una decisión (visual-direction § Catálogo). */
export const catalogHeadline = (open: number, month: string): { title: string; lead: string } => {
  if (open === 0) {
    return {
      title: "Nada por decidir.",
      lead: "Los modelos que Forge no reconozca aparecerán aquí para que les asignes uno.",
    };
  }
  const what = WORDS[open] ?? `${open} cosas`;
  return {
    title: `${what} ${open === 1 ? "espera" : "esperan"} a que decidas para valorar bien ${month}.`,
    lead: `${open === 1 ? "Un modelo" : `${open} modelos`} que Forge no reconoce.`,
  };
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
