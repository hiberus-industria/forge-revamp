# F4 · Telemetría oficial

**Resultado usable:** Forge recibe el uso por OpenTelemetry y deja de leer los ficheros internos de las herramientas. Gana Codex (terminal y VS Code).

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

P4.2a, P4.2b y P4.2c pueden ir en paralelo, y también la pista del servidor (P4.4). Los lectores actuales no se borran hasta P4.6: sirven para comparar.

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
- El supervisor `forge-daemon.exe` pasa a ser el guardián; el mismo guardián en WSL sin systemd, con arranque desde el shell y desde `SessionStart`.
- `forge update` sin cerrar el puerto. Sin apagado a los 30 min en WSL.
- `forge setup` ofrece activar systemd en WSL.
**Aceptación:** la suite pasa en Windows y en WSL sin systemd con el receptor de Forge; una actualización a mitad de sesión no pierde llamadas; con WSL en red *mirrored*, donde Windows y la distro comparten `127.0.0.1`, no chocan los dos Forge o `setup` lo avisa.
**Fuera de alcance:** traducir.

### P4.2a · Traductores de Claude Code y Codex

**Objetivo:** convertir sus señales en usos con tarea.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Carpeta, § Equivalencias), `04-acl.md` (§ ACL de harnesses, Claude Code), D213.
**Entregables:** `cli/internal/translate` con la tabla de cada herramienta y su ejecutor (diario → cola); hooks de carpeta de Claude Code; fixtures anonimizados.
**Aceptación:** la misma sesión de Claude Code da los mismos tokens con el traductor y con el lector actual (herramienta, subagente, compactación, reanudar); repetir la traducción no duplica; un subagente en su worktree sale con su carpeta; Codex da carpeta y tokens con compactación incluida.
**Fuera de alcance:** configurar las herramientas.

### P4.2b · Traductores de Copilot CLI y VS Code

**Objetivo:** una llamada de Copilot, un uso, venga de donde venga.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Carpeta, § Equivalencias, § Una llamada), `04-acl.md` (§ Copilot CLI, § Copilot en VS Code, § Doble conteo).
**Entregables:** lector del fichero de Copilot CLI (por posición y vaciado); traductor común de spans `chat`; hook `agentStop`; regla contra el doble conteo; quién paga Claude y Codex dentro de VS Code.
**Aceptación:** mismos tokens y créditos que `session-store.db`; vaciar el fichero con una sesión abierta no pierde nada. **Con una cuenta real de Copilot en VS Code**: los agentes Copilot, Codex, Claude y Local dan cada llamada una sola vez, con su carpeta y con quien la paga; Remote-WSL también, o queda como excepción aceptada.
**Fuera de alcance:** Remote-SSH (D76).

### P4.2c · Traductor de opencode

**Objetivo:** opencode v2 completo, con la compactación.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Carpeta, § Equivalencias), `04-acl.md` (§ opencode), `docs/research/harness-probes.md` (filas `otel-total`).
**Entregables:** traductor; carpeta, esfuerzo y sesión padre con `session.get`; compactación = total de la sesión − lo recibido.
**Aceptación:** el total por sesión coincide con el de opencode en tokens y coste, con herramienta, subagente y compactación; con el servicio parado, espera y no inventa.
**Fuera de alcance:** opencode v1.

### P4.3 · Activación automática

**Objetivo:** que nadie tenga que configurar nada a mano.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Activación, § Cuando algo deja de llegar), `08-cli.md` (§ Configuración de harnesses, § Desinstalación, `setup`, `doctor`).
**Entregables:** `harnesscfg` para las cinco herramientas; aviso a la persona tras actualizar, y cuando la empresa fija la telemetría de Copilot CLI (fichero de política o sesiones avisadas por el hook sin ninguna llamada); `doctor` y `doctor --fix` con los dos estados nuevos; `uninstall` lo deshace; `resync` sobre el diario.
**Aceptación:** en un equipo limpio, tras `forge setup` y reiniciar la herramienta, llega el primer uso de cada una; quien ya tiene un destino de OTel lo conserva y ve el aviso; instalar y desinstalar deja los ficheros como estaban; la variable de Copilot CLI sobrevive a un reinicio en macOS, Linux, Windows y WSL (**sin probar aún**: si falla en alguno, parar y decidir, D215).
**Fuera de alcance:** configuración impuesta por la organización.

### P4.4a · Contrato y servidor

**Objetivo:** aceptar Codex y quitar lo que ya no existe (D212, D213).
**Lee:** `AGENTS.md`, D212, D213, `contracts/README.md`, `06-valuation.md`, `07-data-model.md` (§ usage, § identity), `11-insights.md` (§ 2, § 3, § 4).
**Entregables:**
- Contrato: fuera `initiator = user`; `make gen` y ejemplos. `tokens.reasoning` se queda y viaja siempre a 0, que ya significa «sin desglose» (D111).
- Migración: suscripción y canales de Codex; estados nuevos de dispositivo; fuera la recuperación del mes (D168).
- Fuera «Turnos» y la regla R3 en vistas, reglas y API.
**Aceptación:** un uso de Codex de terminal vale 0 € y muestra su tarifa API; no suma en el informe del cliente; el Codex de VS Code va a Copilot; `grep` sin restos de turnos ni R3.
**Fuera de alcance:** SPA.

### P4.4b · SPA

**Objetivo:** que las pantallas digan lo que ahora pasa.
**Lee:** `AGENTS.md`, `DESIGN.md`, `docs/design/visual-direction.md`, `09-api-spa.md` (§ Pantallas), `11-insights.md` (§ 7).
**Entregables:** sin «Turnos» en Equipo ni en la ficha; Salud y Ajustes con «No llega telemetría» y «Faltan llamadas»; Primeros pasos sin la recuperación del mes; Codex con su nombre y a 0 €.
**Aceptación:** e2e en verde; `make audit` revisado en claro, oscuro y móvil.
**Fuera de alcance:** rediseñar pantallas.

### P4.5 · Prueba en equipos reales

**Objetivo:** ver que funciona fuera de la CI antes del corte.
**Lee:** `AGENTS.md`, este fichero, `docs/research/harness-probes.md` (§ Viabilidad por sistema).
**Entregables:** una versión previa del CLI y una guía corta para el PC con Windows (y su WSL) del usuario; resultados anotados.
**Aceptación:** un día de trabajo real en Mac, Windows y WSL en el que Forge cuenta lo mismo que cada herramienta, con un reinicio del equipo y una actualización de Forge por medio.
**Fuera de alcance:** publicar para todos.

### P4.6 · Corte

**Objetivo:** cambiar todos los equipos y empezar de cero (D214).
**Lee:** `AGENTS.md`, D214, `10-cross-cutting.md` (§ despliegue), `07-data-model.md`.
**Entregables:**
- Fuera los lectores antiguos, sus tests, `forge debug` y los escenarios de `probe.py` que solo los comprobaban.
- `04-acl.md`, `08-cli.md` y el resto de documentos afectados, al día.
- Publicación del servidor y del CLI (`FORGE_MIN_CLI_VERSION`), y borrado de usos, costes, imputaciones y días de Horas. Se conserva `time_entry_exports`, el registro de lo ya enviado a Redmine.
**Aceptación:** **antes de borrar se pide confirmación al usuario**, con la copia de seguridad hecha y el recuento de lo que se borra; clientes, proyectos, suscripciones, personas, dispositivos, claves y datos de GitHub, intactos; volver a confirmar el día del corte no duplica horas en Redmine; `FORGE_LAUNCH_DATE` pasa al día del corte, así que los meses anteriores ya no se cierran. **Consecuencia que hay que recordar al pedir la confirmación:** si diciembre de 2026 no se ha cerrado antes, se queda sin cierre ni informe de cliente.
**Fuera de alcance:** recuperar uso anterior al corte.
