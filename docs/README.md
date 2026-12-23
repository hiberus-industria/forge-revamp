# Documentación de Forge

Orden de lectura para humanos: `architecture/01-vision.md` → `grilling/decisions.md` → `architecture/02-architecture.md` → `architecture/03-domain.md` → resto según interés → `phases/README.md`.

Para agentes de IA: empezar siempre por `/AGENTS.md`, que indica qué leer en cada sesión.

```
docs/
├─ grilling/decisions.md     requisitos y decisiones de producto (D1…Dn)
├─ architecture/
│  ├─ 01-vision.md            problema, alcance, perfiles, no-objetivos, métricas
│  ├─ 02-architecture.md      contenedores, stack, repo, hexagonal, flujos
│  ├─ 03-domain.md           lenguaje ubicuo, módulos, invariantes, contrato UsageEvent v1
│  ├─ 04-acl.md               capas anticorrupción: herramientas, Redmine, GitHub, precios
│  ├─ 05-attribution.md        imputación a tareas Redmine, «Horas», coste por PR
│  ├─ 06-valuation.md        precios, FX, suscripciones, cierre
│  ├─ 07-data-model.md             esquema PostgreSQL
│  ├─ 08-cli.md               CLI/daemon Go, centro ~/forge, servicio por SO, instalador
│  ├─ 09-api-spa.md           API REST, navegación, pantallas, Equipo y notas de la semana
│  ├─ 10-cross-cutting.md       seguridad, privacidad, despliegue, testing
│  ├─ 11-insights.md           reglas de lectura: lo normal, notas, titulares, umbrales
│  ├─ 12-telemetry.md          telemetría de las herramientas por OpenTelemetry
│  └─ adr.md                  decisiones de arquitectura
├─ phases/                     plan F1–F4 en paquetes de una sesión cada uno
├─ design/                     dirección visual, tokens y prototipo de la SPA
├─ review/                     auditoría de la documentación (2026-12-09)
├─ research/                   evidencia con fecha, no decisión
│  ├─ harness-probes.md         sondas y viabilidad de cada herramienta
│  ├─ redmine-probes.md         sonda de la instancia de Redmine
│  └─ telemetry-feasibility.md  qué datos se pueden obtener por harness, GitHub, Redmine y git
└─ progress.md                estado vivo
```
