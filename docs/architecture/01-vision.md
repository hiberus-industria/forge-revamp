# 01 · Visión y alcance

## Problema

El área Industria 5.0 (7 personas: PMs, QAs, developers, managers) usa IA de forma intensiva con varias suscripciones (GitHub Copilot Enterprise, Kiro Pro+, Claude Enterprise, LiteLLM corporativo → TensorX) y varios harnesses (opencode v2, Copilot CLI, Claude Code, Kiro, VS Code) en varias máquinas por persona (macOS, Linux, Windows, WSL2).

Hoy solo se conoce el gasto **por persona y harness**. No se sabe **a qué cliente, proyecto, tarea o PR** corresponde, ni cuánto costaría a precio de mercado, ni si los planes están bien dimensionados. Las APIs administrativas de los vendors **no son accesibles** para el área.

## Objetivo

Un sistema propio que:

1. **Recoge** telemetría de uso de IA en cada máquina (solo metadatos), sin permisos de administrador.
2. **Valora** cada uso de tres formas: unidades del plan, coste para Hiberus (créditos/tokens a precio del plan, incluido el extra) y precio catálogo del proveedor del modelo. La parte de los asientos que no se usa queda como coste del área (D61).
3. **Imputa** el gasto a cliente → proyecto → tarea Redmine → issue/PR GitHub con el máximo automatismo y un ritual diario de un minuto ("Mi día", D62) para lo no resuelto y las horas.
4. **Expone** una SPA como centro neurálgico del desarrollo con IA y se integra con Redmine (horas) y GitHub (issues, PRs).

## Decisiones que debe habilitar (D20)

- Dimensionar planes por persona (créditos sin usar, harness/plan más rentable).
- Rentabilidad de proyecto (coste IA vs horas Redmine).
- Eficiencia de modelos y harnesses (coste por PR, uso de caché, mix de modelos).
- Informe mensual por cliente para repercutir/justificar el gasto.

## Perfiles y su relación con Forge

| Perfil | Trabaja con | Qué necesita de Forge |
|---|---|---|
| PM | Carpetas de trabajo `~/forge/projects/<client>/<project>/` (obligatorias, D62), sin repos/ramas | Imputación automática por carpeta, "Mi día" para confirmar tarea y horas, ver su consumo |
| QA | Ramas/PRs ajenas, repos compartidos | Su coste aparece en la PR que valida (rol QA) |
| Dev | Repos (donde quiera), ramas desde issues, varias máquinas | Atribución automática por rama→issue, "Mi día" (resumen con `forge timesheet`) |
| Manager | SPA | Planes, cierre mensual, informes cliente, dimensionamiento |

## Alcance del MVP

- Harnesses: **Claude Code, opencode v2 (+ LiteLLM), Copilot CLI, Copilot VS Code** (D19).
- Integraciones: **Redmine** (lectura + horas sugeridas con clave personal), **GitHub** (App: ramas vinculadas, campo Redmine en Projects, comentario de coste en PR).
- Dashboards informativos, cierre mensual, informe cliente (Excel + vista imprimible a PDF).

## No objetivos (MVP)

- Kiro (fase posterior), Microsoft Teams, extensión de VS Code, claude.ai web/desktop, Copilot en github.com y coding agent cloud (su consumo de cuota no se ve, D73), VS Code Remote-SSH (D76).
- Presupuestos con alertas o bloqueos (solo informativo, D13).
- Captura de contenido de prompts/código.
- Integración directa con LiteLLM o APIs administrativas de vendors.
- Multi-tenant u otras áreas de Hiberus (el diseño no lo impide, pero no se construye).

## Métricas de éxito

- ≥ 95 % del gasto de cada mes imputado a proyecto antes del cierre.
- Mediana de tiempo de imputación por persona ≈ 1 min/día (confirmar "Mi día").
- Instalación en una máquina nueva < 5 min con un solo comando.
- Diferencia < 5 % entre los **créditos/unidades** que calcula Forge y los que cada persona ve en su cuenta del vendor, y entre el **extra** calculado por persona y el gasto por persona que muestra la herramienta corporativa (D53; validación manual mensual los 3 primeros meses). Si alguien usa Copilot en github.com, esa diferencia es esperada (D73).
