# Progreso

> Documento vivo. Cada sesión lo lee al empezar y lo actualiza al terminar. Mantenerlo corto: lo cerrado se resume en una línea.

## Estado

| Paquete | Estado | Fecha | Notas |
|---|---|---|---|
| P1.1 Monorepo, contratos y CI | ⏳ pendiente | | |
| P1.2 Servidor base, autenticación y despliegue | ⏳ | | |
| P1.3 Núcleo CLI, centro `~/forge` e ingesta | ⏳ | | pista CLI |
| P1.4 Recolectores Claude Code y opencode | ⏳ | | pista CLI |
| P1.5 Recolectores Copilot CLI y VS Code | ⏳ | | pista CLI |
| P1.6 Daemon y servicio en los cuatro SO | ⏳ | | pista CLI |
| P1.7 Instalador, setup, doctor y releases | ⏳ | | pista CLI |
| P2.1 SPA base, pricing y planes | ⏳ | | pista servidor (paralela a P1.3–P1.7) |
| P2.2 Valoración por consumo y asientos | ⏳ | | pista servidor |
| P2.3 Catálogo, Redmine (lectura) y motor de imputación | ⏳ | | |
| P2.4 "Mi día" con envío a Redmine | ⏳ | | |
| P2.5 CLI de imputación: carpetas, statusline y toast | ⏳ | | 🚀 despliegue a los 7 tras este paquete |
| P3.1 GitHub: issues, ramas, campo Redmine y coste en PR | ⏳ | | independiente |
| P3.2 Dashboards y dimensionar planes | ⏳ | | independiente |
| P3.3 Cierre mensual e informe cliente | ⏳ | | independiente |

Leyenda: ⏳ pendiente · 🔨 en curso · ✅ hecho · ⛔ bloqueado

## Sesión en curso

- Paquete:
- Plan (3-7 pasos):
- Siguiente paso concreto:

## Decisiones tomadas durante la implementación

(Formato: fecha · paquete · decisión · motivo. Si contradice un doc de arquitectura, actualizar también ese doc.)

- 2026-12-06 · pre-P1.1 · Revisión de diseño → D52–D60 en `decisions.md` (horas Redmine del proyecto, exceso por persona, exceso proporcional, ingesta tardía, `parserRev`, lectura fiable por harness, sin uso no pagado por Hiberus, PR sin nombres, doble conteo). Docs 01, 03, 04, 05, 06, 07, 08, 09 y fases actualizados.
- 2026-12-06 · pre-P1.1 · D61: el asiento con unidades incluidas es uso prepagado → coste de un uso = unidades × precio del plan (una sola cifra en todas partes); lo no usado del asiento (y el asiento entero de Claude Enterprise) = coste del área en el proyecto interno "Licencias".

- 2026-12-06 · pre-P1.1 · D62: rework de imputación. Carpetas de trabajo obligatorias `~/forge/projects/<client>/<project>/` para el trabajo sin repo (devs no obligados); "Mi día" diario sustituye a bandeja y "Mis horas" (confirma tarea + horas y las envía a Redmine). Desaparecen para el usuario reglas, "Recordar", "Saltar" y raíz de trabajo.
- 2026-12-06 · pre-P1.1 · D63: permisos solo por Keycloak (`forge-user`/`forge-manager`); todo manager gestiona todos los proyectos.
- 2026-12-06 · pre-P1.1 · Correcciones de coherencia: claves de BD sin NULL en PK (`UNIQUE NULLS NOT DISTINCT`) y `work_item_id` en repartos; toda referencia a un consumo es `usage_event_id`; `subscriptions` en `pricing` con `fallback_price_provider` (el dominio no nombra herramientas); el contrato ya no lleva `nanoUnits` (el recolector lo convierte a `credits`); opencode envía el coste tal cual (también 0) y con `github-copilot` además créditos = coste × 100; comandos `forge context`, `forge uninstall`, `forge daemon --ensure` documentados; tabla de hallazgos del grilling marcada como histórica.

- 2026-12-06 · pre-P1.1 · D64–D69: distribución sin IT ni firma (con verificación en equipos reales), centro `~/forge` (`projects/`, `telemetry/`, `logs/`, `state/`), rama por llamada desde el reflog y alias SSH, campo numérico "Redmine" en GitHub, lectura de Redmine y "Mi día" con envío antes del despliegue, plan en 3 fases y 15 paquetes. Ficheros y directorios de `docs/` renombrados a inglés.

## Dudas abiertas

- [x] P1.5 · Conversión `nano_aiu` → créditos: créditos = nano/1e9, USD = nano/1e11 (verificado: docs GitHub + opencode + 1742/1742 filas locales). Ver 04-acl.
- [x] P1.5 · VS Code: repo/rama en span `invoke_agent`; fallback `workspaceStorage`; WSL vía `server-env-setup`. Ver 04-acl. Quedan 4 comprobaciones con ficheros reales (listadas en 04-acl).
- [x] P1.4 · Esquema `opencode.db` v2 verificado (tablas, JSON paths, completitud, WAL, query incremental). opencode no guarda rama → reflog (D66). Ver 04-acl.
- [x] Dominio público: `forge.devhi.com.es`, accesible desde internet (necesario para webhooks de GitHub).
- [x] P2.3 · Redmine: la clave de un miembro devuelve las imputaciones de todos (verificado 2026-12-06, D52).
- [x] Doble conteo VS Code verificado con prueba real (2026-12-06): Copilot SDK duplicado en el OTEL del Agent Host (no se activa), logs del extension host repiten tokens (se ignoran), spans sin repo (se saca de la carpeta). Ver 04-acl.
- [x] Modo *native* del agente Claude de VS Code aclarado (docs VS Code + código): se activa al elegir un modelo del grupo Anthropic y usa las credenciales del `claude` CLI, incluido el login de suscripción (en Hiberus, Claude Enterprise). Ver 04-acl § Doble conteo.
- [ ] P1.5 · Comprobaciones con ficheros reales: sesión *native* con `requestId`, (c) `server-env-setup` en WSL/SSH, (d) caché en `input_tokens`, truncado del fichero OTEL en Windows con VS Code abierto.
- [ ] P1.6 · Verificar que VS Code Remote-WSL ejecuta `server-env-setup` al arrancar (lanza `forge daemon --ensure`).
- [ ] P1.7 · Verificar en equipos de Hiberus con antivirus activo: instalación, actualización y reinicio sin bloqueos ni avisos de SmartScreen (D64).
- [x] *Fast mode* = 2× sobre todos los componentes (documentación oficial de Anthropic, 2026-12-06). Ver 06.
- [x] Keycloak y Postgres los gestiona el equipo: realm como código y Postgres ≥ 15 son tareas de P1.2, no dependencias externas.
- [ ] P1.4 · opencode con proveedor `github-copilot`: confirmar con datos reales que `cost × 100` = créditos exactos.
- [ ] Datos de acceso de la GitHub App (crear la App en la organización antes de P3.1). Permisos en 04-acl: *Contents: read & write*, Projects *read* (D67).

## Verificaciones manuales de instalación (P1.7, en equipos de Hiberus)

| SO | Instalación sin avisos del antivirus | `forge update` | Servicio tras reinicio y tras matar el proceso | doctor ✓ |
|---|---|---|---|---|
| macOS | | | | |
| Windows | | | | |
| WSL2 | | | | |
| Linux | | | | |
