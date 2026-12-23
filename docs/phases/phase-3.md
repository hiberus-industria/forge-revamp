# F3 · Integraciones, decisión y cierre

Resultado: PRs de GitHub enlazadas con sus issues y su tarea Redmine, con coste y señales de resultado (issues, ramas y campo «Redmine» llegan antes, en P2.3c); la issue como unidad de trabajo, con Issues, su ficha y las notas de la semana en Tu trabajo; Proyectos y Equipo; cierre mensual con snapshot e informe por cliente. **P3.1 va primero**; después P3.4a → P3.4b → P3.2 (a y b), y P3.3 (a y b) en paralelo.

## P3.1 · PR: coste y resultado ✅

**Objetivo:** publicar el coste de cada PR, enlazarla con sus issues y su tarea, y guardar sus señales de resultado (D38, D46, D47, D75, D83, D90).
**Lee:** `AGENTS.md`, `04-acl.md` (§ GitHub), `05-attribution.md` (§ coste por PR), `07-data-model.md` (§ catalog, § reporting, § vistas de lectura), ADR-10.
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F064 (el estado de la PR no está enumerado y faltan transiciones de PR reabierta e issue borrada o transferida); F102 (el coste de PR es para «todos», pero su único consumidor es la Action del plan B, que no tiene JWT de persona); F156 (comentario de coste en repos públicos o con colaboradores externos). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Webhooks `pull_request`, `pull_request_review`, `check_suite` y `workflow_run` en `integrations/github` (creado en P2.3c); permisos *Checks: read* y *Actions: read*. Sync de `ChangeRequest` (con rama base, tamaño y etapas) + issues de cierre + `change_request_reviews` y `change_request_checks`; sin importar PRs anteriores a la instalación (D75).
- Detección de ramas de integración (`05-attribution.md`, ramas de integración) y recálculo del coste de las PRs afectadas cuando una rama entra o sale.
- Vista `v_change_request_costs` (ventana de la rama, sin ramas de integración, D75), job `reporting.prComment` (debounce 15 min, final al merge, upsert por marcador `<!-- forge:pr-cost -->`). La línea de referencia del comentario llega en P3.4b.
**Aceptación:** tests: dos actualizaciones de PR generan un solo comentario editado; desglose por herramienta correcto; el comentario no contiene nombres (D59); un uso en `develop` no entra en ninguna PR; tras una PR `develop → pre`, un uso en `pre` no entra en la PR `pre → main`; con la PR `56-login-parte2 → 56-login`, la PR de `56-login` (issue #56) sigue sumando su rama; una rama sin issue que pasa a ser destino recalcula la PR que sale de ella; un uso en la rama antes de crearse la rama (o la PR) no cuenta; dos revisiones humanas sobre el mismo commit = 1 ronda y una revisión de bot no cuenta; un check en rojo en una head anterior cuenta como CI en rojo antes del merge; el check de Copilot y `action_required` no cuentan; ningún cuerpo de revisión ni mensaje de commit se guarda.
**Fuera de alcance:** `forge branch` (backlog).

## P3.2 · Dashboards: Proyectos y Equipo

**Objetivo:** convertir datos en decisiones (D20): rentabilidad por proyecto y prácticas del equipo (D91, D92, D93). Dividido en dos paquetes (2026-12-22), uno por pantalla: Proyectos (P3.2a) y Equipo (P3.2b).
**Decidido al empezar** (auditoría): F106 → D198, F107 y F146 → D199, F109 → D202 (y D203–D206), F141 → D145 (P2.2b).
**Fuera de alcance (de los dos):** alertas, lo descartado en D94.

### P3.2a · Proyectos ✅

**Lee:** `AGENTS.md`, `09-api-spa.md` (§ Pantallas: Proyectos; § Principios de UX), `06-valuation.md` (§ las tres cifras), `07-data-model.md` (§ vistas de lectura), `DESIGN.md`, `docs/design/visual-direction.md` (§ Proyectos), `11-insights.md` (§ 1, § 5, § 6, § 9).
**Entregables:** migración `0016` (`mv_daily_person_project`, en `reporting.refresh`); `GET /v1/dashboards/projects` con autorización por ámbito (D10, D63, D198); SPA `/projects` (por cliente y proyecto: IA por hora frente a la media, gasto diario, Coste / Tarifa API, «Sin imputar», detalle por tarea, issues con más gasto y, solo managers, por persona y el enlace al informe de cada cliente).
**Aceptación:** un no-manager no ve detalle por persona ni el informe; cada nota de Proyectos con un caso que la dispara y otro que no; la suma de Proyectos de un mes cuadra con Σ coste de los usos imputados (más «Sin imputar»); un uso tardío no cambia un mes cerrado.

### P3.2b · Equipo ✅

**Lee:** `AGENTS.md`, `09-api-spa.md` (§ Pantallas: Equipo; § Equipo: las cinco vistas), `07-data-model.md` (§ vistas de lectura), `DESIGN.md`, `docs/design/visual-direction.md` (§ Equipo, el trazo de la issue), `11-insights.md` (§ 1, § 2, § 3, § 5.1–5.4, § 9), D202.
**Entregables:**
- API `GET /v1/dashboards/team?period&clientId&tool&personId` con autorización por ámbito (D10, D63, D92). Los periodos en meses y su periodo anterior ya están en `reporting/domain/projects.ts` (`monthsOf`, `previousRange`).
- SPA `/team` (hallazgo del periodo del catálogo fijo, trazos típicos, lo normal de cada tipo y las cinco vistas de `09-api-spa.md`, D106, sobre las vistas de P3.4a; filtro y tabla por persona solo para managers, con enlace al Tu trabajo de cada persona, `/?person=<id>`). Los chips y la barra de filtros están en `web/src/components/filters.tsx`.
- Naturaleza de cada cifra (provisional con estilo lápiz); paleta validada en claro/oscuro.
**Aceptación:** tests de autorización (no-manager no ve detalle ajeno ni comparaciones entre personas); un tipo con menos de 10 issues entregadas muestra "sin referencia"; un hallazgo con un grupo de 9 issues no se evalúa y, entre dos válidos, gana el de mayor efecto; el trazo típico es la issue más cerca de la mediana; una issue hecha con dos herramientas cuenta una vez, en la de más coste, y su coste se reparte (D202).

## P3.3 · Cierre mensual e informe cliente

**Objetivo:** congelar el mes y generar el informe repercutible (D21, D49, D50). Dividido en dos paquetes (2026-12-21): el servidor (P3.3a) y la SPA (P3.3b).
**Decidido al empezar** (auditoría): F035 → D196, F047 → D193, F048 → D194, F049 y F074 → D192, F075 → D195.
**Aceptación (de los dos):** tras cerrar, nuevas asignaciones, vínculos o precios no alteran importes del mes; un consumo tardío no cambia el snapshot y aparece como ajuste en el cierre siguiente, igual que un consumo de un mes cerrado con las medidas corregidas por un `parserRev` mayor; reabrir + recerrar crea versión +1; reabrir un mes anterior al último cerrado → error; con días sin confirmar se cierra tras la vista previa de cómo quedará el mes («Cerrar así», sin casilla), y un modelo sin decidir lo impide; un segundo lote tardío del mismo mes solo publica la diferencia nueva; el Excel cuadra con la suma de snapshots; un modelo `unpriced` en Claude Enterprise permite cerrar y aparece como «N usos sin precio» en el Cierre y en el informe.
**Fuera de alcance:** PDF generado en servidor, envío por email.

### P3.3a · Cierre e informe en el servidor ✅

**Lee:** `AGENTS.md`, `06-valuation.md` (§ cierre de periodo), `03-domain.md` (invariante 7), `09-api-spa.md` (§ periodos, informes), `07-data-model.md` (§ periods, § valuation).
**Entregables:** migración `0015` (`period_snapshots` con `cost_usd` y `unpriced_events`, `period_snapshot_hours`); `closePeriod`/`reopenPeriod` en `valuation` con `periods.markClosed`/`markReopened` en la misma transacción y el bloqueo del mes (D193), guardas de D192, ajustes de D194; checklist por persona (días confirmados, alias sin decidir, usos sin valorar, dispositivos sin conexión y herramientas sin telemetría, D104); `GET/POST /v1/periods…` y `GET /v1/reports/clients/{id}?period&format=json|xlsx` (`exceljs`; Resumen, Tareas, Detalle y Ajustes); cuenta atrás con «cierre pendiente» (`daysLeft: null`, D196) en la API, `forge status`, la statusline y Tu trabajo.

### P3.3b · Cierre de mes e Informe de cliente en la SPA ✅

**Lee:** `AGENTS.md`, `09-api-spa.md` (§ pantallas Cierre e Informe), `DESIGN.md`, `docs/design/visual-direction.md` (§ Cierre de mes, § Informe), `11-insights.md` (§ 5, § 8), el prototipo (`docs/design/prototype/`), `contracts/openapi.yaml` (periods, reports).
**Entregables:** SPA `/period-close` (`docs/design/visual-direction.md` § Cierre de mes: titular y entradilla de 11 § 5, «Cerrar <mes>» desactivado con el motivo de `closeBlockedBy`, modelos sin decidir, «Días confirmados por persona» con la tira de días de `GET /v1/work-calendar` (D108) y los avisos de 11 § 8, total por suscripción con los ajustes y los usos sin precio, vista previa «Así quedará…» con «Cerrar así» / «Esperar», meses cerrados con reapertura con motivo y enlaces a sus informes) y `/reports` (fuera del menú: desde los meses cerrados de Cierre y desde cada cliente en Proyectos; vista previa A4 imprimible, siempre en claro, con el nivel de detalle Proyectos / Tareas / Tareas, PR y modelos; «Descargar PDF» con el diálogo de impresión y «Excel»; mes abierto = borrador; sin nombres de personas). Contador de Cierre de mes en el menú si hace falta (`GET /me`).

## P3.4a · Unidad de trabajo: vistas, reglas y API ✅

**Objetivo:** que cada issue cuente cuánto costó, cómo se trabajó y qué salió, y calcular las notas de la semana (D88, D89, D91, D92, D106).
**Lee:** `AGENTS.md`, `01-vision.md` (§ objetivo), `03-domain.md` (§ contrato, invariante 11), `07-data-model.md` (§ vistas de lectura), `09-api-spa.md` (§ API REST: unidad de trabajo, dashboards; § Pantallas: Tu trabajo, Issues y Ficha de la issue; notas de la semana), `11-insights.md` (§ 1–5, § 9, § 10).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F081 («El último contextLimit visto» hace que el % de llamadas pasadas cambie y no dice por qué orden); F082 (horas Redmine y estimadas «por issue» cuando solo existen por tarea); F083 («Issue entregada» exige un cierre «tras el despliegue de Forge», pero esa fecha no está configurada en ningún sitio); F105 (no se define qué issues son de una persona (Tu trabajo, Issues «Mías», «Entregaste N issues»)); F130 (las reglas son por issue pero las medidas son por sesión, y una sesión puede repartirse entre varias issues); F133 (los «días» de una issue, de una sesión y de la mediana no tienen definición ni redondeo); F134 (la medida por issue usa las horas de la tarea, que agrupa muchas issues; las horas Forge por issue no tienen cálculo). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Vistas `mv_session_stats` y `mv_work_units` (refresco en `reporting.refresh`); issues entregadas según D99; mediana por tipo de issue con muestra mínima de 10 por medida (invariante 11).
- API `GET /v1/dashboards/work-items`, `GET /v1/work-items/{id}/unit` y, en `GET /v1/dashboards/home`, los hitos de la PR, lo normal de cada tipo y las notas de la semana (`personId` solo manager); las cuatro reglas con umbrales en configuración, devueltas como `{rule, facts}`; límite efectivo de contexto (`v_context_limits`, D107).
**Aceptación:** tests: una sesión con llamadas del agente, subagentes y una compactación da los recuentos correctos en `mv_session_stats`; una sesión con 2 llamadas con el contexto ≥ 70 % no es de contexto alto y con 3 sí; un uso sin `contextLimit` toma el último visto para el mismo proveedor y modelo y, si no hay, la ventana de models.dev; la ficha de una issue suma el coste de sus usos y muestra rondas, CI y etapas de su PR; con 9 issues del tipo no hay mediana y con 10 sí; una issue cerrada `not_planned` no cuenta como entregada y una entregada sin PR mergeada cuenta en el coste pero no en el ciclo ni en las rondas (D99); cada regla con un caso que la dispara y otro que no.
**Fuera de alcance:** SPA, lo descartado en D94.

## P3.4b · Unidad de trabajo: Issues, ficha y Tu trabajo en la SPA ✅

**Objetivo:** enseñar la unidad de trabajo en la SPA y en el comentario de la PR.
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ Pantallas (Tu trabajo, Issues y Ficha de la issue), § Notas de la semana), `DESIGN.md`, `docs/design/visual-direction.md` (§ el trazo de la issue, Tu trabajo, Issues, Ficha de la issue), `11-insights.md` (§ 4, § 5, § 8), `05-attribution.md` (§ coste por PR).
**Entregables:**
- SPA `/work-items` (Issues), `/work-items/:id` (ficha; enlazada desde Tu trabajo, Issues, Horas, Proyectos y el comentario de la PR) y Tu trabajo completo (trazo con hitos y banda de lo normal, «N veces lo normal», notas al margen).
- Línea de referencia del comentario de la PR (D37, D91).
**Aceptación:** e2e: una persona no ve el Tu trabajo de otra y un manager sí; ni la ficha ni Issues muestran nombres a quien no es manager («Otra persona»). El comentario de la PR lleva la línea de referencia solo con al menos 10 issues entregadas del tipo.
**Fuera de alcance:** lo descartado en D94.
