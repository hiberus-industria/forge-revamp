# Progreso

> Documento vivo. Cada sesión lo lee al empezar y lo actualiza al terminar. Mantenerlo corto: lo cerrado se resume en una línea.

## Estado

| Paquete | Estado | Fecha | Notas |
|---|---|---|---|
| P0.1 Monorepo y contratos | ⏳ pendiente | | |
| P0.2 Servidor base, BD y auth | ⏳ | | |
| P0.3 SPA base y despliegue | ⏳ | | |
| P1.1 Núcleo CLI e ingesta | ⏳ | | |
| P1.2 Recolectores Claude Code y opencode | ⏳ | | |
| P1.3 Recolectores Copilot CLI y VS Code | ⏳ | | |
| P1.4 Daemon, servicio, instalador, setup, doctor | ⏳ | | |
| P2.1 Pricing y planes | ⏳ | | |
| P2.2 Valoración y asientos | ⏳ | | |
| P3.1 Catálogo y motor de atribución | ⏳ | | |
| P3.2 "Mi día" SPA y catálogo | ⏳ | | |
| P3.3 TUI "Mi día", carpetas, statusline y toast | ⏳ | | 🚀 despliegue a los 7 tras este paquete |
| P4.1 Redmine | ⏳ | | |
| P4.2 GitHub App | ⏳ | | |
| P4.3 Coste por PR | ⏳ | | |
| P5.1 Dashboards | ⏳ | | |
| P5.2 Cierre e informe cliente | ⏳ | | |

Leyenda: ⏳ pendiente · 🔨 en curso · ✅ hecho · ⛔ bloqueado

## Sesión en curso

- Paquete:
- Plan (3-7 pasos):
- Siguiente paso concreto:

## Decisiones tomadas durante la implementación

(Formato: fecha · paquete · decisión · motivo. Si contradice un doc de arquitectura, actualizar también ese doc.)

- 2026-12-06 · pre-P0.1 · Revisión de diseño → D52–D60 en `decisiones.md` (horas Redmine del proyecto, exceso por persona, exceso proporcional, ingesta tardía, `parserRev`, lectura fiable por harness, sin uso no pagado por Hiberus, PR sin nombres, doble conteo). Docs 01, 03, 04, 05, 06, 07, 08, 09 y fases actualizados.
- 2026-12-06 · pre-P0.1 · D61: el asiento con unidades incluidas es uso prepagado → coste de un uso = unidades × precio del plan (una sola cifra en todas partes); lo no usado del asiento (y el asiento entero de Claude Enterprise) = coste del área en el proyecto interno "Licencias".

- 2026-12-06 · pre-P0.1 · D62: rework de imputación. Carpetas de trabajo obligatorias `~/forge/<client>/<project>/` para el trabajo sin repo (devs no obligados); "Mi día" diario sustituye a bandeja y "Mis horas" (confirma tarea + horas y las envía a Redmine). Desaparecen para el usuario reglas, "Recordar", "Saltar" y raíz de trabajo.
- 2026-12-06 · pre-P0.1 · D63: permisos solo por Keycloak (`forge-user`/`forge-manager`); todo manager gestiona todos los proyectos.
- 2026-12-06 · pre-P0.1 · Correcciones de coherencia: claves de BD sin NULL en PK (`UNIQUE NULLS NOT DISTINCT`) y `work_item_id` en repartos; toda referencia a un consumo es `usage_event_id`; `subscriptions` en `pricing` con `fallback_price_provider` (el dominio no nombra herramientas); el contrato ya no lleva `nanoUnits` (el recolector lo convierte a `credits`); opencode envía el coste tal cual (también 0) y con `github-copilot` además créditos = coste × 100; comandos `forge context`, `forge uninstall`, `forge daemon --ensure` documentados; tabla de hallazgos del grilling marcada como histórica.

## Dudas abiertas

- [x] P1.3 · Conversión `nano_aiu` → créditos: créditos = nano/1e9, USD = nano/1e11 (verificado: docs GitHub + opencode + 1742/1742 filas locales). Ver 04-acl.
- [x] P1.3 · VS Code: repo/rama en span `invoke_agent`; fallback `workspaceStorage`; WSL vía `server-env-setup`. Ver 04-acl. Quedan 4 comprobaciones con ficheros reales (listadas en 04-acl).
- [x] P1.2 · Esquema `opencode.db` v2 verificado (tablas, JSON paths, completitud, WAL, query incremental). opencode no guarda rama → regla de 15 min. Ver 04-acl.
- [x] Dominio público: `forge.devhi.com.es`, accesible desde internet (necesario para webhooks de GitHub).
- [x] P4.1 · Redmine: la clave de un miembro devuelve las imputaciones de todos (verificado 2026-12-06, D52).
- [x] Doble conteo VS Code verificado con prueba real (2026-12-06): Copilot SDK duplicado en el OTEL del Agent Host (no se activa), logs del extension host repiten tokens (se ignoran), spans sin repo (se saca de la carpeta). Ver 04-acl.
- [x] Modo *native* del agente Claude de VS Code aclarado (docs VS Code + código): se activa al elegir un modelo del grupo Anthropic y usa las credenciales del `claude` CLI, incluido el login de suscripción (en Hiberus, Claude Enterprise). Ver 04-acl § Doble conteo.
- [ ] P1.3 · Comprobación de baja prioridad: una sesión *native* real trae `requestId`. Y pendientes (c) WSL/SSH y (d) caché en `input_tokens` de 04-acl.
- [x] *Fast mode* = 2× sobre todos los componentes (documentación oficial de Anthropic, 2026-12-06). Ver 06.
- [ ] P0.2 · Versión del Postgres existente: el esquema usa `UNIQUE NULLS NOT DISTINCT` (≥ 15). Si es anterior, sustituir NULL por centinela en esas claves.
- [ ] P1.2 · opencode con proveedor `github-copilot`: confirmar con datos reales que `cost × 100` = créditos exactos.
- [ ] Datos de acceso de la GitHub App (crear la App en la organización antes de P4.2). Permisos corregidos en 04-acl: *Contents: read & write*.

## Verificaciones manuales de instalación (P1.4)

| SO | Instalación | Servicio tras reinicio | doctor ✓ |
|---|---|---|---|
| macOS | | | |
| Windows | | | |
| WSL2 | | | |
| Linux | | | |
