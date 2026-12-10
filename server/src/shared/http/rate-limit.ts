import type { Clock } from "../kernel/index.ts";

export interface RateLimiter {
  /** Cuenta una petición de `key`; si pasa del límite, segundos que esperar (`Retry-After`). */
  hit(
    key: string,
  ): { readonly allowed: true } | { readonly allowed: false; readonly retryAfter: number };
}

/**
 * Ventana fija en memoria por clave. Basta con una instancia de forge-api; un reinicio pone los
 * contadores a cero, sin consecuencias.
 */
export const fixedWindowLimiter = (opts: {
  limit: number;
  windowMs: number;
  clock: Clock;
}): RateLimiter => {
  const windows = new Map<string, { start: number; count: number }>();
  const prune = (now: number): void => {
    for (const [key, w] of windows) if (now - w.start >= opts.windowMs) windows.delete(key);
  };
  return {
    hit(key) {
      const now = opts.clock.now().getTime();
      if (windows.size > 10_000) prune(now);
      let w = windows.get(key);
      if (!w || now - w.start >= opts.windowMs) {
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      if (w.count <= opts.limit) return { allowed: true };
      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil((w.start + opts.windowMs - now) / 1000)),
      };
    },
  };
};
