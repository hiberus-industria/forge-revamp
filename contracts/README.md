# Contratos

Fuente de verdad de lo que cruza entre el CLI, la API y la SPA.

| Fichero | Qué es |
|---|---|
| `usage-event.v1.schema.json` | Contrato `UsageEvent v1` (JSON Schema 2020-12). Ver `docs/architecture/03-domain.md`. |
| `examples/valid/`, `examples/invalid/` | Eventos de ejemplo. El schema, el Zod del servidor y el Go del CLI deben aceptar los válidos y rechazar los inválidos. |
| `fixtures/event-id.json` | Vectores fijos de `eventId` (D110). |
| `fixtures/channels.json` | Respuesta exacta de `GET /v1/ingest/channels` (D58). Un test del servidor exige que coincida con las migraciones. |
| `openapi.yaml` | API REST. Cada paquete añade sus endpoints. |

## Cambiar el contrato

1. Solo cambios **aditivos** en v1 (D112): sin `additionalProperties: false`, los campos desconocidos se ignoran.
2. Edita el schema y añade al menos un ejemplo válido y otro inválido que cubran el cambio.
3. `make gen`: regenera `server/src/shared/contracts/usage-event.v1.gen.ts` (json-schema-to-zod) y `cli/internal/event/usage_event.gen.go` (go-jsonschema), y copia el schema en `cli/internal/event/` para `event.Validate`. Un cambio en `openapi.yaml` también lo exige: regenera `web/src/api/schema.gen.ts`. Commitea lo generado: CI lo comprueba con `make check-gen`.
4. `make test`.
5. Publica el campo nuevo en una `server-v*` antes que en la `cli-v*` que lo emite (D112).

Los enums que admiten `null` (`initiator`, `effort`, `context.pathKind`) salen en Go envueltos en un struct con `Value`: usa `event.NewInitiator`, `event.NewEffort` y `event.NewPathKind`.
