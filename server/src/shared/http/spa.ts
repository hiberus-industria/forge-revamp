import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

/** La SPA compilada que sirve forge-api (P2.1a). */
export interface SpaBundle {
  /** Carpeta de `vite build` (`index.html` y `assets/`). */
  readonly root: string;
  /** `index.html`, leído al arrancar: es la respuesta de cualquier ruta de la SPA. */
  readonly indexHtml: string;
}

/** Los ficheros de `assets/` llevan su hash en el nombre: no cambian nunca. */
const IMMUTABLE = "public, max-age=31536000, immutable";

/** Una ruta con extensión en su último tramo pide un fichero, no una pantalla. */
const isFile = (path: string): boolean => /\.[^/]+$/.test(path);

/**
 * Estáticos de la SPA y, para cualquier otra ruta `GET` que no sea de la API ni un fichero, su
 * `index.html` (las rutas las resuelve TanStack Router en el navegador). `index.html` no se cachea,
 * para que una versión nueva llegue al recargar. Se monta después de la API: una ruta `/v1/*` que
 * no existe sigue respondiendo como API, y un fichero que no existe es un 404.
 */
export const spaRoutes = (spa: SpaBundle): Hono => {
  const routes = new Hono();
  routes.use("/assets/*", async (c, next) => {
    await next();
    if (c.res.ok) c.header("Cache-Control", IMMUTABLE);
  });
  // Ficheros de `dist/` (assets y los de `public/`, como el favicon). Las rutas de pantalla, «/»
  // incluida, reciben `index.html` abajo, con su cabecera de caché.
  const files = serveStatic({ root: spa.root });
  routes.use("*", (c, next) => (isFile(c.req.path) ? files(c, next) : next()));
  routes.get("*", async (c, next) => {
    const { path } = c.req;
    if (path === "/v1" || path.startsWith("/v1/") || isFile(path)) return next();
    c.header("Cache-Control", "no-cache");
    return c.html(spa.indexHtml);
  });
  return routes;
};
