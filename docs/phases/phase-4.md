# F4 · Telemetría oficial

**Resultado usable:** Forge recibe por OpenTelemetry el uso de Claude Code, opencode, Copilot CLI, VS Code y Codex (terminal y VS Code).

Decisiones: D211 a D215. Diseño: `docs/architecture/12-telemetry.md`. Evidencia: `docs/research/harness-probes.md` › *Viabilidad por sistema*.

## Condición de entrada (D215)

**Ningún paquete empieza hasta que cada herramienta pase en cada sistema**, o el usuario acepte por escrito esa excepción sabiendo qué se pierde. **Cumplida el 2026-12-23** para Claude Code, Codex, Copilot CLI y opencode en los cinco entornos (tabla de *Viabilidad por sistema*), con un receptor de prueba. Excepciones aceptadas:

- **VS Code, agentes Codex y Claude**: sin probar en ningún sistema. Se comprueban con cuenta real en P4.2d, que no se cierra sin ello (2026-12-23).
- **Copilot CLI con la telemetría fijada o apagada por la empresa**: Forge no la recibe. Se avisa de que ese uso no se cuenta y se pierde mientras dure la política (2026-12-23).
- **VS Code, agentes Copilot y Local**: probados solo en Linux, con un modelo simulado. En macOS, Windows y WSL se comprueban en P4.2d, que no se cierra sin ello (2026-12-23).
- **Variable de Copilot CLI**: sin comprobar que sobreviva a un reinicio en macOS, Linux, Windows y WSL. Se comprueba en P4.3b, que no se cierra sin ello (2026-12-23).

Si una de estas comprobaciones falla, se para y decide el usuario. Además, F4 empieza con los bloques 1 a 6 de `phase-5.md` cerrados, y se publica antes de febrero de 2027: VS Code retira entonces el agente Local.

## Orden

Además de su «Lee», cada paquete lee sus filas de § Código que se borra y las decisiones que cita (una fila cada una en `docs/grilling/decisions.md`).

```
CLI       P4.1a ─► P4.1b ─► P4.2a ─┬─► P4.3a ─┐
                                   ├─► P4.2c ─┼─► P4.3b ─┬─► P4.3c ─► P4.6b ─┬─► P4.5 ─► P4.6c ─► P4.7
                                   └─► P4.2b ─┘     ▲    └─► P4.2d ──────────┤             ▲
                                         ▲          │                        │             │
Servidor  P4.4a ─┬───────────────────────┴──────────┘                        │             │
                 └─► P4.4b ─┬────────────────────────────────────────────────┘             │
                            └─► P4.6a ─────────────────────────────────────────────────────┘
```

- F4 va en una rama de integración, también P5.7a y P5.7b: `main` se puede publicar en cualquier momento y la recibe entera en el corte (P4.6c).
- P4.2a va antes de P4.2b, P4.2c y P4.3a, que usan su ejecutor, su espera de la carpeta y `forge hook`. Esas tres pueden ir en paralelo, y también la pista del servidor.
- P4.4a va antes de P4.3b: sin su canal, el CLI descarta los usos de Codex, y sin `tools` en el contrato el servidor rechaza el heartbeat. También antes de P4.2b, que prueba el descarte con su lista de canales.
- P4.2d va después de P4.3b, porque necesita la configuración que instala.
- P4.5 espera también a P4.4b: su servidor de prueba lleva lo de P4.4a y P4.4b.
- P4.6b se queda en su rama, sin fusionar, hasta superar P4.5: de ella sale la última versión previa.
- **Migraciones de `state.db`**: van en una lista ordenada, así que solo las añaden P4.2a, P4.2c, P4.3c y P4.6b, en ese orden. P4.2b y P4.3a no llevan ninguna.
- La parte del CLI y de las sondas de § Código que se borra sigue en su sitio, sin fusionar su borrado, hasta el corte (P4.6b), porque sirve para comparar resultados. Se borra antes lo que esa tabla asigna a P4.3b y P4.3c, que lo sustituyen. La del servidor y la SPA se borra en P4.4a y P4.4b, salvo lo que espera a P4.7.

### P4.1a · Receptor y diario en macOS y Linux

**Objetivo:** recibir y guardar señales sin perder ninguna aunque Forge se caiga.
**Lee:** `AGENTS.md`, `02-architecture.md` (§ Estructura del repositorio), `12-telemetry.md`, `08-cli.md` (§ Comandos, § Daemon, § Servicio, § Centro, § Actualización), `deploy/README.md`, `docs/research/harness-probes.md` (§ Viabilidad por sistema, § Nombres y uniones de las señales), `04-acl.md` (§ Carpeta, repo y rama), `tools/otlp-viability/rx/`.
**Entregables:**
- Primero, con el modelo simulado y las versiones de `otlp-viability.yml`, capturar los registros, atributos, tipos y recurso que envían las cuatro herramientas de terminal, **sin sus valores**, y corregir `12-telemetry.md` si algo no coincide.
- `cli/internal/journal`: tipos, escritor, lector y poda del diario (`12-telemetry.md` § El diario). Reserva ya las clases que escriben los paquetes siguientes.
- `cli/internal/translate/signals`: la lista blanca, un fichero por herramienta (registros, atributos y los conocidos que se ignoran), y un filtro puro. No importa `state.db` ni git: lo usan el receptor, que recibe las tablas como dato y no nombra herramientas, y el daemon.
- `cli/internal/receiver`: escucha OTLP/HTTP JSON y escribe el diario con rotación diaria y 30 días; responde 200 solo tras escribir y sincronizar; `GET /healthz` para saber si el puerto atiende. Nunca abre `state.db`. Cómo se releva es un parámetro: con launchd y systemd se re-ejecuta; con el guardián, sale. Un benchmark mide la sincronización por petición; se agrupan solo si un caso real pasa de 1 s.
- `cli/internal/service`: LaunchAgent con `Sockets` y `.socket` de systemd, con el receptor y el daemon por separado; al instalar el servicio se elige el puerto de la distro (`12-telemetry.md` § Seguridad y privacidad). En Linux sin systemd fuera de WSL, `forge service install` lo dice y falla, y `--ensure` lanza solo el daemon.
- La suite de viabilidad, capaz de usar el receptor real de Forge en lugar del de prueba, con las trazas de Codex activadas; `wsl.sh` recibe el binario de Forge ya compilado. `otlp-viability.yml` se lanza solo a mano (`workflow_dispatch`).
- `ci.yml` pasa los tests de `receiver`, `journal` y `service` también en macOS y Windows.
- `make dev` arranca también el receptor, en otro puerto (`[telemetry] port`), para convivir con un Forge instalado en el mismo equipo; lo nombran las listas de `make dev` de `AGENTS.md` y `deploy/README.md`.
**Aceptación:** la suite pasa entera en macOS, Linux y WSL con systemd **con el receptor de Forge**; ni el email ni ningún texto llegan al diario, y de un atributo desconocido solo llegan su nombre y, si es un número, su valor (también el que viene como texto en un atributo de tokens, y no el de un prompt que sea solo cifras); un span `invoke_agent` de un agente con nombre inventado, y un `chat` de su subagente, no dejan ese nombre en el diario; se rechazan las peticiones con `Origin` y los envíos que no son JSON; disco lleno → no responde 200, tampoco en `/healthz`; muerto o actualizado, vuelve a atender en menos de 2 s; reinstalar el servicio sin cambios no cierra el puerto; un receptor que falla siempre al arrancar no cierra el puerto, tampoco con un systemd anterior a la 255, y al arreglarlo vuelve a atender solo.
**Fuera de alcance:** traducir, Windows, recibir en Linux sin systemd fuera de WSL.

### P4.1b · Guardián para Windows y WSL sin systemd

**Objetivo:** la misma garantía donde el sistema no guarda el puerto.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ El puerto, § Seguridad y privacidad), `08-cli.md` (§ Comandos, § Procesos, § Centro Forge, § Servicio, § Actualización), `tools/otlp-viability/rx/`.
**Entregables:**
- `forge-daemon.exe` como guardián; el mismo guardián en WSL sin systemd (`forge guard`), con arranque desde el shell y desde cualquier comando `forge`. El de `SessionStart` llega con `forge hook` (P4.2a), que hace el mismo `--ensure`, y lo instala P4.3a; aquí se prueba con un hook puesto a mano en una carpeta de configuración temporal.
- `forge update` sin cerrar el puerto, salvo si cambia el propio guardián (al arrancar o tras 10 min sin recibir señales ni avisos de carpeta, aunque el daemon siga preguntando por `/healthz`). En WSL sin systemd, en marcha mientras lo esté la distro.
- `forge daemon --ensure` arranca el guardián aunque el daemon siga vivo; en Windows, los `.old` llevan la versión (`08-cli.md` § Actualización, paso 3), y se borran también los que dejó sin ella el CLI publicado.
- `forge setup` ofrece activar systemd en WSL: enseña las órdenes y no ejecuta ninguna (`08-cli.md` § Comandos).
- `ci.yml` pasa en Windows y macOS los tests del guardián y de `update`.
**Aceptación:** la suite pasa en Windows y en WSL sin systemd con el receptor de Forge; dos actualizaciones seguidas a mitad de sesión, sin reiniciar el equipo, no fallan ni pierden llamadas; si se mata solo el guardián, el siguiente comando `forge` lo arranca; con el guardián vivo y el receptor sin arrancar, `/healthz` no contesta 200; con el disco lleno, los envíos esperan en memoria, `/healthz` no contesta 200 y, al liberar espacio, se escribe todo; con Windows y dos distros a la vez, en red NAT y en *mirrored*, cada Forge recibe lo suyo. La de *mirrored* se prueba en la CI si el runner entra en ese modo (`wslinfo --networking-mode`); si no, a mano en el Windows 11 de P4.5.
**Fuera de alcance:** traducir; que `doctor --fix` cambie de puerto (P4.3c).

### P4.2a · Traductores de Claude Code y Codex

**Objetivo:** convertir sus señales en usos con tarea.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ La idea, § El diario, § Seguridad y privacidad, § Carpeta, § Equivalencias, § Cuando no llega algo), `04-acl.md` (§ ACL de harnesses, § Claude Code, § Codex), `08-cli.md` (§ Comandos, § Daemon, § Centro Forge), `docs/research/harness-probes.md` (§ Nombres y uniones de las señales), D56, D114, D213.
**Entregables:**
- `cli/internal/translate` con la tabla de cada herramienta y su ejecutor (diario → cola), con la espera de la carpeta y el apunte en el diario de la carpeta, el repo y la rama de cada uso. El apunte admite ya las medidas y se busca de las dos formas de `12-telemetry.md` § El diario.
- El ejecutor devuelve por pasada y herramienta lo que P4.3c guarda en `tool_state`: última señal, última señal de trabajo, última llamada, las que esperan y las descartadas por canal, malformados por motivo, atributos desconocidos y la secuencia de Claude Code. Con sus métricas.
- Migración de `state.db`: la tabla `cursors` de `cli/internal/collect` pasa a llamarse `collector_cursors`, y se crean `cursors` (posición y estado por fuente del diario), `waiting_calls` (con todo lo que puede esperar una llamada) y `session_folders`.
- `forge hook` y su ruta en el receptor (`/v1/folder`), con los eventos de Claude Code y una función con la definición de sus hooks. No escribe en la configuración de nadie: los instala P4.3a.
- El daemon ejecuta los traductores solo con `FORGE_HOME`; en un equipo instalado sigue `cli/internal/collect` hasta el cambio de P4.3b. Nunca los dos.
- `model.py` sirve también caché, herramienta y subagente.
- Fixtures con la forma de señales reales, sin datos reales, de las versiones de `otlp-viability.yml` instaladas en una carpeta temporal; después, una pasada con las últimas publicadas, y las diferencias, a `docs/research/harness-probes.md`: entre ellas, si una llamada cancelada de Claude Code puede llegar sin `request_id`, que es su clave.
- `make dev` genera señales falsas de Claude Code por el receptor, sin usar `--fake-collector`.
**Aceptación:** la misma sesión de Claude Code da los mismos tokens con el traductor y con `cli/internal/collect/claudecode` (herramienta, subagente, compactación, reanudar), salvo las sugerencias (`prompt_suggestion`) y los títulos (`generate_session_title`), que solo llegan por telemetría, y las cortadas a mitad, que salen con `estimated`; repetir la traducción no duplica; volver a traducir con un `parserRev` mayor corrige los tokens de un uso cuyo worktree se borró, sin `immutable_changed`; un subagente en su worktree sale con su carpeta; Codex da carpeta y tokens con herramienta, compactación y subagente incluidos, y cada llamada toma la carpeta de su conversación aunque el subagente trabaje a la vez que quien lo lanza; una llamada de Codex cuya herramienta dura varias pasadas espera a su carpeta; su entrada va sin la caché leída ni la escrita; `/v1/folder` rechaza las peticiones con `Origin` y lo que no es JSON; `/clear` no da un hueco en la secuencia de Claude Code.
**Fuera de alcance:** configurar las herramientas.

### P4.2b · Traductores de Copilot CLI y VS Code

**Objetivo:** una llamada de Copilot, un uso, venga de donde venga.
**Lee:** `AGENTS.md`, D58, D60, D66, D187, `12-telemetry.md` (§ El diario, § Seguridad y privacidad, § Activación, § Carpeta, § Equivalencias, § Una llamada), `08-cli.md` (§ Daemon, § Centro Forge), `04-acl.md` (§ ACL de harnesses, § Copilot, § Quién paga en VS Code), `docs/research/harness-probes.md` (§ Nombres y uniones de las señales).
**Entregables:** lector del fichero de Copilot CLI (por posición y vaciado); traductor común de spans `chat`, con los nombres propios del agente Local; `forge hook` con `agentStop` y `sessionEnd`, también el `agentStop` de un subagente, comprobando qué trae `parentAgentId` si un subagente lanza a otro (si la herramienta lo permite), y la definición de esos hooks, que instala P4.3a (si P4.3a va antes, la añade P4.2b a `harnesscfg`); regla contra el doble conteo, con el `origin` del diario; de quién es cada llamada de Copilot (`04-acl.md` § Copilot); quién paga Claude y Codex dentro de VS Code, según su código. En la suite, el caso `rotate` pasa a `truncate`, con el lector de Forge, y se añade `quiet`: una sesión abierta en la que nadie escribe. Todo con el modelo simulado, donde Copilot va con una clave propia, y fixtures: la suite compara lo traducido antes de filtrar por canal.
**Aceptación:** mismos tokens y créditos que `cli/internal/collect/copilotcli` (los créditos, y que toda llamada con cuenta real trae nano AIU, con una pasada de `probe.py copilot otel` si el usuario autoriza su cuenta; si no, los créditos en P4.5 y el nano AIU en P4.2d); vaciar el fichero con una sesión abierta no pierde nada, salvo la ventana de D187; una respuesta de más de 60 s sale con su carpeta; un `/compact` sin aviso posterior sale a las 24 h con la carpeta del anterior de su sesión; tres subagentes seguidos no cuentan como sesiones sin señales; lo que la extensión de VS Code deja en el fichero no se cuenta si llegó por el puerto, y se cuenta si solo está ahí; con la lista de canales real (`channels.json` de `contracts/fixtures/`, de P4.4a), para Copilot CLI, el agente Copilot y el Local: con nano AIU se encola aunque el proveedor sea `anthropic`; sin él, con otro proveedor o con `server.address` se descarta y suma en el contador de su canal, sin contar como malformada; y con `github`, sin nano AIU ni `server.address`, se encola sin créditos; el valor de `server.address` no llega al diario; las sugerencias de edición y las llamadas sin tokens que fallaron o se cortaron no cuentan como malformadas, y una sin tokens ni señal de fallo, sí; el agente Local da el esfuerzo y los subagentes, y con un remoto de alias SSH, el repo real.
**Fuera de alcance:** cuentas reales en VS Code (P4.2d); Remote-SSH (D76).

### P4.2c · Traductor de opencode

**Objetivo:** opencode v2 completo, con la compactación.
**Lee:** `AGENTS.md`, `12-telemetry.md` (§ El diario, § Carpeta, § Equivalencias), `04-acl.md` (§ ACL de harnesses, § opencode), `08-cli.md` (§ Daemon, § Centro Forge), `docs/research/harness-probes.md` (filas `otel-total`, § Comportamientos que el diseño da por hechos y § Nombres y uniones de las señales).
**Entregables:**
- Primero, una sonda con la versión de `otlp-viability.yml` de lo que falta por ver de la compactación en segundo plano: qué spans y qué total deja una que se corta o falla a mitad, y una cuyo resumen opencode sustituye por otro. Con lo que salga se fija `04-acl.md` § opencode.
- Traductor; carpeta, modelo con su proveedor, esfuerzo y sesión padre con `session.get`; compactación = total de la sesión − lo ya contado, con la sesión libre (`04-acl.md` § opencode); el apunte en el diario de las medidas y el `parserRev` de cada uso.
- Las tablas `session_totals` y `session_calls` de `state.db`, y la lectura de `activated_at.opencode` en `settings`, que rellena P4.3b: los tests la ponen a mano.
- La búsqueda del binario de opencode, también con el `PATH` mínimo de launchd, y las preguntas a su servicio, en `cli/internal/harnesscfg/opencode`.
**Aceptación:** el total por sesión coincide con el de opencode en tokens y coste, con herramienta, subagente y compactación a mano, automática y en segundo plano; una en segundo plano que dura más que una pasada sale una sola vez; un resumen preparado cuenta aunque no se use, y aprovecharlo después no cuenta otra vez; una compactación que no gastó no genera uso ni deja nada pendiente; una llamada sin tokens que falló o se cortó no cuenta como malformada, y una sin tokens ni señal de fallo, sí; una sesión empezada antes de activar la telemetría no mete su gasto anterior, y sin hora de activación guardada tampoco; dos compactaciones en una sesión, y un mensaje sin compactar, dan cada gasto una sola vez; volver a traducir una sesión que ha compactado no cambia su total, tampoco con una tabla que cambia sus tokens, y la siguiente compactación no cuenta nada dos veces; un total menor que lo ya contado no genera uso y se cuenta como malformado una sola vez; con el servicio de opencode parado, espera hasta 24 h y no inventa; sin compactación, solo faltan los títulos (el 0,05 %, D101).
**Fuera de alcance:** opencode v1.

### P4.2d · VS Code con cuenta real

**Objetivo:** comprobar en equipos reales lo que el modelo simulado no enseña de VS Code (D215).
**Lee:** `AGENTS.md`, D60, D76, D213, D215, `12-telemetry.md` (§ Seguridad y privacidad, § Activación, § Carpeta, § Equivalencias, § Una llamada), `04-acl.md` (§ Copilot, § Quién paga en VS Code, § Codex), `docs/research/harness-probes.md` (§ Viabilidad por sistema, § Nombres y uniones de las señales).
**Entregables:** una guía corta por sistema para que el usuario haga las pruebas en una sola sesión, con la configuración que instala P4.3b; las correcciones que salgan en los traductores, la lista blanca y la activación; los resultados en `docs/research/harness-probes.md`. Qué se mira:
- El agente Local: sus nombres de créditos, caché, proveedor, esfuerzo, subagente (con su sesión padre) y compactación, qué trae una llamada que falla o se corta, la forma de su repo, y que envía en JSON sin fijar el protocolo. Si lanza el hook `agentStop` de `~/.copilot/hooks`, con qué sesión (tiene que ser la `gen_ai.conversation.id` de sus llamadas), y si lanza también los de `~/.claude/settings.json` (`chat.useClaudeHooks`): serían avisos de Claude Code con una sesión que no es suya.
- Claude: que `anthropic.custom_base_url` dice quién paga (`vscodePayer` en `cli/internal/translate`), con un modelo del grupo Copilot y otro del grupo Anthropic (sin una cuenta con ese grupo, la excepción la acepta el usuario), y si trae `request_id`. Con el del grupo Anthropic, también con un `ANTHROPIC_BASE_URL` propio en el entorno de VS Code: según su código, Forge lo cargaría a Copilot.
- Codex: con qué se distingue de la terminal.
- La regla de `04-acl.md` § Copilot, en Copilot CLI y en los agentes Copilot y Local: que toda llamada servida por GitHub trae nano AIU, también con un modelo de Claude (sin él, `server.address` la descartaría), y que ninguna con una clave de la persona se cuenta como de GitHub.
- Remote-WSL: si los ajustes de máquina de la distro valen para los agentes Copilot, Codex y Claude, y si el agente Local hereda allí la variable de Copilot CLI. Si no la hereda, Forge la escribe en el entorno del servidor de VS Code de la distro.
**Aceptación:** **con una cuenta real de Copilot en VS Code, en macOS, Windows y WSL** (si algo falla, parar y decidir, D215): los agentes Copilot, Codex, Claude y Local dan cada llamada una sola vez, con su carpeta (en Local, su repo y rama) y con quien la paga; si Claude no trae ahí `request_id`, se fija de qué sale su clave; Remote-WSL también, o queda como excepción aceptada.
**Fuera de alcance:** Remote-SSH (D76).

### P4.3a · Configurar cada herramienta y deshacerlo

**Objetivo:** poner la telemetría de cada herramienta en su configuración, y dejarla como estaba al desinstalar.
**Lee:** `AGENTS.md`, D30, D211, `12-telemetry.md` (§ Seguridad y privacidad, § Activación, § Carpeta, § Cuando no llega algo), `08-cli.md` (§ Comandos, § Servicio, § Centro Forge, § Desinstalación, § Configuración de harnesses), `docs/research/harness-probes.md` (§ Viabilidad por sistema, § Nombres y uniones de las señales).
**Entregables:**
- Primero sale de `cli/internal/collect` lo que no es recogida: a `cli/internal/harnesscfg`, los tipos de herramienta, detección y comprobación; a `cli/internal/translate`, el contexto, las fechas, las comprobaciones de sentido y las relecturas; a un paquete propio, la comparación de versiones. Así P4.6b borra la carpeta sin tocar a nadie más.
- `harnesscfg` para las cinco herramientas, con los hooks que definen P4.2a y P4.2b, y `uninstall`, que lo deshace. El TOML de Codex se edita por líneas y se relee antes de escribirlo; si su `[otel]` no se entiende, no se toca y se dice qué escribir.
- Detección de otro destino (un `OTEL_EXPORTER_OTLP_ENDPOINT` ajeno lo es también para VS Code, `12-telemetry.md` § Activación), y de la telemetría fijada por la empresa (`managed`, solo si se ve en su fichero de política, como el de Copilot CLI; si no se ve, sus sesiones sin señales son `sessions_without_signals`).
- Con la batería, en un contenedor: la política de empresa de Claude Code (`managed-settings.json`) y de Codex (`managed_config.toml`), y si Copilot CLI envía a los dos sitios con un `OTEL_EXPORTER_OTLP_ENDPOINT` ajeno. Si una herramienta no respeta su política como está documentado, no usa `managed`.
**Aceptación:** instalar y desinstalar deja los ficheros como estaban, byte a byte, también con comentarios, comas finales o sin fichero previo; tras desinstalar, editar y reinstalar, desinstalar devuelve lo editado; el bloque de la variable de Copilot CLI y el de arranque de Forge conviven en el mismo fichero del shell y cada uno sale sin tocar el otro; quien ya tiene un destino de OTel lo conserva; con la configuración ya buena no se escribe nada ni se para el servicio de opencode, y con una sesión respondiendo tampoco.
**Fuera de alcance:** configuración impuesta por la organización; activarla sola (P4.3b).

### P4.3b · Activar al instalar y al actualizar

**Objetivo:** que nadie tenga que configurar nada a mano.
**Lee:** `AGENTS.md`, D56, `12-telemetry.md` (§ El diario, § El puerto, § Seguridad y privacidad, § Activación, § Carpeta, § Cuando no llega algo), `04-acl.md` (§ opencode), `08-cli.md` (§ Comandos, § Daemon, § Errores y telemetría propia, § Centro Forge, § Servicio, § Actualización, § Configuración de harnesses), `11-insights.md` (§ 8), `docs/research/harness-probes.md` (§ Viabilidad por sistema).
**Antes de empezar:** el usuario pregunta a quien administra la organización de GitHub si tiene fijada la telemetría de Copilot CLI, y mira su log de arranque en un equipo con cuenta corporativa. Si está fijada para todos, decide él: pedir que se retire o publicar sin Copilot CLI. La excepción aceptada cubre solo un caso aislado.
**Entregables:**
- `forge setup` y la actualización activan las cinco herramientas, solo si el puerto atiende: en Linux sin systemd fuera de WSL, ninguna; servicio y configuración al día tras actualizar (`08-cli.md` § Actualización, paso 7). En WSL sin systemd, el daemon nuevo lanza el guardián y sale.
- `forge setup` y `forge status` piden la orden que reinicia el proceso de fondo de Codex (`12-telemetry.md` § El puerto no se cierra nunca). Forge no la ejecuta.
- Si Forge no puede cambiar la configuración de una herramienta, `forge setup` y `forge doctor --fix` enseñan también lo que hay que escribir en ella (`Write`, en `harnesscfg.ManualError`), sin partir sus líneas. Lo que hay que corregir ya lo dicen (P4.3a).
- Aviso a la persona tras actualizar, con lo que se ha configurado, y la hora en que se activó cada herramienta (`activated_at.<toolKind>`; `04-acl.md` § opencode).
- Un equipo que se actualiza tiene siempre una fuente y nunca dos (`cli/internal/activation`, con su sitio en `settings`): `cli/internal/collect` sigue leyendo hasta que el puerto atiende, hace su última pasada, se configuran las herramientas y el daemon pasa a ejecutar solo los traductores. Esa pasada es siempre del daemon: `forge setup` y `forge doctor --fix` esperan a que la haga, y si no puede leer algo, se repite, hasta cinco seguidas. A quien dice «Ahora no» le siguen leyendo. En uno nuevo, solo traductores. `resync` sobre el diario.
- El daemon no exporta su propia telemetría al receptor (`08-cli.md` § Errores y telemetría propia).
- Se borra la parada a los 30 min en WSL, que depende de ese código: sin él, el daemon se pararía con gente trabajando.
- Pruebas de activación con las herramientas reales: en Linux, en `ci.yml`; en macOS, Windows y WSL, en `otlp-viability.yml`, a mano antes de cada previa de P4.5 y del corte. En macOS y Windows se mira además, con la interfaz de Codex abierta y cerrada antes de activar, si queda el proceso de fondo y si esa orden basta. Copilot, que con el modelo simulado va con una clave propia, se da por bueno si suma en el contador de descartados: ese modelo no informa de nano AIU si no se le pide (`CREDITOS`), porque con él la llamada contaría como de GitHub.
**Aceptación:** en un equipo limpio, tras `forge setup` y reiniciar la herramienta (en Copilot CLI, la aplicación del terminal; en Codex, su proceso de fondo), llega el primer uso de cada una; un equipo con la última versión anterior a F4, actualizado solo por `minCliVersion`, recibe el primer uso de cada herramienta sin ejecutar `forge setup`, también en WSL sin systemd; en Linux sin systemd fuera de WSL no se activa ninguna, y se dice; `resync` desde un día recupera un uso de las 00:30 de ese día en Madrid; actualizar Forge no para el servicio de opencode si su configuración ya es la buena, ni corta una respuesta si no lo es; la variable de Copilot CLI sobrevive a un reinicio en macOS, Linux, Windows y WSL (**sin probar aún**: si falla en alguno, parar y decidir, D215). El usuario reinicia un Mac y el PC con Windows y su WSL, con una guía de una página; Linux se comprueba con un contenedor con systemd arrancado de cero, y uno de escritorio, solo si alguien del equipo lo usa (si no, el usuario acepta la excepción).
**Fuera de alcance:** los estados y sus avisos (P4.3c).

### P4.3c · Estado de cada herramienta y avisos

**Objetivo:** que se note cuando no llega algo, y qué hacer (D104).
**Lee:** `AGENTS.md`, D104, `12-telemetry.md` (§ El puerto, § Seguridad y privacidad, § Activación, § Equivalencias, § Cuando no llega algo), `08-cli.md` (§ Comandos, § Daemon, § Centro Forge, § Configuración de harnesses), `11-insights.md` (§ 7, § 8).
**Entregables:** el daemon calcula el estado de cada herramienta con lo que devuelve el ejecutor de P4.2a, lo guarda en `tool_state`, lo envía en `tools` del heartbeat y lo enseña en `forge status`, la statusline, el toast y `forge context --json`; `doctor` y `doctor --fix` con los dos estados de D104 y qué hacer según el motivo (`11-insights.md` § 7), con la comprobación `tool.<toolKind>`; con el puerto ocupado en WSL, `doctor --fix` elige otro y reaplica la configuración; el aviso cuando la persona o la empresa envían la telemetría a otro sitio, y el de reiniciar una herramienta recién activada (`11-insights.md` § 8), también en `doctor`, que en Codex da la orden exacta; los textos de Codex en `11-insights.md` § 7 («Sin usos todavía», también en Ajustes) y § 8, porque cerrarlo y abrirlo no basta: la statusline y el toast remiten a `forge status`; los plazos de `[telemetry]` en `config.toml`.
**Aceptación:** un test por motivo de `12-telemetry.md` § Cuando no llega algo, con su prioridad y su vuelta a `ok`; `state`, `reason` y `since` siempre coherentes en el heartbeat, porque el servidor solo valida tipos y valores; quien ya tiene un destino de OTel ve el aviso, que no cuenta como problema; una herramienta instalada después sale como `config_missing` y `doctor --fix` la activa; mientras se espera a que opencode quede libre, su estado es `ok` y `doctor` dice que falta activarlo; con Codex recién activado, ningún aviso manda solo cerrarlo y abrirlo.
**Fuera de alcance:** las pantallas (P4.4b), salvo ese texto de Ajustes.

### P4.4a · Contrato y servidor

**Objetivo:** que el contrato y el servidor sean los del diseño (D104, D212, D213).
**Lee:** `AGENTS.md`, D58, D104, D212, D213, `contracts/README.md`, `06-valuation.md`, `07-data-model.md` (§ usage, § identity, § Vistas de lectura), `09-api-spa.md` (§ API REST), `11-insights.md` (§ 2, § 3, § 4, § 7, § 8, § 9), `12-telemetry.md` (§ Equivalencias, § Cuando no llega algo).
**Entregables:**
- Contrato: `initiator` documentado con `agent`, `subagent` y `compaction`; `user`, que solo emite un CLI anterior, se sigue aceptando y se guarda como `agent` (v1 solo cambia de forma aditiva, D112). `tokens.reasoning` no cambia en el schema: los traductores mandan 0 (D111). `make gen` y ejemplos.
- Migración: suscripción de Codex (`paid_by_company`) y sus dos canales, `codex` + `openai` → Codex y `codex` + `github-copilot` → Copilot; los de `copilot_cli` y `copilot_vscode` pasan del comodín `*` a `github-copilot`, lo único que envía el CLI publicado, para que una clave de la persona no se cobre a Copilot (D58); columna `device_status.tools` con los estados de D104. Las columnas (también las de las vistas) y los valores que § Código que se borra deja para P4.7 siguen aquí sin uso: la imagen anterior los lee si hay que volver atrás (D125). Las dos de `device_status` salen de `schema.ts`, para que la imagen del corte no las nombre, y su `DROP` se borra a mano de la migración: lo lleva P4.7.
- `channels.json` en `contracts/fixtures/`: la respuesta de `GET /v1/ingest/channels` con las migraciones aplicadas. Un test del servidor exige que sean iguales, y con ella prueba el CLI su filtro (P4.2b).
- `openapi.yaml` fija la forma de `tools` en el heartbeat y la comprobación `tool.<toolKind>` de `doctor`, que usa P4.3c; las que envía un CLI anterior se quedan en la lista. Una combinación rara de `state`, `reason` y `since` no rechaza el heartbeat: ese equipo se quedaría sin `minCliVersion`.
- El heartbeat de un CLI anterior se acepta (sin `tools` y con campos que se ignoran) y recibe `minCliVersion`: es lo que hace que se actualice solo.
- Vistas, reglas (R1, R2, R4, R5) y API como en `07-data-model.md`, `09-api-spa.md` y `11-insights.md`; «Codex» con su nombre en el comentario de la PR (`server/src/main/pr-comment.ts`).
- Se borra la parte del servidor de § Código que se borra.
**Aceptación:** un uso de Codex de terminal vale 0 € y muestra su tarifa API; no suma en el informe del cliente; el Codex de VS Code va a Copilot; `copilot_cli` y `copilot_vscode` van a Copilot con `github-copilot` y no tienen suscripción con `anthropic`, y `GET /v1/ingest/channels` no publica su comodín; un CLI anterior sigue mandando su heartbeat y sus usos; el heartbeat se guarda con esas dos columnas en la tabla y sin ellas; `grep` sin restos de esa lista en `server/`, salvo `server/drizzle/` y lo que espera a P4.7.
**Fuera de alcance:** las pantallas. De la SPA solo se cambia lo justo para que compile y pase sus tests con el cliente regenerado; los textos que quite salen a la vez de `TEXTS` en `tools/doc-audit/check.py`.

### P4.4b · SPA

**Objetivo:** que las pantallas sean las de `09-api-spa.md`.
**Lee:** `AGENTS.md`, `DESIGN.md`, `docs/design/visual-direction.md`, `09-api-spa.md` (§ Pantallas), `11-insights.md` (§ 4, § 5, § 7, § 8, § 9, § 12).
**Entregables:** Salud y Ajustes con «No llega telemetría» y «Faltan llamadas»; Primeros pasos con sus tres pasos; Codex con su nombre y a 0 €. Se borra la parte de la SPA de § Código que se borra. Los textos quedan como en `11-insights.md`. Los que sobran hoy y ve el comprobador están en `TEXTS` de `tools/doc-audit/check.py`, «se borran en P4.4b», y esa lista acaba vacía; los que no ve, en el último apartado de este fichero.
**Aceptación:** e2e en verde; `make audit` revisado en claro, oscuro y móvil.
**Fuera de alcance:** rediseñar pantallas.

### P4.5 · Prueba en equipos reales

**Objetivo:** ver que funciona fuera de la CI antes del corte.
**Lee:** `AGENTS.md`, este fichero, `docs/research/harness-probes.md` (§ Viabilidad por sistema), `deploy/README.md`.
**Entregables:**
- Tres versiones previas del CLI, firmadas con la misma clave y publicadas en un repositorio de releases aparte, contra un servidor de prueba con lo de P4.4 que lee ese repositorio (`FORGE_CLI_RELEASES_REPO`): el servidor publicado no las ve. La tercera sale de la rama de P4.6b, sin fusionar. El repositorio lo crea el usuario; las compila y firma un workflow temporal, que se borra al acabar. Antes de cada una pasa `otlp-viability.yml` entero.
- El servidor de prueba lleva su propia BD y va **sin** `REDMINE_URL` ni `GITHUB_APP_ID`: con ellas escribiría en las horas y en las PRs reales, y para comparar lo contado no hacen falta.
- La comparación con lo que cuenta cada herramienta: un comparador aparte, compilado de un commit que aún tiene `cli/internal/collect`, para Claude Code, Copilot CLI y opencode; los ficheros de sesión de Codex, para Codex; a mano, VS Code. No se fusiona.
- Una guía corta para el PC con Windows (y su WSL) del usuario, con la red *mirrored* si la CI no pudo probarla (P4.1b): un script cambia `.wslconfig`, comprueba que cada `GET /healthz` contesta con su id y lo deja como estaba. Avisa antes de que `wsl --shutdown` cierra todas las distros.
- Resultados anotados.

**Cómo se entra y se sale.** Con F5 publicada. Antes de empezar, con la cola vacía (con usos pendientes de producción, `forge login` no entra en otro servidor, D217), `forge uninstall` (conserva `~/forge`) y se copia la carpeta; después se instala la primera de las previas con `FORGE_URL` hacia el servidor de prueba, que queda guardado en `config.toml`, y se entra con la misma cuenta. Al acabar, `forge uninstall`, se vuelve a poner esa copia, porque el CLI publicado no abre el `state.db` de las previas, y se instala la versión publicada: recupera de los ficheros de las herramientas el uso de esos días y lo manda a producción, salvo el de VS Code y el de Codex, que no sabe leer de ahí.

**Aceptación:** un día de trabajo real en Mac, Windows y WSL, uno por sistema, en el que Forge cuenta lo mismo que cada herramienta, también los créditos de Copilot CLI, con un reinicio del equipo y las dos actualizaciones de Forge por medio, estas sin reiniciar entre ellas; al volver a la versión publicada, producción recibe el uso de ese día (salvo VS Code y Codex) sin duplicar nada.
**Fuera de alcance:** publicar para todos.

### P4.6a · Servidor y SPA preparados para el corte

**Objetivo:** que mover `FORGE_LAUNCH_DATE` y borrar los usos no estropee lo que se conserva (D214).
**Lee:** `AGENTS.md`, D192, D200, D214, D218, `07-data-model.md`, `06-valuation.md` (§ Cierre), `09-api-spa.md` (§ API REST, § Pantallas), `11-insights.md`, `DESIGN.md`, `docs/design/visual-direction.md`.
**Entregables:**
- El cálculo de ajustes (`period-close.ts`) salta los meses anteriores a `FORGE_LAUNCH_DATE`: si no, el primer cierre restaría entero lo borrado.
- Los meses cerrados anteriores a `FORGE_LAUNCH_DATE` siguen en Cierre de mes con su informe, en solo lectura: reabrirlos da 409 `before_launch`, porque sin sus usos no se podrían volver a cerrar. La SPA no ofrece «Reabrir» en ellos ni enseña «Días por persona», que se lee de los usos y diría que nadie ha usado IA. En Proyectos tampoco enseña el gasto por día si el periodo incluye alguno de esos meses: el total sale del snapshot y el día, de los usos borrados. La API lo indica con dos campos nuevos en `openapi.yaml`: `beforeLaunch` en cada mes de `GET /periods`, que mira también el aviso de «Cambiar de cliente» (esos meses no tienen ajustes), y `withDays` en `GET /dashboards/projects`, que ven también quienes no son managers.
- `reporting.prComment` no toca las PRs creadas antes de `FORGE_LAUNCH_DATE`: sin sus usos, dejaría a 0,00 € comentarios ya publicados en GitHub.
- La ingesta rechaza, contándolos (`before_launch`), los usos anteriores a `FORGE_LAUNCH_DATE`: la cola de un CLI sin actualizar no vuelve a meter lo borrado. El motivo se añade a `RejectReason` en `openapi.yaml`.
- La ingesta rechaza solo el uso que no vale. Un carácter NUL en cualquiera de sus textos (`tool.version`, por ejemplo) es motivo `invalid`: Postgres no lo admite, el lote entero daría un 500 y ese equipo lo reenviaría siempre.
- Las conexiones de `forge-worker` a la BD llevan su nombre (`application_name`), para que el script del corte sepa si sigue en marcha.
**Aceptación:** con una BD con meses cerrados, `FORGE_LAUNCH_DATE` después de ellos y sin sus usos: el primer cierre posterior no trae ajustes de meses anteriores, y esos meses siguen en la lista con su informe y no se reabren; un uso anterior a la fecha se rechaza con su motivo y uno del propio día entra; en un lote con un NUL en un texto, ese uso sale en `rejected` y los demás entran; el comentario de una PR anterior no cambia; e2e en verde y `make audit` revisado.
**Fuera de alcance:** mover la fecha y borrar (P4.6c); el CLI (P4.6b).

### P4.6b · CLI sin el código sustituido

**Objetivo:** que el CLI que se publica en el corte no lleve nada de lo que F4 sustituye.
**Lee:** `AGENTS.md`, D113, D214, D218, `08-cli.md` (§ Daemon, § Centro Forge, § Actualización), `docs/research/harness-probes.md` (§ Cómo se usa).
**Entregables:** en su rama, **sin fusionar hasta superar P4.5**, de la que sale la última previa:
- Se borra la parte del CLI y de las sondas de § Código que se borra.
- El daemon borra de los equipos, al actualizarse (`08-cli.md` § Actualización, paso 7), las carpetas que se quedan sin uso: solo dentro de `~/forge`, nunca con `FORGE_HOME` y después de quitar el exportador a fichero de VS Code. Si un fichero está en uso, lo repite en otra pasada.
- El CLI borra de su cola los rechazados por `before_launch`, sin pasarlos a `dead_letter`: no son un fallo, y dejarían un aviso permanente en `doctor` y en Salud (D218). Al arrancar por primera vez, borra también de `dead_letter` los que apartó el anterior, que envía su cola antes de actualizarse; después de tomar `daemon.lock`, sin migración.
**Aceptación:** `grep` sin restos de esa lista en `cli/`, `tools/` y `apphost/`; un `state.db` de la última versión publicada se abre y conserva cola, dispositivo y ajustes; tras actualizar no quedan esas carpetas y el diario sigue; las sondas que quedan pasan contra `tools/otlp-viability/model.py`.
**Fuera de alcance:** publicar.

### P4.6c · Corte

**Objetivo:** publicar para todos los equipos y empezar de cero (D214).
**Lee:** `AGENTS.md`, D192, D200, D214, D218, `deploy/README.md`, `10-cross-cutting.md` (§ Despliegue), `07-data-model.md`, `05-attribution.md`, `06-valuation.md` (§ Cierre), `08-cli.md` (§ Daemon, § Actualización), `09-api-spa.md` (§ API REST).
**Entregables:**
- Un script que se ejecuta a mano y comprueba (`check`) o borra (`apply`): usos y sesiones, valoraciones y pendientes de valorar, imputaciones, asignaciones manuales, contextos activos, y días de Horas con sus líneas y confirmaciones, también los del propio día. Se conservan `time_entry_exports`, el registro de lo ya enviado a Redmine, y los meses cerrados con sus snapshots. No borra nada si ve conexiones de `forge-worker`; él se identifica con otro nombre.
- La PR del corte: `FORGE_LAUNCH_DATE` del AppHost, `make publish` y su valor en `10-cross-cutting.md` § Despliegue. Preparado también, el compose de vuelta atrás, con la fecha anterior.
- Un ensayo antes del día, que hace o autoriza el usuario: la copia de producción restaurada en un Postgres local, sin `REDMINE_URL` ni `GITHUB_APP_ID` y sin arrancar `forge-worker`; se ejecutan `check` y `apply` y se borra. Vale como prueba trimestral (`deploy/README.md`, «Restaurar una copia»).
- Publicación del servidor y del CLI (`FORGE_MIN_CLI_VERSION`), en el orden de más abajo, y el borrado.

**Cuándo:** el primer día laborable con P4.5 superada, P4.6b fusionada, F5 publicada, `2027.yaml` cargado, el mes anterior cerrado y los días confirmados, y siempre antes de febrero de 2027.

**Orden del corte**, todo a primera hora del mismo día:
1. Copia de seguridad, recuentos y confirmación del usuario.
2. `make publish` con la `FORGE_LAUNCH_DATE` de ese día, y el compose copiado y levantado en el servidor **antes** de etiquetar `server-v*`, que se despliega sola. Se levanta con la versión en uso, y `FORGE_TAG` se fija a la nueva cuando su imagen está publicada, antes del paso 3. Se comprueba que `forge-api` y `forge-worker` corren con la imagen y la fecha nuevas: con la fecha anterior se admitirían usos viejos y, tras borrar, quedarían a 0,00 € los comentarios de PRs recientes.
3. Con `forge-worker` parado, el borrado en una sola transacción, con un script que se ejecuta a mano. En esa transacción, con `daily_timesheets` y `time_entry_exports` bloqueadas, el script repite antes las comprobaciones de la aceptación, porque entre los pasos 1 y 3 la gente sigue confirmando: filas `pending` o `failed` de días confirmados, días pasados con uso sin confirmar y días confirmados del propio día del corte. Si sale algo que no está en la lista que aceptó el usuario, no borra nada, se arranca `forge-worker` y se vuelve al paso 1; si el corte se deja para otro día, se vuelve a la imagen (`FORGE_TAG`) y al compose anteriores, porque no hay nada borrado (D125), y con ellos se pide relectura desde la víspera, una por herramienta (Salud): lo rechazado mientras tanto no se reenvía solo, y lo de VS Code no se recupera. Nunca una migración: `forge-api` la aplicaría al arrancar, sin confirmación.
4. Se arranca `forge-worker`.
5. Se etiqueta `cli-v*` y, cuando el servidor ya sirve esa versión, se sube `MIN_CLI_VERSION`: publicado antes de borrar, se perderían sus primeros usos.

Tras borrar no se vuelve a una imagen anterior a esta (excepción a D125): pondría a cero los comentarios y publicaría ajustes de lo borrado. Se corrige hacia delante o se restaura la copia del paso 1 (`deploy/README.md`, «Restaurar una copia»). Antes del paso 5, con la copia vuelven también la imagen y el compose anteriores, porque no hay nada borrado. Después del paso 5 se mantiene la imagen nueva, porque la anterior rechaza el heartbeat de los CLI ya actualizados, pero con el compose publicado otra vez con la `FORGE_LAUNCH_DATE` de antes del corte: los usos han vuelto y sus meses se tienen que poder cerrar.

**Aceptación:** **antes de borrar se pide confirmación al usuario**, con la copia de seguridad hecha y la salida de `check` delante, con el recuento de lo que se borra y las listas de lo que se pierde, también vacías: ningún agente ejecuta `apply` sin ese sí; clientes, proyectos, suscripciones, personas, dispositivos, claves y datos de GitHub, intactos; antes de borrar no queda en `time_entry_exports` ninguna fila `pending` ni `failed` de un día confirmado, o el usuario acepta la lista de las que se pierden (sin su día, no se envían nunca); cada persona ha confirmado sus días pasados con uso, también la víspera, o el usuario acepta la lista de los que quedan (sin sus usos no se pueden confirmar y sus horas no llegan a Redmine); volver a confirmar el día del corte no duplica horas en Redmine; el corte se hace a primera hora, antes de que nadie confirme ese día: reconfirmar un día ya enviado, sin sus usos anteriores, bajaría o borraría sus horas en Redmine; el primer cierre posterior no trae ajustes de meses anteriores al corte; `FORGE_LAUNCH_DATE` pasa al día del corte, así que los meses anteriores no se cierran. **Consecuencia que hay que recordar al pedir la confirmación:** si queda sin cerrar algún mes anterior al del corte (diciembre de 2026 incluido), se queda sin cierre ni informe de cliente; y las PRs abiertas ese día no suman en su comentario lo que gasten después; las issues en curso solo cuentan lo que gasten desde ese día, y rebajan «lo normal» de su tipo durante 6 meses; Issues y Equipo empiezan vacíos, ningún tipo tiene referencia hasta que se entreguen 10 issues suyas con uso posterior al corte, y los contextos de `forge use` se borran; y, si el corte no cae en día 1, ese mes sale incompleto en el informe y en Proyectos: su gasto empieza ese día y sus horas de Redmine son las del mes entero.
**Fuera de alcance:** recuperar uso anterior al corte.

### P4.7 · Limpieza posterior al corte

**Objetivo:** borrar lo que D125 obliga a mantener una versión más.
**Lee:** `AGENTS.md`, D125, `07-data-model.md` y el último apartado de este fichero.
**Entregables:** la migración y el código de las filas de P4.7 de § Código que se borra. Las vistas que rehace siguen saliendo de `v_session_roots`.
**Aceptación:** al menos una semana desde el corte, sin incidencias; ningún dispositivo **sin revocar** por debajo de `FORGE_MIN_CLI_VERSION` antes de empezar: después, su heartbeat se rechazaría y no se actualizaría solo (a uno que no se conecta se le avisa y, si en una semana no vuelve, el usuario lo revoca o lo autoriza; su dueño entra otra vez con `forge login`, D123); el usuario confirma la publicación; tests en verde; § Código que se borra, vacío.
**Fuera de alcance:** quitar `user` del contrato (v1 solo cambia de forma aditiva, D112).

## Código que se borra

El único sitio, aparte de las comparaciones y los pasos de traslado de P4.2a, P4.2b, P4.3a, P4.3b y P4.5, donde se nombra lo que hay en el repositorio y no está en el diseño. Al fusionar P4.6b solo queda lo de P4.7, y al cerrar P4.7, nada.

| Dónde | Qué | Paquete |
|---|---|---|
| Servidor | `notRereadable` y la lista `known` sin `codex` de `server/src/main/health.ts`; estados `untested` y `paused`; la retención por herramienta de `server/src/main/health.ts`; turnos y la regla de esfuerzo en turnos cortos (`reading-rules.ts`, consultas y `openapi.yaml`); el paso de recuperación del mes en `onboarding.ts` | P4.4a |
| SPA | Los textos y pantallas de lo anterior (`onboarding-model.ts`, `health-model.ts`, `settings-model.ts`, `period-close-model.ts`, `work-unit-text.ts`); `VSCODE_CHECKS` de `health-model.ts` y sus textos; en `health.tsx`, «Si un recolector leyó mal…»; en `settings-model.ts`, «Leyendo»; en `onboarding.tsx`, la recuperación del mes, también en `web/e2e/onboarding.spec.ts`; en el ejemplo y la lista de Privacidad de `settings.tsx`, `initiator: "user"` y «tú» como origen de una llamada (D89); «Turnos» en `team-model.ts` y `work-item-model.ts`; «Los equipos desde los que Forge lee tu uso.» en `settings.tsx` y «Los dispositivos vuelven a leer lo que ya leyeron…» en `health.tsx` | P4.4b |
| CLI | En `cli/internal/harnesscfg/vscode/`, el exportador a fichero (su ruta viaja con Settings Sync y no vale en otro equipo), `server-env-setup` y `KeyAgentHostEnabled` como valor prohibido. En `fileexporter.go`: `CheckSettings`, `CheckServerEnv` y `KeyAgentHostEnabled` se van en P4.3c, con las comprobaciones que los usan; `OutFile` y lo que quede del fichero, en P4.6b, con `cli/internal/collect`. Lo que los quita se queda, porque lo usan la actualización y `uninstall` | P4.3c y P4.6b |
| CLI | Los estados `paused` y `untested` en `internal/{ctxcache,daemon,doctor,hint,tui,harnesscfg/opencode}` y `Collectors` en `internal/api`; las comprobaciones `collector.<toolKind>`, `vscode.settings`, `vscode.server_env`, `vscode.agent_host`, `vscode.telemetry_file`, `vscode.telemetry_size`, `vscode.ssh_remote` y `claude_code.transcripts` de `doctor`. Que Remote-SSH queda fuera lo dice `forge setup`, con un texto fijo (D76) | P4.3c |
| CLI | El paso de los recolectores a la telemetría en `cli/internal/activation/source.go` (`usage_source` en `settings`, `Stage.Collecting`) y quien lo usa: `cli/internal/daemon`, que hasta entonces lee con ellos, y `cli/internal/cli`. La lista está en `cli/internal/collect/uses_test.go` | P4.6b |
| CLI | `cli/internal/collect/` y sus tests; la comparación de `cli/internal/translate` con ella (`claudecode_compare_test.go`, `copilot_compare_test.go`, el `export_test.go` que usan y, de sus fixtures, los `transcripts/` y los `session-store.sql`, también en `tools/otlp-viability/fixtures.py`); `forge debug schema` y `forge debug fixtures`; `[collectors]` de `config.toml`; la ventana de contexto en `state/claude-context/`; `collector_state`, `backfill_*`, `collector_cursors` y `sent_totals` (con `SentTotals` de `internal/queue`), de `state.db`; esas comprobaciones de `doctor` en la lista de `openapi.yaml`; lo que `cli/internal/home/home.go` escribe de todo ello en el `README.md` y el `config.toml` de `~/forge`; y en los equipos, `~/forge/diagnostics/`, `~/forge/telemetry/vscode/` y `state/claude-context/` | P4.6b |
| Sondas | De `tools/harness-probe/probe.py`, `turns` y `compaction` de las tres herramientas y `opencode otel-plugin`; en los `otel*` que quedan, lo leído de ficheros internos pasa a compararse con lo que sirve `tools/otlp-viability/model.py`, y los que ya cubre `behavior.py` se borran | P4.6b |
| Base de datos | `device_status.collectors`, `device_status.backfill`, `user` en el CHECK de `initiator` (antes, la migración pasa a `agent` las filas que lo tengan: las hay si se restauró la copia); `turn_seq`, `turn_calls`, `turn_effort` y `turn_started_at` de `mv_call_stats`, `user_turns` de `mv_session_stats`, y `user_turns` y `has_initiator` de `mv_work_units`; y en la ingesta, aceptar el heartbeat de un CLI anterior al corte | P4.7 |
