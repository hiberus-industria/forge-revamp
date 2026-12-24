# AGENTS.md — Forge

Forge es el centro de observabilidad del gasto en IA del área Industria 5.0 (Hiberus): recibe en cada equipo la telemetría que publican los harnesses de IA (Claude Code, Copilot CLI/VS Code, opencode v2, Codex…), la valora (unidades, coste para Hiberus, tarifa API) la imputa a cliente → proyecto → tarea Redmine → issue/PR de GitHub, y ayuda al equipo a aprender a trabajar mejor con IA: por cada issue, cuánto costó, cómo se trabajó y qué salió.

Este fichero es para agentes de IA. Léelo entero al empezar cada sesión. Es corto a propósito.

## Cómo trabajar (economía de sesión)

1. **Una sesión = un paquete de trabajo** (`docs/phases/phase-N.md`, apartado `PN.x`). No encadenes paquetes en la misma sesión.
2. Al empezar: lee de `docs/progress.md` *Sesión en curso* y las casillas abiertas (`- [ ]`) de *Dudas abiertas*; del resto, busca solo las líneas de tu paquete → el paquete asignado → **solo** los documentos listados en su "Lee". No explores el repo entero.
3. Una duda sobre **cómo se comporta un harness** (Claude Code, Copilot CLI, opencode) no se pregunta ni se anota: se comprueba con `tools/harness-probe/probe.py` (añade un escenario si falta) y el resultado va a `docs/research/harness-probes.md` (D113).
4. Si algo no está decidido en los docs, **no inventes**: anótalo en `docs/progress.md` › *Dudas abiertas* y elige la opción más simple y reversible.
5. Al terminar: tests en verde, actualiza `docs/progress.md` (estado, decisiones tomadas, siguiente paso) y haz un commit por paquete (Conventional Commits).
6. Si el paquete crece más de lo previsto, para, divide y deja el resto documentado como nuevo paquete.

## Mapa de documentación

| Documento | Contenido |
|---|---|
| `docs/grilling/decisions.md` | Decisiones de producto (D1…Dn). Fuente de verdad de requisitos. |
| `docs/architecture/01-vision.md` | Problema, alcance, perfiles, no-objetivos. |
| `docs/architecture/02-architecture.md` | Contenedores, stack, estructura del repo, reglas de dependencias. |
| `docs/architecture/03-domain.md` | Lenguaje ubicuo, bounded contexts, agregados, invariantes, contrato canónico. |
| `docs/architecture/04-acl.md` | Capas anticorrupción: cómo se traduce cada herramienta al dominio. |
| `docs/architecture/05-attribution.md` | Algoritmo de imputación, «Horas», horas, coste por PR. |
| `docs/architecture/06-valuation.md` | Precios, tipos de cambio, suscripciones y precio por crédito, cierre. |
| `docs/architecture/07-data-model.md` | Esquema PostgreSQL. |
| `docs/architecture/08-cli.md` | CLI/daemon Go: comandos, procesos, cola, centro `~/forge`, servicio por SO, instalador. |
| `docs/architecture/09-api-spa.md` | API REST y pantallas de la SPA. |
| `docs/architecture/10-cross-cutting.md` | Seguridad, privacidad, observabilidad, despliegue, testing. |
| `docs/architecture/11-insights.md` | Reglas de lectura: lo normal, notas de la semana, titulares, hallazgos, notas de Proyectos, estados de dispositivo y umbrales. |
| `docs/architecture/12-telemetry.md` | Telemetría de las herramientas por OpenTelemetry (D211): receptor, puerto por sistema, activación, equivalencias. |
| `DESIGN.md` | Especificación visual de la SPA (tokens en frontmatter, reglas, guía para shadcn/ui). Léelo antes de tocar `web/`. |
| `docs/design/visual-direction.md` | Dirección visual de la SPA y decisiones de cada pantalla. Léelo antes de tocar `web/`. |
| `docs/design/tokens.md` | Valores exactos de color, tipografía, forma y movimiento para el tema de `web/`. |
| `docs/design/prototype/` | Prototipo interactivo del que partió la SPA (estados y textos de cada pantalla; el aspecto lo manda `DESIGN.md`, D207). Ver su `README.md`. |
| `docs/architecture/adr.md` | Decisiones de arquitectura (ADR) resumidas. |
| `docs/research/telemetry-feasibility.md` | Qué datos se pueden obtener de cada harness, GitHub, Redmine y git (evidencia, no decisión). |
| `docs/research/harness-probes.md` | Sondas repetibles del comportamiento de cada harness: comprobaciones, versión y fecha. |
| `docs/research/redmine-probes.md` | Sonda repetible de la instancia de Redmine frente a los supuestos de Forge (`tools/redmine-probe/probe.py`). |
| `docs/phases/README.md` | Plan por fases y paquetes. |
| `docs/progress.md` | Estado vivo del proyecto (actualízalo siempre). |

## Reglas no negociables

- **Dominio agnóstico**: `server/src/modules/*/domain` no conoce Redmine, GitHub, Copilot, Claude, models.dev… ni importa nada fuera de `domain` y `shared/kernel`. Los nombres de herramientas y de sistemas externos solo aparecen en adaptadores (`adapters/`, `integrations/`), en `main/`, en la configuración y en el CLI (`cli/internal/translate/`, `cli/internal/harnesscfg/`).
- **Toda integración entra por una ACL**: un adaptador que traduce el idioma externo a tipos del dominio, con tests de contrato sobre fixtures con la forma de respuestas reales, sin datos reales.
- **Solo metadatos**: nunca se leen ni envían prompts, respuestas ni código (D4). Los títulos de sesión son opt-in.
- **Unidades brutas + valoración separada**: los eventos guardan tokens/créditos; el dinero se calcula con tablas fechadas (precio, tipo de cambio). Nunca sobrescribas un evento para "corregir" un precio.
- **Idempotencia**: todo import/ingesta debe poder repetirse sin duplicar (claves deterministas).
- **Sin sobre-ingeniería**: un Postgres, un monolito modular + un worker, colas en Postgres (pg-boss). Nada de microservicios, Kafka, Redis ni Kubernetes.
- **Fallos esperados como valores (D128)**: en TypeScript, `Result<T, E>` de `shared/kernel` con un error tipado (unión con `kind`, nunca `Error`); en Go, `(T, error)` con errores envueltos. Las excepciones son solo para lo inesperado (bug, invariante rota, infraestructura caída); las de librerías se traducen en el borde (`fromPromise`, `safeParse`). No uses `try/catch` para controlar el flujo.
- **Aspire es el orquestador (D129)**: todo proceso, dependencia o variable de entorno nueva se declara en `apphost/apphost.mts`; el compose del servidor (`deploy/compose/`) se genera con `make publish`, nunca se edita a mano. Nada de docker compose para desarrollar.
- **OpenTelemetry en todo (D130)**: trazas, métricas y logs por OTLP con las variables estándar `OTEL_*`. Un paquete nuevo añade sus spans y métricas de negocio (`forge.*`, unidades UCUM, cardinalidad baja). Nunca tokens, cabeceras de autenticación, cuerpos, prompts ni emails en ninguna señal.

## Convenciones

- Código, identificadores, nombres de ficheros y directorios (también los de `docs/`), rutas de la SPA y de la API, comandos del CLI, tablas y columnas en **inglés**, con el término técnico correcto (no traducción literal). Commits en inglés. Documentación y UI en **español** (es-ES, formato `1.234,56 €`).
- TypeScript estricto (`strict: true`, sin `any`), validación en bordes con **Zod**. Go: `gofmt`, `golangci-lint`, errores envueltos con contexto.
- Tests: dominio con tests unitarios puros; adaptadores con fixtures; API con Postgres real (Testcontainers). Los casos de error esperados se prueban como `Result`, no con `toThrow`. Ningún paquete se cierra sin tests.
- Migraciones SQL versionadas y solo hacia delante.
- Fechas en UTC en almacenamiento; zona `Europe/Madrid` en presentación y para "día" en horas/cierre.

## Comandos

Requisitos: Node 22+ con pnpm 9 (`corepack enable`), Go 1.26+, Docker y la CLI de Aspire 17 (`curl -sSL https://aspire.dev/install.sh | bash`).

```
make install        # pnpm install + aspire restore (SDK del AppHost) + go mod download
make gen            # regenera desde contracts/: Zod (server), tipos Go (cli) y cliente de la API (web, de openapi.yaml); commitea el resultado
make test           # todos los tests (server, web, cli)
make lint           # biome, tsc (también del AppHost), redocly, golangci-lint y la documentación
make lint-docs      # solo la documentación: describe el diseño vigente, sin narrar cambios ni citar lo que no existe
make dev            # aspire run: Postgres, Keycloak, API, worker, SPA (http://localhost:5173), daemon y receptor de telemetría del CLI y dashboard
make demo           # BORRA la BD local y siembra un equipo de prueba (con make dev en marcha)
make audit          # captura y mide cada pantalla de la SPA: tras tocar web/, y mira las capturas
make cli-windows    # compila forge.exe y forge-daemon.exe en cli/dist/windows (sin ejecutarlos: nunca lances un .exe desde WSL)
make publish        # aspire publish → deploy/compose/; commitea el resultado (CI lo comprueba)
aspire otel traces forge-api   # trazas (también logs, spans) del entorno local, sin abrir el dashboard
cd cli && go test ./...
```

Un cambio en `contracts/usage-event.v1.schema.json` exige `make gen` y al menos un ejemplo válido y otro inválido en `contracts/examples/` (ver `contracts/README.md`).

Skills de diseño para agentes (frontend-design, design-taste-frontend, shadcn, find-skills): no se versionan; se instalan desde `skills-lock.json` con `npx skills install`.
