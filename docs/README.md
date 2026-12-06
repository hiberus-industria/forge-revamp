# Documentación de Forge

Orden de lectura para humanos: `arquitectura/01-vision.md` → `grilling/decisiones.md` → `arquitectura/02-arquitectura.md` → `arquitectura/03-dominio.md` → resto según interés → `fases/README.md`.

Para agentes de IA: empezar siempre por `/AGENTS.md`, que indica qué leer en cada sesión.

```
docs/
├─ grilling/decisiones.md     requisitos y decisiones de producto (D1…D61)
├─ arquitectura/
│  ├─ 01-vision.md            problema, alcance, perfiles, no-objetivos, métricas
│  ├─ 02-arquitectura.md      contenedores, stack, repo, hexagonal, flujos
│  ├─ 03-dominio.md           lenguaje ubicuo, módulos, invariantes, contrato UsageEvent v1
│  ├─ 04-acl.md               capas anticorrupción por harness e integración
│  ├─ 05-atribucion.md        imputación automática, carpetas de trabajo, "Mi día", coste por PR
│  ├─ 06-valoracion.md        planes, precios, FX, exceso, asientos, cierre
│  ├─ 07-datos.md             esquema PostgreSQL
│  ├─ 08-cli.md               CLI/daemon Go, servicio por SO, instalador, TUI
│  ├─ 09-api-spa.md           API REST y pantallas
│  ├─ 10-transversal.md       seguridad, privacidad, despliegue, testing
│  └─ adr.md                  decisiones de arquitectura
├─ fases/                     plan F0–F5, 17 paquetes de una sesión cada uno
└─ progreso.md                estado vivo
```
