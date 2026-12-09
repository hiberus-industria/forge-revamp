# Documentación de Forge

Orden de lectura para humanos: `architecture/01-vision.md` → `grilling/decisions.md` → `architecture/02-architecture.md` → `architecture/03-domain.md` → resto según interés → `phases/README.md`.

Para agentes de IA: empezar siempre por `/AGENTS.md`, que indica qué leer en cada sesión.

```
docs/
├─ grilling/decisions.md     requisitos y decisiones de producto (D1…D103)
├─ architecture/
│  ├─ 01-vision.md            problema, alcance, perfiles, no-objetivos, métricas
│  ├─ 02-architecture.md      contenedores, stack, repo, hexagonal, flujos
│  ├─ 03-domain.md           lenguaje ubicuo, módulos, invariantes, contrato UsageEvent v1
│  ├─ 04-acl.md               capas anticorrupción por harness e integración
│  ├─ 05-attribution.md        imputación a tareas Redmine, «Horas», coste por PR
│  ├─ 06-valuation.md        precios, FX, suscripciones, cierre
│  ├─ 07-data-model.md             esquema PostgreSQL
│  ├─ 08-cli.md               CLI/daemon Go, centro ~/forge, servicio por SO, instalador
│  ├─ 09-api-spa.md           API REST, navegación, pantallas, Equipo y notas de la semana
│  ├─ 10-cross-cutting.md       seguridad, privacidad, despliegue, testing
│  └─ adr.md                  decisiones de arquitectura
├─ phases/                     plan F1–F3, 22 paquetes de una sesión cada uno
├─ research/
│  └─ telemetry-feasibility.md  qué datos se pueden obtener por harness, GitHub, Redmine y git
└─ progress.md                estado vivo
```
