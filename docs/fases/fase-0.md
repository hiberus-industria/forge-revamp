# F0 · Cimientos

Resultado: monorepo con contratos, servidor hexagonal vacío con login Keycloak, BD migrada y despliegue en Hetzner funcionando.

## P0.1 · Monorepo y contratos — M

**Objetivo:** esqueleto del repo con tooling y contratos compartidos.
**Lee:** `AGENTS.md`, `02-arquitectura.md` (estructura y reglas de dependencia), `03-dominio.md` (contrato `UsageEvent v1`).
**Entregables:**
- `Makefile` (`dev`, `test`, `lint`, `gen`), `.editorconfig`, `.gitignore`, workspaces pnpm (`server`, `web`), módulo Go `cli`.
- `contracts/usage-event.v1.schema.json` completo (incluye ejemplos válidos e inválidos en `contracts/examples/`).
- Generación de tipos: TS (Zod, vía `json-schema-to-zod` o escrito a mano + test de equivalencia) y Go (`cli/internal/event`).
- `contracts/openapi.yaml` con `/healthz`, `/v1/me`, `/v1/ingest/events` (los demás se añaden por fase).
- CI GitHub Actions: lint + test de `server`, `web`, `cli`; validación de ejemplos contra el schema.
**Aceptación:** `make gen && make test` en verde; un ejemplo inválido hace fallar CI.
**Fuera de alcance:** lógica de negocio, UI.

## P0.2 · Servidor base, BD y autenticación — M

**Objetivo:** API y worker arrancan, conectan a Postgres, validan JWT de Keycloak y crean la persona en el primer acceso.
**Lee:** `AGENTS.md`, `02-arquitectura.md`, `07-datos.md` (§ identity), `10-transversal.md` (§ seguridad), `04-acl.md` (§ Keycloak).
**Entregables:**
- `server/src/shared/kernel` (`Result`, `Money`, IDs uuid v7, `Clock`, `Period`).
- `server/src/main/{api.ts,worker.ts}` con Hono y pg-boss; logs pino.
- Drizzle + migración inicial (esquemas por módulo, tablas de `identity`).
- Middleware JWT (JWKS) → `identity` crea/actualiza `Person`; roles `forge-user`/`forge-manager`.
- `GET /healthz`, `GET /v1/me`, `PATCH /v1/me`.
- `dependency-cruiser` con las reglas de dependencia en CI.
- `docker-compose.dev.yml` (Postgres + Keycloak de desarrollo con realm importado de `deploy/keycloak/`).
**Aceptación:** test de integración (Testcontainers) que con un JWT de prueba crea la persona y `GET /v1/me` la devuelve; sin token → 401; regla de dependencias violada → CI falla.
**Fuera de alcance:** módulos de negocio.

## P0.3 · Esqueleto SPA y despliegue Hetzner — M

**Objetivo:** SPA con login funcionando y pipeline de despliegue.
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ SPA, principios UX), `10-transversal.md` (§ despliegue).
**Entregables:**
- `web/`: Vite + React + TanStack Router/Query + shadcn/ui + Tailwind, tema claro/oscuro, layout con navegación de las pantallas (vacías con estado explicativo), login OIDC PKCE, página "Inicio" mostrando `GET /v1/me`.
- Imagen Docker multi-stage (server + web estáticos), `deploy/docker-compose.yml`, workflow de despliegue por SSH en tag `server-v*`.
- `deploy/keycloak/`: definición de clientes `forge-web`, `forge-cli`, `forge-api` y roles.
**Aceptación:** en el servidor Hetzner, `https://forge.devhi.com.es` permite login con Keycloak corporativo y muestra el nombre del usuario.
**Fuera de alcance:** dashboards, "Mi día".
