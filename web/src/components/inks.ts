/** Tonos de la tinta para repartir el coste por modelo (DESIGN.md › Colors): nunca un color por categoría. */
export const INKS = [
  "var(--ink)",
  "color-mix(in srgb, var(--ink) 66%, var(--sheet))",
  "color-mix(in srgb, var(--ink) 42%, var(--sheet))",
  "color-mix(in srgb, var(--ink) 24%, var(--sheet))",
];

/** «Otros», el resto de un reparto: la pista, para no confundirse con los tonos. */
export const REST_INK = "var(--rule)";
