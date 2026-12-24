# Plan de implementación por fases

**5 fases** (D69, D102, D105, D211). Cada paquete cabe en **una sesión de IA**: contexto acotado, entregable verificable y tests. Cada fase termina en algo **usable**.

| Fase | Resultado usable | Paquetes |
|---|---|---|
| [F1 · Recolección](phase-1.md) | Forge se instala en un comando y el gasto de Claude Code, opencode y Copilot llega al servidor (uso interno) | P1.1, P1.2, P1.2b, P1.3a, P1.3b1–2, P1.4a–c, P1.5 – P1.7a–b |
| [F2 · Valoración e imputación](phase-2.md) | Cada uso tiene coste en € y tarea Redmine (sola por rama → issue de GitHub, o asignada en «Horas»); «Horas» envía las horas a Redmine; Tu trabajo con sus issues y su gasto del mes; statusline y toast. **Despliegue al equipo** | P2.1a, P2.1b, P2.2a, P2.2b, P2.3a1, P2.3a2, P2.3b, P2.3c, P2.4a1, P2.4a2, P2.4b, P2.4c, P2.4d, P2.5 |
| [F3 · Integraciones, decisión y cierre](phase-3.md) | Coste y resultado de cada PR, Issues y ficha de la issue, notas de la semana, Proyectos y Equipo, cierre mensual e informe cliente | P3.1, P3.2a–b, P3.3a–b, P3.4a–b |
| [F4 · Telemetría oficial](phase-4.md) | Forge recibe por OpenTelemetry el uso de las cinco herramientas, Codex incluido. No empieza hasta cumplir su condición de entrada (D215) | P4.1a–b, P4.2a–d, P4.3a–c, P4.4a–b, P4.5, P4.6a–c, P4.7 |
| [F5 · El código cumple el diseño](phase-5.md) | El envío no se para sin motivo, no se borra nada que valga y cada pantalla dice lo que es. **Va antes de F4**, salvo su último bloque | P5.1, P5.2a–d, P5.3a–c, P5.4a–e, P5.5a–b, P5.6a–b, P5.7a–b |

**Despliegue al equipo** (D27, los 7 a la vez): al terminar F2. F1 se usa solo internamente. Forge cuenta desde que se instala (D25).

## Orden y paralelismo (para ir rápido)

```
P1.1 ─► P1.2 ─► P1.2b ─► P1.3a ─┬─► P1.3b ─► P1.4a ─┬─► P1.4b ─┬─► P1.5 ─► P1.6a ─► P1.6b ─► P1.7a/b┐
                                │                    └─► P1.4c ─┘                          │
                                │                                                           ├─► P2.3a1 ─► P2.3a2 ─► P2.3b ─► P2.3c ─► P2.4a1 ─► P2.4a2 ─► P2.4b ─► P2.4c ─► P2.4d ─► P2.5 ─► 🚀
                                └─► P2.1a ─► P2.1b ─► P2.2a ─► P2.2b ─►─────────────────────┘

🚀 ─► P3.1 ─┬─► P3.4a ─► P3.4b ──┬─► P3.2a ─► P3.2b
            └─► P3.3a–b ─────────┘
```

- Tras P1.3a hay **dos pistas independientes** (D102): recolección (P1.3b1 → P1.7) y servidor/SPA (P2.1a → P2.2b). La pista de servidor espera a P1.3a porque P2.1b completa sus suscripciones y P2.2a valora sus eventos. Se pueden llevar en sesiones paralelas (worktrees distintos).
- **Migraciones**: solo las crea la pista de servidor. Si un paquete de la otra pista necesita una, la regenera tras rebasar y antes de fusionar (Drizzle encadena las migraciones y dos ramas en paralelo chocan).
- La valoración y la imputación son **trabajos de barrido** (D102): al desplegar P2.2a y P2.3b procesan también todo lo ingerido en F1, sin pasos manuales.
- P1.4b y P1.4c pueden ir en paralelo.
- La lectura de GitHub (issues, ramas, campo «Redmine») está en F2 (P2.3c): sin reglas ni carpetas (D85), es lo único que imputa solo, y debe estar antes del despliegue.
- En F3, **P3.1 va primero** (sus PRs y señales de resultado alimentan todo lo demás); después P3.4a y P3.4b (vistas de la unidad de trabajo: Issues, ficha y notas de la semana) y P3.2 (Proyectos y Equipo, que usan esas vistas); P3.3 puede ir en paralelo a P3.4a y P3.4b, pero va antes de P3.2: Proyectos lee los meses cerrados de `period_snapshots` y enlaza al informe.
- **F5 va antes de F4**, salvo P5.7a y P5.7b, que van después de P4.4a. P5.1 se publica antes del 1 de enero de 2027, y F4, antes de febrero.
- F4, con P5.7a y P5.7b, va en una rama de integración que llega a `main` en el corte. Su orden está en su fichero, en dos pistas: la del CLI (receptor, traductores, configuración, activación y estados) y la del servidor (contrato, SPA y preparación del corte). Se juntan en la prueba en equipos reales y el corte. En F5 también, por bloques que se pueden revisar de uno en uno.

## Fuera del MVP (backlog)

Kiro (CLI + IDE) · «Horas» en TUI (en el MVP `forge timesheet` muestra el resumen y abre la web) · `forge branch` (se usa "Create a branch" de GitHub o `gh issue develop`) · simulación de coste en otra suscripción · informe en PDF generado en servidor (en el MVP: Excel + vista imprimible) · títulos de sesión opt-in (D80) · VS Code Remote-SSH (D76) · Microsoft Teams · extensión VS Code · alertas de presupuesto · firma de código (plan B de D64).

## Plantilla de paquete

Cada paquete define:
- **Objetivo** — una frase.
- **Lee** — los únicos documentos (y secciones) que hay que cargar.
- **Entregables** — ficheros/módulos concretos.
- **Aceptación** — comprobaciones verificables con tests o comandos.
- **Corrige** (solo en F5) — qué hace el código distinto del diseño, y dónde.
- **Fuera de alcance** — lo que no hay que hacer aunque tiente.

Si al empezar un paquete se ve que no cabe en una sesión: hacer la parte que deja algo verificable, documentar el resto en `progress.md` como `PN.xb` (o `PN.xc` si ya existe `b`) y parar.

## Reglas de sesión (recordatorio)

1. Empieza leyendo `AGENTS.md`, lo que `AGENTS.md` pide de `docs/progress.md` y el paquete. Nada más salvo lo listado en **Lee**.
2. Termina con tests en verde, `progress.md` actualizado y un commit.
3. Las dudas no resueltas se anotan; no se amplía el alcance.
4. Usa modelos más ligeros para tareas mecánicas (scaffolding, CRUD, estilos) y el más capaz para dominio, atribución y valoración.
