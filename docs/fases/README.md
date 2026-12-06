# Plan de implementación por fases

6 fases, 17 paquetes de trabajo. **Cada paquete está dimensionado para una sesión de IA** (contexto acotado, entregable verificable). Cada fase termina en algo **usable** por el equipo.

| Fase | Resultado usable | Paquetes |
|---|---|---|
| [F0 · Cimientos](fase-0.md) | Repo, contratos, servidor vacío desplegable con login | P0.1 – P0.3 |
| [F1 · Recolección](fase-1.md) | El instalador funciona y el gasto de Claude Code, opencode y Copilot llega al servidor (uso interno de prueba; el equipo instala tras F3) | P1.1 – P1.4 |
| [F2 · Valoración](fase-2.md) | Cada consumo tiene unidades de plan, coste y catálogo en € | P2.1 – P2.2 |
| [F3 · Imputación](fase-3.md) | Catálogo con carpetas de trabajo, motor de imputación, "Mi día" (web + TUI, sin envío a Redmine), statusline | P3.1 – P3.3 |
| [F4 · Integraciones](fase-4.md) | Redmine (catálogo, horas) y GitHub (issues, ramas, campo Redmine, coste en PR) | P4.1 – P4.3 |
| [F5 · Decisión y cierre](fase-5.md) | Dashboards, dimensionar planes, cierre mensual, informe cliente | P5.1 – P5.2 |

**Despliegue al equipo** (D27, los 7 a la vez): al terminar F3 (ya hay carpetas de trabajo, imputación y "Mi día"). F1–F2 se usan solo en dogfooding interno, pero el backfill del mes en curso hace que no se pierda nada.

**Post-MVP (backlog):** Kiro (CLI + IDE), Microsoft Teams (alertas, recordatorio de "Mi día"), extensión VS Code (barra de estado), OTEL como fuente adicional, alertas de presupuesto.

## Plantilla de paquete

Cada paquete define:
- **Objetivo** — una frase.
- **Lee** — los únicos documentos (y secciones) que hay que cargar.
- **Entregables** — ficheros/módulos concretos.
- **Aceptación** — comprobaciones verificables con tests o comandos.
- **Fuera de alcance** — lo que no hay que hacer aunque tiente.
- **Tamaño** — S (≤ 1 sesión corta) · M (1 sesión). Si crece a L, dividir.

## Reglas de sesión (recordatorio)

1. Empieza leyendo `AGENTS.md`, `docs/progreso.md` y el paquete. Nada más salvo lo listado en **Lee**.
2. Antes de escribir código, escribe en `docs/progreso.md` el plan corto del paquete (3-7 pasos).
3. Termina con tests en verde, `progreso.md` actualizado y un commit.
4. Las dudas no resueltas se anotan; no se amplía el alcance.
5. Usa modelos más ligeros para tareas mecánicas (scaffolding, CRUD, estilos) y el más capaz para dominio, atribución y valoración.
