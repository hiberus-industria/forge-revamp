# F4 · Telemetría oficial

**Resultado usable:** Forge recibe por OpenTelemetry el uso de Claude Code, opencode, Copilot CLI, VS Code y Codex (terminal y VS Code).

Decisiones: D211 a D215. Diseño: `docs/architecture/12-telemetry.md`. Evidencia: `docs/research/harness-probes.md` › *Viabilidad por sistema*.

## Condición de entrada (D215)

**Ningún paquete empieza hasta que cada herramienta pase en cada sistema**, o el usuario acepte por escrito esa excepción sabiendo qué se pierde. **Cumplida el 2026-12-23** para Claude Code, Codex, Copilot CLI y opencode en los cinco entornos (tabla de *Viabilidad por sistema*), con un receptor de prueba. Excepciones aceptadas:

- **VS Code, agentes Codex y Claude**: sin probar en ningún sistema. Se comprueban con cuenta real en P4.2b, que no se cierra sin ello (2026-12-23).
- **Copilot CLI con la telemetría fijada o apagada por la empresa**: Forge no la recibe. Se avisa de que ese uso no se cuenta y se pierde mientras dure la política (2026-12-23).

- **VS Code, agentes Copilot y Local**: probados solo en Linux, con un modelo simulado. En macOS, Windows y WSL se comprueban en P4.2b, que no se cierra sin ello (2026-12-23).
- **Variable de Copilot CLI**: sin comprobar que sobreviva a un reinicio en macOS, Linux, Windows y WSL. Se comprueba en P4.3, que no se cierra sin ello (2026-12-23).

Si una de estas comprobaciones falla, se para y decide el usuario. Además, F4 empieza con los bloques 1 a 6 de `phase-5.md` cerrados, y se publica antes de febrero de 2027: VS Code retira entonces el agente Local.

## Orden

Además de su «Lee», cada paquete lee sus filas de § Código que se borra y las decisiones que cita (una fila cada una en `docs/grilling/decisions.md`).

```
P4.1a ─► P4.1b ─► P4.2a ─┬─► P4.2b ─┬─► P4.3 ─► P4.5 ─► P4.6 ─► P4.7
                         └─► P4.2c ─┘    ▲       ▲
P4.4a ─┬─────────────────────────────────┘       │
       └─► P4.4b ────────────────────────────────┘
```

P4.2a va antes de P4.2b y P4.2c, que usan su ejecutor y su espera de la carpeta. Esas dos pueden ir en paralelo, y también la pista del servidor (P4.4). P4.4a va antes de P4.3: sin su canal, el CLI descarta los usos de Codex, y sin `tools` en el contrato el servidor rechaza el heartbeat. La parte del CLI y de las sondas de § Código que se borra sigue en su sitio hasta el corte (P4.6), salvo la parada en WSL (P4.3): sirve para comparar resultados. La del servidor y la SPA se borra en P4.4a y P4.4b, salvo lo que espera a P4.7.

### P4.1a · Receptor y diario en macOS y Linux

**Objetivo:** recibir y guardar señales sin perder ninguna aunque Forge se caiga.
**Lee:** `AGENTS.md`, `12-telemetry.md` (hasta § Seguridad y, para la lista blanca, § Carpeta, § Equivalencias, § Una llamada y § Cuando no llega algo), `08-cli.md` (§ Comandos, § Daemon, § Servicio, § Centro, § Actualización), `deploy/README.md`, `tools/otlp-viability/rx/`.
**Entregables:**
- `cli/internal/receiver`: escucha OTLP/HTTP JSON, lista blanca, diario con rotación diaria y 30 días; responde 200 solo tras escribir; `GET /healthz` para saber si el puerto atiende.
- `cli/internal/service`: LaunchAgent con `Sockets` y `.socket` de systemd.
- La suite de viabilidad, capaz de usar el receptor real de Forge en lugar del de prueba.
- `make dev` arranca también el receptor, en otro puerto (`[telemetry] port`), para convivir con un Forge instalado en el mismo equipo; lo nombran las listas de `make dev` de `AGENTS.md` y `deploy/README.md`.
**Aceptación:** la suite pasa entera en macOS, Linux y WSL con systemd **con el receptor de Forge**; ni el email ni ningún texto llegan al diario, y de un atributo desconocido solo llegan su nombre y, si es un número, su valor (también el que viene como texto en un atributo de tokens, y no el de un prompt que sea solo cifras); se rechazan las peticiones con `Origin` y los envíos que no son JSON; disco lleno → no responde 200, tampoco en `/healthz`; muerto o actualizado, vuelve a atender en menos de 2 s; un receptor que falla siempre al arrancar no cierra el puerto, tampoco con un systemd anterior a la 255, y al arreglarlo vuelve a atender solo.
**Fuera de alcance:** traducir, Windows.

### P4.1b · Guardián para Windows y WSL sin systemd

**Objetivo:** la misma garantía donde el sistema no guarda el puerto.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ El puerto, § Seguridad y privacidad), `08-cli.md` (§ Comandos, § Procesos, § Centro Forge, § Servicio, § Actualización), `tools/otlp-viability/rx/`.
**Entregables:**
- `forge-daemon.exe` como guardián; el mismo guardián en WSL sin systemd, con arranque desde el shell y desde `SessionStart`.
- `forge update` sin cerrar el puerto, salvo si cambia el propio guardián (al arrancar o tras 10 min sin recibir señales ni avisos de carpeta, aunque el daemon siga preguntando por `/healthz`). En WSL sin systemd, en marcha mientras lo esté la distro.
- `forge daemon --ensure` arranca el guardián aunque el daemon siga vivo; en Windows, los `.old` llevan la versión (`08-cli.md` § Actualización, paso 3).
- `forge setup` ofrece activar systemd en WSL; al instalar el servicio se elige el puerto de la distro (`12-telemetry.md` § Seguridad y privacidad).
**Aceptación:** la suite pasa en Windows y en WSL sin systemd con el receptor de Forge; dos actualizaciones seguidas a mitad de sesión, sin reiniciar el equipo, no fallan ni pierden llamadas; si se mata solo el guardián, el siguiente comando `forge` lo arranca; con el guardián vivo y el receptor sin arrancar, `/healthz` no contesta 200; con Windows y dos distros a la vez, en red NAT y en *mirrored*, cada Forge recibe lo suyo.
**Fuera de alcance:** traducir.

### P4.2a · Traductores de Claude Code y Codex

**Objetivo:** convertir sus señales en usos con tarea.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ La idea, § Carpeta, § Equivalencias), `04-acl.md` (§ ACL de harnesses, § Claude Code, § Codex), `08-cli.md` (§ Comandos, § Daemon, § Centro Forge), D56, D114, D213.
**Entregables:** `cli/internal/translate` con la tabla de cada herramienta y su ejecutor (diario → cola), con la espera de la carpeta y el apunte en el diario de la carpeta, el repo y la rama de cada uso; hooks de carpeta de Claude Code; fixtures con la forma de señales reales, sin datos reales; `make dev` genera señales falsas de Claude Code por el receptor.
**Aceptación:** la misma sesión de Claude Code da los mismos tokens con el traductor y con `cli/internal/collect/claudecode` (herramienta, subagente, compactación, reanudar), salvo las sugerencias (`prompt_suggestion`), que solo llegan por telemetría; repetir la traducción no duplica; volver a traducir con un `parserRev` mayor corrige los tokens de un uso cuyo worktree se borró, sin `immutable_changed`; un subagente en su worktree sale con su carpeta; Codex da carpeta y tokens con compactación incluida.
**Fuera de alcance:** configurar las herramientas.

### P4.2b · Traductores de Copilot CLI y VS Code

**Objetivo:** una llamada de Copilot, un uso, venga de donde venga.
**Lee:** `AGENTS.md`, D187, `12-telemetry.md` (§ Seguridad y privacidad, § Activación, § Carpeta, § Equivalencias, § Una llamada), `08-cli.md` (§ Daemon), `04-acl.md` (§ ACL de harnesses, § Copilot, § Quién paga en VS Code).
**Entregables:** lector del fichero de Copilot CLI (por posición y vaciado); traductor común de spans `chat`; hook `agentStop`; regla contra el doble conteo; quién paga Claude y Codex dentro de VS Code.
**Aceptación:** mismos tokens y créditos que `cli/internal/collect/copilotcli`; vaciar el fichero con una sesión abierta no pierde nada, salvo la ventana de D187; una respuesta de más de 60 s sale con su carpeta. **Con una cuenta real de Copilot en VS Code, en macOS, Windows y WSL** (si algo falla, parar y decidir, D215): los agentes Copilot, Codex, Claude y Local dan cada llamada una sola vez, con su carpeta (en Local, su repo y rama) y con quien la paga; si Claude no trae ahí `request_id`, se fija de qué sale su clave; Remote-WSL también, o queda como excepción aceptada.
**Fuera de alcance:** Remote-SSH (D76).

### P4.2c · Traductor de opencode

**Objetivo:** opencode v2 completo, con la compactación.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ Carpeta, § Equivalencias), `04-acl.md` (§ ACL de harnesses, § opencode), `08-cli.md` (§ Daemon, § Centro Forge), `docs/research/harness-probes.md` (filas `otel-total` y § Comportamientos que el diseño da por hechos).
**Entregables:** traductor; carpeta, esfuerzo y sesión padre con `session.get`; compactación = total de la sesión − lo ya contado, con la sesión libre (`04-acl.md` § opencode); el apunte en el diario de las medidas y el `parserRev` de cada uso; la clave de `settings` con la hora de activación, que rellena P4.3.
**Aceptación:** el total por sesión coincide con el de opencode en tokens y coste, con herramienta, subagente y compactación; una sesión empezada antes de activar la telemetría no mete su gasto anterior; dos compactaciones en una sesión, y un mensaje sin compactar, dan cada gasto una sola vez; volver a traducir una sesión que ha compactado no cambia su total, tampoco con una tabla que cambia sus tokens, y la siguiente compactación no cuenta nada dos veces; con el servicio de opencode parado, espera hasta 24 h y no inventa; sin compactación, solo faltan los títulos (el 0,05 %, D101).
**Fuera de alcance:** opencode v1.

### P4.3 · Activación automática

**Objetivo:** que nadie tenga que configurar nada a mano.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ El puerto, § Seguridad y privacidad, § Activación, § Carpeta, § Equivalencias, § Cuando no llega algo), `04-acl.md` (§ opencode), `08-cli.md` (§ Comandos, § Daemon, § Errores y telemetría propia, § Centro Forge, § Actualización, § Configuración de harnesses, § Desinstalación), `11-insights.md` (§ 7, § 8).
**Entregables:** `harnesscfg` para las cinco herramientas; aviso a la persona tras actualizar, y cuando la empresa fija la telemetría de una herramienta (`managed`, solo si se ve en su fichero de política, como el de Copilot CLI; si no se ve, sus sesiones sin señales son `sessions_without_signals`); la hora en que se activó cada herramienta (`04-acl.md` § opencode) y el aviso de reiniciarla (`11-insights.md` § 8); el daemon no exporta su propia telemetría al receptor (`08-cli.md` § Errores y telemetría propia); `doctor` y `doctor --fix` con los dos estados de D104 y qué hacer según el motivo (`11-insights.md` § 7); el daemon calcula el estado de cada herramienta (`tool_state`), lo envía en `tools` del heartbeat y lo enseña en `forge status`, la statusline, el toast y `forge context --json`; `uninstall` lo deshace; `resync` sobre el diario; servicio y configuración al día tras actualizar (`08-cli.md` § Actualización, paso 7). El daemon ejecuta solo los traductores, para no contar dos veces: `cli/internal/collect` queda para los tests de comparación. Se borra la parada a los 30 min en WSL, que depende de ese código: sin él, el daemon se pararía con gente trabajando.
**Aceptación:** en un equipo limpio, tras `forge setup` y reiniciar la herramienta (en Copilot CLI, la aplicación del terminal), llega el primer uso de cada una; quien ya tiene un destino de OTel lo conserva y ve el aviso; un equipo con la última versión anterior a F4, actualizado solo por `minCliVersion`, recibe el primer uso de cada herramienta sin ejecutar `forge setup`; instalar y desinstalar deja los ficheros como estaban; actualizar Forge no para el servicio de opencode si su configuración ya es la buena, ni corta una respuesta si no lo es; la variable de Copilot CLI sobrevive a un reinicio en macOS, Linux, Windows y WSL (**sin probar aún**: si falla en alguno, parar y decidir, D215).
**Fuera de alcance:** configuración impuesta por la organización.

### P4.4a · Contrato y servidor

**Objetivo:** que el contrato y el servidor sean los del diseño (D104, D212, D213).
**Lee:** `AGENTS.md`, D104, D212, D213, `contracts/README.md`, `06-valuation.md`, `07-data-model.md` (§ usage, § identity, § Vistas de lectura), `09-api-spa.md` (§ API REST), `11-insights.md` (§ 2, § 3, § 4, § 7, § 8, § 9), `12-telemetry.md` (§ Equivalencias, § Cuando no llega algo).
**Entregables:**
- Contrato: `initiator` documentado con `agent`, `subagent` y `compaction`; `user`, que solo emite un CLI anterior, se sigue aceptando y se guarda como `agent` (v1 solo cambia de forma aditiva, D112). `tokens.reasoning` no cambia en el schema: los traductores mandan 0 (D111). `make gen` y ejemplos.
- Migración: suscripción de Codex (`paid_by_company`) y sus dos canales, `codex` + `openai` → Codex y `codex` + `github-copilot` → Copilot; columna `device_status.tools` con los estados de D104. Las columnas (también las de las vistas) y los valores que § Código que se borra deja para P4.7 siguen aquí sin uso: la imagen anterior los lee si hay que volver atrás (D125).
- El heartbeat de un CLI anterior se acepta (sin `tools` y con campos que se ignoran) y recibe `minCliVersion`: es lo que hace que se actualice solo.
- Vistas, reglas (R1, R2, R4, R5) y API como en `07-data-model.md`, `09-api-spa.md` y `11-insights.md`; «Codex» con su nombre en el comentario de la PR (`server/src/main/pr-comment.ts`).
- Se borra la parte del servidor de § Código que se borra.
**Aceptación:** un uso de Codex de terminal vale 0 € y muestra su tarifa API; no suma en el informe del cliente; el Codex de VS Code va a Copilot; un CLI anterior sigue mandando su heartbeat y sus usos; `grep` sin restos de esa lista en `server/`, salvo `server/drizzle/` y lo que espera a P4.7.
**Fuera de alcance:** las pantallas. De la SPA solo se cambia lo justo para que compile y pase sus tests con el cliente regenerado.

### P4.4b · SPA

**Objetivo:** que las pantallas sean las de `09-api-spa.md`.
**Lee:** `AGENTS.md`, `DESIGN.md`, `docs/design/visual-direction.md`, `09-api-spa.md` (§ Pantallas), `11-insights.md` (§ 4, § 5, § 7, § 8, § 9, § 12).
**Entregables:** Salud y Ajustes con «No llega telemetría» y «Faltan llamadas»; Primeros pasos con sus tres pasos; Codex con su nombre y a 0 €. Se borra la parte de la SPA de § Código que se borra. Los textos quedan como en `11-insights.md`. Los que sobran hoy y ve el comprobador están en `TEXTS` de `tools/doc-audit/check.py`, «se borran en P4.4b», y esa lista acaba vacía; los que no ve, en el último apartado de este fichero.
**Aceptación:** e2e en verde; `make audit` revisado en claro, oscuro y móvil.
**Fuera de alcance:** rediseñar pantallas.

### P4.5 · Prueba en equipos reales

**Objetivo:** ver que funciona fuera de la CI antes del corte.
**Lee:** `AGENTS.md`, este fichero, `docs/research/harness-probes.md` (§ Viabilidad por sistema), `deploy/README.md`.
**Entregables:** tres versiones previas del CLI, firmadas con la misma clave y publicadas en un repositorio de releases aparte, contra un servidor de prueba con lo de P4.4 que lee ese repositorio (`FORGE_CLI_RELEASES_REPO`): el servidor publicado no las ve. Antes de empezar, con la cola vacía (con usos pendientes de producción, `forge login` no entra en otro servidor, D217), `forge uninstall` (conserva `~/forge`) y se copia la carpeta; después se instala la primera de las previas con `FORGE_URL` hacia el servidor de prueba, que queda guardado en `config.toml`, y se entra con la misma cuenta. Al acabar, `forge uninstall`, se vuelve a poner esa copia, porque el CLI publicado no abre el `state.db` de las previas, y se instala la versión publicada: recupera de los ficheros de las herramientas el uso de esos días y lo manda a producción, salvo el de VS Code y el de Codex, que no sabe leer de ahí. El de prueba lleva su propia BD y va **sin** `REDMINE_URL` ni `GITHUB_APP_ID`: con ellas escribiría en las horas y en las PRs reales, y para comparar lo contado no hacen falta. Además, una guía corta para el PC con Windows (y su WSL) del usuario; resultados anotados.
**Aceptación:** un día de trabajo real en Mac, Windows y WSL en el que Forge cuenta lo mismo que cada herramienta, con un reinicio del equipo y las dos actualizaciones de Forge por medio, estas sin reiniciar entre ellas; al volver a la versión publicada, producción recibe el uso de ese día (salvo VS Code y Codex) sin duplicar nada.
**Fuera de alcance:** publicar para todos.

### P4.6 · Corte

**Objetivo:** publicar para todos los equipos y empezar de cero (D214).
**Lee:** `AGENTS.md`, D192, D200, D214, D218, `deploy/README.md`, `10-cross-cutting.md` (§ Despliegue), `07-data-model.md`, `05-attribution.md`, `06-valuation.md` (§ Cierre), `08-cli.md` (§ Daemon, § Actualización), `09-api-spa.md` (§ API REST, § Pantallas), `DESIGN.md`, `docs/design/visual-direction.md`.
**Entregables:**
- Se borra la parte del CLI y de las herramientas de § Código que se borra.
- Publicación del servidor y del CLI (`FORGE_MIN_CLI_VERSION`), en el orden de más abajo, y borrado de usos y sesiones, valoraciones y pendientes de valorar, imputaciones, asignaciones manuales, contextos activos, y días de Horas con sus líneas y confirmaciones. Se conservan `time_entry_exports`, el registro de lo ya enviado a Redmine, y los meses cerrados con sus snapshots.
- El cálculo de ajustes (`period-close.ts`) salta los meses anteriores a `FORGE_LAUNCH_DATE`: si no, el primer cierre restaría entero lo borrado.
- Los meses cerrados anteriores a `FORGE_LAUNCH_DATE` siguen en Cierre de mes con su informe, en solo lectura: reabrirlos da 409 `before_launch`, porque sin sus usos no se podrían volver a cerrar. La SPA no ofrece «Reabrir» en ellos ni enseña «Días por persona», que se lee de los usos y diría que nadie ha usado IA. En Proyectos tampoco enseña el gasto por día si el periodo incluye alguno de esos meses: el total sale del snapshot y el día, de los usos borrados. La API lo indica con un campo nuevo en `openapi.yaml`, que también mira el aviso de «Cambiar de cliente»: esos meses no tienen ajustes.
- `reporting.prComment` no toca las PRs creadas antes de `FORGE_LAUNCH_DATE`: sin sus usos, dejaría a 0,00 € comentarios ya publicados en GitHub.
- La ingesta rechaza, contándolos (`before_launch`), los usos anteriores a `FORGE_LAUNCH_DATE`: la cola de un CLI sin actualizar no vuelve a meter lo borrado. El motivo se añade a `RejectReason` en `openapi.yaml`, y el CLI borra de su cola los rechazados por él, sin pasarlos a `dead_letter`: no son un fallo, y dejarían un aviso permanente en `doctor` y en Salud (D218). Al arrancar por primera vez, el CLI nuevo borra también de `dead_letter` los que apartó el anterior, que envía su cola antes de actualizarse.

**Orden del corte**, todo a primera hora del mismo día:
1. Copia de seguridad, recuentos y confirmación del usuario.
2. `make publish` con la `FORGE_LAUNCH_DATE` de ese día, y el compose copiado y levantado en el servidor **antes** de etiquetar `server-v*`, que se despliega sola. Se comprueba que `forge-api` y `forge-worker` corren con la imagen y la fecha nuevas: con la fecha anterior se admitirían usos viejos y, tras borrar, quedarían a 0,00 € los comentarios de PRs recientes.
3. Con `forge-worker` parado, el borrado en una sola transacción, con un script que se ejecuta a mano. En esa transacción, con `daily_timesheets` y `time_entry_exports` bloqueadas, el script repite antes las comprobaciones de la aceptación, porque entre los pasos 1 y 3 la gente sigue confirmando: filas `pending` o `failed` de días confirmados, días pasados con uso sin confirmar y días confirmados del propio día del corte. Si sale algo que no está en la lista que aceptó el usuario, no borra nada, se arranca `forge-worker` y se vuelve al paso 1; si el corte se deja para otro día, se vuelve a la imagen (`FORGE_TAG`) y al compose anteriores, porque no hay nada borrado (D125), y con ellos se pide relectura desde la víspera, una por herramienta (Salud): lo rechazado mientras tanto no se reenvía solo, y lo de VS Code no se recupera. Nunca una migración: `forge-api` la aplicaría al arrancar, sin confirmación.
4. Se arranca `forge-worker`.
5. Se etiqueta `cli-v*` y, cuando el servidor ya sirve esa versión, se sube `MIN_CLI_VERSION`: publicado antes de borrar, se perderían sus primeros usos.

Tras borrar no se vuelve a una imagen anterior a esta (excepción a D125): pondría a cero los comentarios y publicaría ajustes de lo borrado. Se corrige hacia delante o se restaura la copia del paso 1 (`deploy/README.md`, «Restaurar una copia»). Antes del paso 5, con la copia vuelven también la imagen y el compose anteriores, porque no hay nada borrado. Después del paso 5 se mantiene la imagen nueva, porque la anterior rechaza el heartbeat de los CLI ya actualizados, pero con el compose publicado otra vez con la `FORGE_LAUNCH_DATE` de antes del corte: los usos han vuelto y sus meses se tienen que poder cerrar.

**Aceptación:** **antes de borrar se pide confirmación al usuario**, con la copia de seguridad hecha y el recuento de lo que se borra; clientes, proyectos, suscripciones, personas, dispositivos, claves y datos de GitHub, intactos; antes de borrar no queda en `time_entry_exports` ninguna fila `pending` ni `failed` de un día confirmado, o el usuario acepta la lista de las que se pierden (sin su día, no se envían nunca); cada persona ha confirmado sus días pasados con uso, también la víspera, o el usuario acepta la lista de los que quedan (sin sus usos no se pueden confirmar y sus horas no llegan a Redmine); volver a confirmar el día del corte no duplica horas en Redmine; el corte se hace a primera hora, antes de que nadie confirme ese día: reconfirmar un día ya enviado, sin sus usos anteriores, bajaría o borraría sus horas en Redmine; el primer cierre posterior no trae ajustes de meses anteriores al corte; `FORGE_LAUNCH_DATE` pasa al día del corte, así que los meses anteriores no se cierran. **Consecuencia que hay que recordar al pedir la confirmación:** si queda sin cerrar algún mes anterior al del corte (diciembre de 2026 incluido), se queda sin cierre ni informe de cliente; y las PRs abiertas ese día no suman en su comentario lo que gasten después; las issues en curso solo cuentan lo que gasten desde ese día, y rebajan «lo normal» de su tipo durante 6 meses; y, si el corte no cae en día 1, ese mes sale incompleto en el informe y en Proyectos: su gasto empieza ese día y sus horas de Redmine son las del mes entero.
**Fuera de alcance:** recuperar uso anterior al corte.

### P4.7 · Limpieza posterior al corte

**Objetivo:** borrar lo que D125 obliga a mantener una versión más.
**Lee:** `AGENTS.md`, D125, `07-data-model.md` y el último apartado de este fichero.
**Entregables:** la migración y el código de las filas de P4.7 de § Código que se borra. Las vistas que rehace siguen saliendo de `v_session_roots`.
**Aceptación:** ningún dispositivo **sin revocar** por debajo de `FORGE_MIN_CLI_VERSION` antes de empezar: después, su heartbeat se rechazaría y no se actualizaría solo; tests en verde; § Código que se borra, vacío.
**Fuera de alcance:** quitar `user` del contrato (v1 solo cambia de forma aditiva, D112).

## Código que se borra

El único sitio, aparte de las comparaciones de P4.2a y P4.2b, donde se nombra lo que hay en el repositorio y no está en el diseño. Al cerrar P4.6 solo queda lo de P4.7, y al cerrar P4.7, nada.

| Dónde | Qué | Paquete |
|---|---|---|
| Servidor | `notRereadable` y la lista `known` sin `codex` de `server/src/main/health.ts`; estados `untested` y `paused`; la retención por herramienta de `server/src/main/health.ts`; turnos y la regla de esfuerzo en turnos cortos (`reading-rules.ts`, consultas y `openapi.yaml`); el paso de recuperación del mes en `onboarding.ts` | P4.4a |
| SPA | Los textos y pantallas de lo anterior (`onboarding-model.ts`, `health-model.ts`, `settings-model.ts`, `period-close-model.ts`, `work-unit-text.ts`); en `health.tsx`, «Si un recolector leyó mal…»; en `settings-model.ts`, «Leyendo»; en `onboarding.tsx`, la recuperación del mes, también en `web/e2e/onboarding.spec.ts`; en el ejemplo y la lista de Privacidad de `settings.tsx`, `initiator: "user"` y «tú» como origen de una llamada (D89); «Turnos» en `team-model.ts` y `work-item-model.ts`; «Los equipos desde los que Forge lee tu uso.» en `settings.tsx` y «Los dispositivos vuelven a leer lo que ya leyeron…» en `health.tsx` | P4.4b |
| CLI | `cli/internal/collect/` y sus tests; `forge debug schema` y `forge debug fixtures` con `~/forge/diagnostics/`; `[collectors]` de `config.toml`; `~/forge/telemetry/vscode/`; la ventana de contexto en `state/claude-context/`; los estados `paused` y `untested` en `internal/{ctxcache,daemon,doctor,hint,tui,harnesscfg/opencode}` y `Collectors` y `Backfill` en `internal/api`; `--fake-collector`, `--fake-tool` y `--fake-count` (también en `apphost/apphost.mts`); el backfill de `forge setup`; `collector_state`, `backfill_*` y las posiciones de los recolectores en `cursors`, de `state.db`; las comprobaciones `collector.<toolKind>`, `vscode.server_env`, `vscode.telemetry_file`, `vscode.telemetry_size` y `claude_code.transcripts` de `doctor`, también en la lista de `openapi.yaml` y en `health-model.ts`; `FORGE_DEV_FAKE_HARNESS`; lo que `cli/internal/home/home.go` escribe de todo ello en el `README.md` y el `config.toml` de `~/forge`; el exportador a fichero (su ruta viaja con Settings Sync y no vale en otro equipo) y `server-env-setup` de `cli/internal/harnesscfg/vscode/` (se borra lo que los escribe; lo que los quita se queda, porque lo usan la actualización y `uninstall`) | P4.6 |
| CLI | La parada del daemon a los 30 min en WSL (`--idle-exit`), que mira la actividad de los recolectores | P4.3 |
| Sondas | Los escenarios de `tools/harness-probe/probe.py` que leen ficheros internos | P4.6 |
| Base de datos | `device_status.collectors`, `device_status.backfill`, `user` en el CHECK de `initiator` (antes, la migración pasa a `agent` las filas que lo tengan: las hay si se restauró la copia) y las columnas de turnos de `mv_call_stats`, `mv_session_stats` y `mv_work_units`; y en la ingesta, aceptar el heartbeat de un CLI anterior al corte | P4.7 |
