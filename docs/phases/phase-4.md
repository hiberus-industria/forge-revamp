# F4 · Telemetría oficial

**Resultado usable:** Forge recibe por OpenTelemetry el uso de Claude Code, opencode, Copilot CLI, VS Code y Codex (terminal y VS Code).

Decisiones: D211 a D215. Diseño: `docs/architecture/12-telemetry.md`. Evidencia: `docs/research/harness-probes.md` › *Viabilidad por sistema*.

## Condición de entrada (D215)

**Ningún paquete empieza hasta que cada herramienta pase en cada sistema**, o el usuario acepte por escrito esa excepción sabiendo qué se pierde. **Cumplida el 2026-12-23** para Claude Code, Codex, Copilot CLI y opencode en los cinco entornos (tabla de *Viabilidad por sistema*), con un receptor de prueba. Excepciones aceptadas:

- **VS Code, agentes Codex y Claude**: sin probar en ningún sistema. Se comprueban con cuenta real en P4.2b, que no se cierra sin ello (2026-12-23).
- **Copilot CLI con la telemetría fijada o apagada por la empresa**: Forge no la recibe. Se avisa de que ese uso no se cuenta y se pierde mientras dure la política (2026-12-23).

**Pendiente de que el usuario lo acepte** antes de empezar:

- **VS Code, agentes Copilot y Local**: probados solo en Linux, con un modelo simulado. En macOS, Windows y WSL se comprobarían en P4.2b.
- **Variable de Copilot CLI**: sin comprobar que sobreviva a un reinicio en Linux, Windows y WSL. Se comprobaría en P4.3.

## Orden

```
P4.1a ─► P4.1b ─┬─► P4.2a ─┐
                ├─► P4.2b ─┼─► P4.3 ─► P4.5 ─► P4.6
                └─► P4.2c ─┘            ▲
P4.4a ─► P4.4b ─────────────────────────┘
```

P4.2a, P4.2b y P4.2c pueden ir en paralelo, y también la pista del servidor (P4.4). El código de § Código que se borra sigue en su sitio hasta el corte: sirve para comparar resultados.

### P4.1a · Receptor y diario en macOS y Linux

**Objetivo:** recibir y guardar señales sin perder ninguna aunque Forge se caiga.
**Lee:** `AGENTS.md`, `12-telemetry.md` (hasta § Seguridad), `08-cli.md` (§ Daemon, § Servicio, § Centro), `tools/otlp-viability/rx/`.
**Entregables:**
- `cli/internal/receiver`: escucha OTLP/HTTP JSON, lista blanca, diario con rotación diaria y 30 días; responde 200 solo tras escribir.
- `cli/internal/service`: LaunchAgent con `Sockets` y `.socket` de systemd.
- La suite de viabilidad, capaz de usar el receptor real de Forge en lugar del de prueba.
**Aceptación:** la suite pasa entera en macOS, Linux y WSL con systemd **con el receptor de Forge**; ni el email ni ningún texto llegan al diario; se rechazan las peticiones con `Origin` y las que no son JSON; disco lleno → no responde 200; muerto o actualizado, vuelve a atender en menos de 2 s.
**Fuera de alcance:** traducir, Windows.

### P4.1b · Guardián para Windows y WSL sin systemd

**Objetivo:** la misma garantía donde el sistema no guarda el puerto.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ El puerto), `08-cli.md` (§ Servicio, § Actualización), `tools/otlp-viability/rx/`.
**Entregables:**
- `forge-daemon.exe` como guardián; el mismo guardián en WSL sin systemd, con arranque desde el shell y desde `SessionStart`.
- `forge update` sin cerrar el puerto, salvo si cambia el propio guardián (sin sesiones abiertas o al arrancar). En WSL sin systemd, en marcha mientras lo esté la distro.
- `forge setup` ofrece activar systemd en WSL.
**Aceptación:** la suite pasa en Windows y en WSL sin systemd con el receptor de Forge; una actualización a mitad de sesión no pierde llamadas; con WSL en red *mirrored*, donde Windows y la distro comparten `127.0.0.1`, no chocan los dos Forge o `setup` lo avisa.
**Fuera de alcance:** traducir.

### P4.2a · Traductores de Claude Code y Codex

**Objetivo:** convertir sus señales en usos con tarea.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Carpeta, § Equivalencias), `04-acl.md` (§ ACL de harnesses, Claude Code), D213.
**Entregables:** `cli/internal/translate` con la tabla de cada herramienta y su ejecutor (diario → cola), con la espera de la carpeta; hooks de carpeta de Claude Code; fixtures anonimizados; `make dev` genera señales falsas de Claude Code por el receptor.
**Aceptación:** la misma sesión de Claude Code da los mismos tokens con el traductor y con `cli/internal/collect/claudecode` (herramienta, subagente, compactación, reanudar), salvo las sugerencias (`prompt_suggestion`), que solo llegan por telemetría; repetir la traducción no duplica; un subagente en su worktree sale con su carpeta; Codex da carpeta y tokens con compactación incluida.
**Fuera de alcance:** configurar las herramientas.

### P4.2b · Traductores de Copilot CLI y VS Code

**Objetivo:** una llamada de Copilot, un uso, venga de donde venga.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Carpeta, § Equivalencias, § Una llamada), `04-acl.md` (§ Copilot, § Quién paga en VS Code).
**Entregables:** lector del fichero de Copilot CLI (por posición y vaciado); traductor común de spans `chat`; hook `agentStop`; regla contra el doble conteo; quién paga Claude y Codex dentro de VS Code.
**Aceptación:** mismos tokens y créditos que `cli/internal/collect/copilotcli`; vaciar el fichero con una sesión abierta no pierde nada, salvo la ventana de D187; una respuesta de más de 60 s sale con su carpeta. **Con una cuenta real de Copilot en VS Code**: los agentes Copilot, Codex, Claude y Local dan cada llamada una sola vez, con su carpeta (en Local, su repo y rama) y con quien la paga; Remote-WSL también, o queda como excepción aceptada.
**Fuera de alcance:** Remote-SSH (D76).

### P4.2c · Traductor de opencode

**Objetivo:** opencode v2 completo, con la compactación.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Carpeta, § Equivalencias), `04-acl.md` (§ opencode), `docs/research/harness-probes.md` (filas `otel-total`).
**Entregables:** traductor; carpeta, esfuerzo y sesión padre con `session.get`; compactación = total de la sesión − lo recibido.
**Aceptación:** el total por sesión coincide con el de opencode en tokens y coste, con herramienta, subagente y compactación; con el servicio parado, espera y no inventa.
**Fuera de alcance:** opencode v1.

### P4.3 · Activación automática

**Objetivo:** que nadie tenga que configurar nada a mano.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Activación, § Cuando no llega algo), `08-cli.md` (§ Configuración de harnesses, § Desinstalación, `setup`, `doctor`).
**Entregables:** `harnesscfg` para las cinco herramientas; aviso a la persona tras actualizar, y cuando la empresa fija la telemetría de Copilot CLI (fichero de política o sesiones avisadas por el hook sin ninguna llamada); `doctor` y `doctor --fix` con los dos estados de D104; `uninstall` lo deshace; `resync` sobre el diario.
**Aceptación:** en un equipo limpio, tras `forge setup` y reiniciar la herramienta, llega el primer uso de cada una; quien ya tiene un destino de OTel lo conserva y ve el aviso; instalar y desinstalar deja los ficheros como estaban; la variable de Copilot CLI sobrevive a un reinicio en macOS, Linux, Windows y WSL (**sin probar aún**: si falla en alguno, parar y decidir, D215).
**Fuera de alcance:** configuración impuesta por la organización.

### P4.4a · Contrato y servidor

**Objetivo:** que el contrato y el servidor sean los del diseño (D104, D212, D213).
**Lee:** `AGENTS.md`, D212, D213, `contracts/README.md`, `06-valuation.md`, `07-data-model.md` (§ usage, § identity), `11-insights.md` (§ 2, § 3, § 4).
**Entregables:**
- Contrato: `initiator` con `agent`, `subagent` y `compaction`; `tokens.reasoning` a 0 (D111); `make gen` y ejemplos.
- Migración: suscripción y canales de Codex (`paid_by_company`); `device_status.tools` con los estados de D104.
- Vistas, reglas (R1, R2, R4, R5) y API como en `07-data-model.md` y `11-insights.md`.
- Se borra la parte del contrato y del servidor de § Código que se borra.
**Aceptación:** un uso de Codex de terminal vale 0 € y muestra su tarifa API; no suma en el informe del cliente; el Codex de VS Code va a Copilot; `grep` sin restos de esa lista en `server/` ni en `contracts/`.
**Fuera de alcance:** SPA.

### P4.4b · SPA

**Objetivo:** que las pantallas sean las de `09-api-spa.md`.
**Lee:** `AGENTS.md`, `DESIGN.md`, `docs/design/visual-direction.md`, `09-api-spa.md` (§ Pantallas), `11-insights.md` (§ 7).
**Entregables:** Salud y Ajustes con «No llega telemetría» y «Faltan llamadas»; Primeros pasos con sus tres pasos; Codex con su nombre y a 0 €. Se borra la parte de la SPA de § Código que se borra.
**Aceptación:** e2e en verde; `make audit` revisado en claro, oscuro y móvil.
**Fuera de alcance:** rediseñar pantallas.

### P4.5 · Prueba en equipos reales

**Objetivo:** ver que funciona fuera de la CI antes del corte.
**Lee:** `AGENTS.md`, este fichero, `docs/research/harness-probes.md` (§ Viabilidad por sistema).
**Entregables:** una versión previa del CLI y una guía corta para el PC con Windows (y su WSL) del usuario; resultados anotados.
**Aceptación:** un día de trabajo real en Mac, Windows y WSL en el que Forge cuenta lo mismo que cada herramienta, con un reinicio del equipo y una actualización de Forge por medio.
**Fuera de alcance:** publicar para todos.

### P4.6 · Corte

**Objetivo:** publicar para todos los equipos y empezar de cero (D214).
**Lee:** `AGENTS.md`, D214, `10-cross-cutting.md` (§ despliegue), `07-data-model.md`.
**Entregables:**
- Se borra la parte del CLI y de las herramientas de § Código que se borra.
- Publicación del servidor y del CLI (`FORGE_MIN_CLI_VERSION`), y borrado de usos, costes, imputaciones y días de Horas. Se conserva `time_entry_exports`, el registro de lo ya enviado a Redmine.
**Aceptación:** **antes de borrar se pide confirmación al usuario**, con la copia de seguridad hecha y el recuento de lo que se borra; clientes, proyectos, suscripciones, personas, dispositivos, claves y datos de GitHub, intactos; volver a confirmar el día del corte no duplica horas en Redmine; `FORGE_LAUNCH_DATE` pasa al día del corte, así que los meses anteriores no se cierran. **Consecuencia que hay que recordar al pedir la confirmación:** si diciembre de 2026 no se ha cerrado antes, se queda sin cierre ni informe de cliente.
**Fuera de alcance:** recuperar uso anterior al corte.

## Código que se borra

El único sitio, aparte de las comparaciones de P4.2a y P4.2b, donde se nombra lo que hay en el repositorio y no está en el diseño. Al cerrar F4 este apartado queda vacío.

| Dónde | Qué | Paquete |
|---|---|---|
| Contrato | `user` en `initiator` | P4.4a |
| Servidor | `device_status.collectors` y `device_status.backfill`; estados `untested` y `paused`; la retención por herramienta de `server/src/main/health.ts`; turnos y la regla de esfuerzo en turnos cortos (`reading-rules.ts`, `mv_call_stats`, `mv_session_stats`, `mv_work_units`, `openapi.yaml`); el paso de recuperación del mes en `onboarding.ts` | P4.4a |
| SPA | Los textos y pantallas de lo anterior (`onboarding-model.ts`, `health-model.ts`, `settings-model.ts`, `period-close-model.ts`, `work-unit-text.ts`) | P4.4b |
| CLI | `cli/internal/collect/` y sus tests; `forge debug schema` y `forge debug fixtures`; el backfill de `forge setup`; `collector_state` y `backfill_*` en `state.db`; el exportador a fichero (su ruta viaja con Settings Sync y no vale en otro equipo) y `server-env-setup` de `cli/internal/harnesscfg/vscode/`; la parada a los 30 min en WSL | P4.6 |
| Sondas | Los escenarios de `tools/harness-probe/probe.py` que leen ficheros internos | P4.6 |
