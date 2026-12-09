/** Fuente de la hora actual. El dominio nunca lee la hora del sistema: la recibe de un Clock. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** Reloj fijo para tests. */
export const fixedClock = (at: Date | string): Clock => {
  const instant = new Date(at);
  return { now: () => new Date(instant) };
};

/** Zona en la que se presentan las fechas y se decide el «día» y el periodo. */
export const BUSINESS_TIME_ZONE = "Europe/Madrid";
