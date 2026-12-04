# AGENTS.md — Forge

Forge es el centro de observabilidad del gasto en IA del área Industria 5.0 (Hiberus): recoge telemetría local de los harnesses de IA (Claude Code, Copilot CLI/VS Code, opencode v2…), la valora (créditos del plan, coste real, precio catálogo) y la imputa a cliente → proyecto → tarea Redmine → issue/PR de GitHub.

Este fichero es para agentes de IA. Léelo entero al empezar cada sesión. Es corto a propósito.

## Cómo trabajar (economía de sesión)

1. **Una sesión = un paquete de trabajo** (`docs/fases/fase-N.md`, apartado `PN.x`). No encadenes paquetes en la misma sesión.
2. Al empezar: lee `docs/progreso.md` → el paquete asignado → **solo** los documentos listados en su "Lee". No explores el repo entero.
3. Si algo no está decidido en los docs, **no inventes**: anótalo en `docs/progreso.md` › *Dudas abiertas* y elige la opción más simple y reversible.
4. Al terminar: tests en verde, actualiza `docs/progreso.md` (estado, decisiones tomadas, siguiente paso) y haz un commit por paquete (Conventional Commits).
5. Si el paquete crece más de lo previsto, para, divide y deja el resto documentado como nuevo paquete.

## Mapa de documentación

| Documento | Contenido |
|---|---|
| `docs/grilling/decisiones.md` | Decisiones de producto (D1…Dn). Fuente de verdad de requisitos. |
| `docs/arquitectura/01-vision.md` | Problema, alcance, perfiles, no-objetivos. |
| `docs/arquitectura/02-arquitectura.md` | Contenedores, stack, estructura del repo, reglas de dependencias. |
| `docs/arquitectura/03-dominio.md` | Lenguaje ubicuo, bounded contexts, agregados, invariantes, contrato canónico. |
| `docs/arquitectura/04-acl.md` | Capas anticorrupción: cómo se traduce cada herramienta al dominio. |
| `docs/arquitectura/05-atribucion.md` | Algoritmo de imputación, reglas, bandeja, reparto. |
| `docs/arquitectura/06-valoracion.md` | Precios, tipos de cambio, planes, prorrateo de asiento, cierre. |
| `docs/arquitectura/07-datos.md` | Esquema PostgreSQL. |
| `docs/arquitectura/08-cli.md` | CLI/daemon Go: recolectores, cola, servicio por SO, instalador, TUI. |
| `docs/arquitectura/09-api-spa.md` | API REST y pantallas de la SPA. |
| `docs/arquitectura/10-transversal.md` | Seguridad, privacidad, observabilidad, despliegue, testing. |
| `docs/arquitectura/adr.md` | Decisiones de arquitectura (ADR) resumidas. |
| `docs/fases/README.md` | Plan por fases y paquetes. |
| `docs/progreso.md` | Estado vivo del proyecto (actualízalo siempre). |

## Estructura del repo

```
cli/        Go: CLI + daemon + TUI (Bubble Tea) + recolectores (ACL de harnesses)
server/     TypeScript: API + worker (monolito modular hexagonal)
web/        TypeScript: SPA React
contracts/  Contratos compartidos: usage-event.v1.schema.json, openapi.yaml
deploy/     docker-compose, config Keycloak, scripts de despliegue Hetzner
docs/       Documentación
```

## Reglas no negociables

- **Dominio agnóstico**: `server/src/modules/*/domain` no conoce Redmine, GitHub, Copilot, Claude, models.dev… ni importa nada fuera de `domain` y `shared/kernel`. Los nombres de herramientas solo aparecen en adaptadores (`adapters/`) y en `cli/internal/collect/`.
- **Toda integración entra por una ACL**: un adaptador que traduce el idioma externo a tipos del dominio, con tests de contrato sobre fixtures reales anonimizados.
- **Solo metadatos**: nunca se leen ni envían prompts, respuestas ni código (D4). Los títulos de sesión son opt-in.
- **Unidades brutas + valoración separada**: los eventos guardan tokens/créditos; el dinero se calcula con tablas fechadas (precio, tipo de cambio). Nunca sobrescribas un evento para "corregir" un precio.
- **Idempotencia**: todo import/ingesta debe poder repetirse sin duplicar (claves deterministas).
- **Sin sobre-ingeniería**: un Postgres, un monolito modular + un worker, colas en Postgres (pg-boss). Nada de microservicios, Kafka, Redis ni Kubernetes.

## Convenciones

- Código, identificadores, commits y nombres de tablas en **inglés**. Documentación y UI en **español** (es-ES, formato `1.234,56 €`).
- TypeScript estricto (`strict: true`, sin `any`), validación en bordes con **Zod**. Go: `gofmt`, `golangci-lint`, errores envueltos con contexto.
- Tests: dominio con tests unitarios puros; adaptadores con fixtures; API con Postgres real (Testcontainers). Ningún paquete se cierra sin tests.
- Migraciones SQL versionadas y solo hacia delante.
- Fechas en UTC en almacenamiento; zona `Europe/Madrid` en presentación y para "día" en horas/cierre.

## Comandos (se completan en Fase 0)

```
make dev        # levanta postgres + keycloak + server + web en local
make test       # todos los tests
make lint
cd cli && go test ./...
```
