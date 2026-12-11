/**
 * Contexto de traza W3C para cada petición a la API (D130, decidido en P2.1a): la SPA no emite
 * trazas propias, pero cada petición lleva un `traceparent` nuevo y muestreado, así la traza de
 * forge-api tiene un id que se puede buscar aunque empiece en el servidor.
 */
const randomHex = (bytes: number): string => {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
};

const nonZero = (bytes: number, random: (bytes: number) => string): string => {
  const value = random(bytes);
  // Un id todo a ceros no es válido (W3C Trace Context § 3.2.2.3 y 3.2.2.4).
  return /^0+$/.test(value) ? nonZero(bytes, random) : value;
};

export const newTraceparent = (random: (bytes: number) => string = randomHex): string =>
  `00-${nonZero(16, random)}-${nonZero(8, random)}-01`;
