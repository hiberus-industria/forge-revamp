/** Tintas para repartir el coste por modelo (DESIGN.md › Colors: nunca un color por categoría). */
export const INKS = [
  "var(--ink)",
  "color-mix(in srgb, var(--ink) 62%, transparent)",
  "color-mix(in srgb, var(--ink) 34%, transparent)",
  "var(--graphite)",
];

/** «Otros», el resto de un reparto: más claro que las tres tintas, para no confundirse con ellas. */
export const REST_INK = "color-mix(in srgb, var(--ink) 14%, transparent)";
