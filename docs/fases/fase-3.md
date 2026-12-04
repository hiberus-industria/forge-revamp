# F3 · Imputación

Resultado: catálogo propio, reglas, imputación automática, bandeja en SPA y terminal, statusline y toast. **Tras esta fase se despliega a los 7** (D27).

## P3.1 · Catálogo y motor de atribución — M

**Objetivo:** catálogo y resolución determinista de cada consumo.
**Lee:** `AGENTS.md`, `03-dominio.md` (§ catálogo, invariantes 2-6), `05-atribucion.md` (§ cadena, algoritmo, reglas, recálculo), `07-datos.md` (§ catalog, attribution).
**Entregables:**
- Módulo `catalog`: `Client`, `Project`, `Product` + `AllocationKey` (Σ = 100 %, vigencias sin solape), `Repository`, `ChargeCode`, `WorkItem` (sin integración aún: alta manual para tests), seed de cliente interno y proyectos internos (D44).
- Módulo `attribution`: `resolve(event)` puro según precedencia; reglas `path`/`repo` (personal/global, conflictos); splits por producto; jobs `attribution.resolve` y `attribution.recompute` con ámbito mínimo; respeto de periodos cerrados.
- API catálogo y reglas.
**Aceptación:** tests de dominio cubriendo: regla personal vs global, prefijo más largo, repo+subruta, producto con clave vigente por fecha, work item con partida gana a regla de repo, work item sin partida → proyecto por regla + aviso, cambio de regla recalcula solo lo afectado.
**Fuera de alcance:** sincronización Redmine/GitHub (F4), UI de bandeja.

## P3.2 · Bandeja (SPA) y catálogo en SPA — M

**Objetivo:** que cualquiera resuelva lo pendiente en segundos.
**Lee:** `AGENTS.md`, `05-atribucion.md` (§ bandeja, sugerencias), `09-api-spa.md` (§ bandeja, catálogo, principios UX).
**Entregables:**
- API `/v1/me/inbox` (agrupación por clave, sugerencias deterministas por trigramas + actividad reciente), `assign` (crea regla/vínculo), `accept-suggestions`, `skip`, contexto activo.
- SPA `/bandeja` (atajos de teclado, "Recordar" marcado por defecto, "Aceptar todas"), `/catalogo` (clientes, proyectos, productos y claves, repos, reglas globales), `/ajustes` (mis reglas, dispositivos, opt-in títulos).
- Inicio: "Mi gasto por proyecto" (toggle Real / Plan / Catálogo) y "Pendientes"; reparto de asiento provisional por proyecto.
**Aceptación:** test e2e (Playwright): consumos de una carpeta nueva → aparecen agrupados → aceptar sugerencia → desaparecen y nuevos consumos de esa carpeta se imputan solos.
**Fuera de alcance:** horas, dashboards de decisión.

## P3.3 · TUI de bandeja, assign/use, statusline y toast — M

**Objetivo:** imputar sin salir del terminal y ver el contexto en el harness (D33, D45).
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos inbox/assign/use/statusline, configuración de harnesses, estilo visual), `05-atribucion.md` (§ contexto para statusline).
**Entregables:**
- `GET /v1/me/context`; caché de contexto en el daemon.
- `forge inbox` (Bubble Tea, misma semántica que la SPA), `forge assign`, `forge use`.
- `forge statusline` (encadenando statusline previa) + `harnesscfg/claudecode`.
- Plugin opencode v2 (`Plugin.define`) que muestra toast de contexto al iniciar sesión (lee `forge context --json`).
- `teatest` de los flujos principales.
**Aceptación:** `forge statusline` < 50 ms sin red; muestra `◆ Cliente › Proyecto › #partida · hoy X €` o `◇ sin asignar · forge assign`; una statusline previa del usuario sigue apareciendo.
**Fuera de alcance:** `forge branch` (F4).
