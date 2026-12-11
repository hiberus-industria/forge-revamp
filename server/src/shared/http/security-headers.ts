import type { MiddlewareHandler } from "hono";

/**
 * Cabeceras de seguridad de todas las respuestas (10 § Seguridad, fila SPA). La SPA comparte origen
 * con la API, así que la CSP solo deja conectar con ella misma y con el proveedor de identidad
 * (descubrimiento OIDC, token y JWKS). Sin `'unsafe-inline'`: Vite compila los estilos y scripts a
 * ficheros, y React aplica los estilos en línea por CSSOM, que la CSP no bloquea.
 */
export const contentSecurityPolicy = (identityOrigin: string): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${identityOrigin}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

export const securityHeaders = (identityOrigin: string): MiddlewareHandler => {
  const csp = contentSecurityPolicy(identityOrigin);
  return async (c, next) => {
    await next();
    c.header("Content-Security-Policy", csp);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
  };
};
