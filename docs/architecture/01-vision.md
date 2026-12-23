# 01 · Visión y alcance

## Problema

El área Industria 5.0 (7 personas: PMs, QAs, developers, managers) usa IA de forma intensiva pagando el uso de modelos por varias vías (GitHub Copilot Enterprise, Kiro Pro+, Claude Enterprise, LiteLLM corporativo → TensorX) y varios harnesses (opencode v2, Copilot CLI, Claude Code, Codex, Kiro, VS Code) en varias máquinas por persona (macOS, Linux, Windows, WSL2).

Sin Forge solo se conoce el gasto **por persona y harness**. No se sabe **a qué cliente, proyecto, tarea o PR** corresponde, ni cuánto costaría a precio de mercado. Las APIs administrativas de los vendors **no son accesibles** para el área.

Y, sobre todo, no se sabe **si se trabaja bien con IA**: qué produjo cada gasto, cómo se trabajó y qué prácticas funcionan. Sin eso, el gasto se registra pero no enseña nada.

## Objetivo

Forge responde a tres preguntas (D88):

| | Pregunta | Para quién | Cómo |
|---|---|---|---|
| **Saber** | ¿Cuánto cuesta y a qué tarea se imputa? | Manager, cliente | Recogida, valoración, imputación, «Horas», Proyectos, cierre, informe |
| **Entender** | ¿Qué se consiguió con ese gasto y cómo se trabajó? | Todos | La **issue** como unidad de trabajo: coste, forma de trabajar y resultado |
| **Mejorar** | ¿Qué hacemos distinto el mes que viene? | Cada persona y el equipo | Notas de la semana en Tu trabajo, Equipo y una retro mensual |

En concreto, un sistema propio que:

1. **Recoge** telemetría de uso de IA en cada máquina (solo metadatos, con lista blanca de campos, D4), sin permisos de administrador.
2. **Valora** cada uso de tres formas: unidades (créditos o USD medidos), coste para Hiberus (créditos × precio por crédito, o USD medidos) y tarifa API del proveedor del modelo. Licencias, asientos y límites de uso quedan fuera: los gestionan las herramientas corporativas (D81).
3. **Imputa** el gasto a cliente → proyecto → tarea Redmine → issue/PR GitHub con el máximo automatismo y un ritual diario de un minuto (la pantalla «Horas», D62) para lo no resuelto y las horas.
4. **Relaciona** en cada issue el coste, la forma de trabajar (contexto, compactaciones, subagentes, modelo y esfuerzo, D89) y el resultado (tamaño de la PR, etapas, rondas de revisión, CI, reaperturas, D90).
5. **Devuelve** esa información donde se trabaja: Tu trabajo con sus notas de la semana, Issues y la ficha de cada issue, Equipo, statusline y comentario de la PR (D91, D95).

## Decisiones que debe habilitar (D20)

- IA por hora de cada proyecto (coste de IA frente a horas de Redmine, en Proyectos).
- Eficiencia por unidad de trabajo (en Equipo y en la ficha de la issue): coste y ciclo por issue según su tipo, modelo y esfuerzo adecuados, salud de las sesiones.
- Informe mensual por cliente para repercutir/justificar el gasto.
- Prácticas del equipo: qué patrones repetir o cambiar, con un experimento al mes (D93).

## Perfiles y su relación con Forge

| Perfil | Trabaja con | Qué necesita de Forge |
|---|---|---|
| PM | Documentos y análisis, normalmente sin repos/ramas; tareas Redmine | «Horas» para asignar su uso a tareas Redmine y confirmar horas (D62, D85), ver su consumo |
| QA | Ramas/PRs ajenas, repos compartidos | Su coste aparece en la PR que valida (por herramienta, sin nombres) |
| Dev | Repos (donde quiera), ramas desde issues, varias máquinas | Atribución automática por rama → issue → tarea Redmine, «Horas» para lo que no va por rama (resumen con `forge timesheet`) |
| Manager | SPA | Proyectos, cierre mensual, informes cliente, catálogo, Equipo con comparación entre personas (D92) |

Todas las personas: Tu trabajo con sus notas de la semana, Issues y su ficha, Equipo y la retro mensual (D91, D93).

## Alcance del MVP

- Harnesses: **Claude Code, opencode v2 (+ LiteLLM), Copilot CLI, Copilot en VS Code y Codex** (D19, D213), por la telemetría OpenTelemetry que publica cada uno (D211).
- Integraciones: **Redmine** (lectura + horas sugeridas con clave personal), **GitHub** (App: ramas vinculadas, campo Redmine en Projects, comentario de coste en PR).
- Dashboards informativos, cierre mensual, informe cliente (Excel + vista imprimible a PDF).
- Unidad de trabajo: Tu trabajo con notas de la semana, Issues y ficha de la issue, Equipo, aviso de contexto en la statusline y referencia de lo normal en la PR (D88–D95).

## No objetivos (MVP)

- Kiro (fase posterior), Microsoft Teams, extensión de VS Code, claude.ai web/desktop, Copilot en github.com y coding agent cloud (su consumo no se ve, D73), VS Code Remote-SSH (D76).
- Presupuestos con alertas o bloqueos (solo informativo, D13).
- Captura de contenido de prompts/código.
- Integración directa con LiteLLM o APIs administrativas de vendors.
- Gestión de licencias, asientos, cuotas incluidas, límites de uso o dimensionamiento de planes (herramientas corporativas, D81).
- Multi-tenant u otras áreas de Hiberus (el diseño no lo impide, pero no se construye).
- Lo descartado en D94 por complejidad o poco valor: ficheros internos y conversaciones de las herramientas, herramientas por categoría, inventario de configuración, reverts, previsión del coste de una issue, líneas de código por harness, reintentos, bug → PR causante, "% de código hecho por IA", observaciones generadas con IA, funcionalidad de experimentos.

## Métricas de éxito

De aprendizaje (D88):

- Coste y ciclo **medianos por issue entregada** (D99), según su tipo, con tendencia a la baja mes a mes.
- ≥ 80 % de las issues entregadas con tipo y PR enlazada (sin eso no hay comparación posible, D93).
- Una retro al mes con un experimento acordado, y su efecto revisado al mes siguiente.

De operación:

- ≥ 95 % del gasto de cada mes imputado a proyecto antes del cierre.
- Mediana de tiempo de imputación por persona ≈ 1 min/día (confirmar el día en «Horas»).
- Instalación en una máquina nueva < 5 min con un solo comando.
- Diferencia < 5 % entre los **créditos/unidades** que calcula Forge y los que cada persona ve en su cuenta del vendor (validación manual mensual los 3 primeros meses). Si alguien usa Copilot en github.com, esa diferencia es esperada (D73).
