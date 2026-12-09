# F3 · Integraciones, decisión y cierre

Resultado: PRs de GitHub enlazadas con sus issues y su tarea Redmine, con coste y señales de resultado (issues, ramas y campo «Redmine» llegan antes, en P2.3c); la issue como unidad de trabajo, con Issues, su ficha y las notas de la semana en Tu trabajo; Proyectos y Equipo; cierre mensual con snapshot e informe por cliente. **P3.1 va primero**; después P3.4a → P3.4b → P3.2, y P3.3 en paralelo.

## P3.1 · PR: coste y resultado

**Objetivo:** publicar el coste de cada PR, enlazarla con sus issues y su tarea, y guardar sus señales de resultado (D38, D46, D47, D75, D83, D90).
**Lee:** `AGENTS.md`, `04-acl.md` (§ GitHub), `05-attribution.md` (§ coste por PR), `07-data-model.md` (§ catalog, § reporting, § vistas de lectura), ADR-10.
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F064 (el estado de la PR no está enumerado y faltan transiciones de PR reabierta e issue borrada o transferida); F102 (el coste de PR es para «todos», pero su único consumidor es la Action del plan B, que no tiene JWT de persona); F156 (comentario de coste en repos públicos o con colaboradores externos). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Webhooks `pull_request`, `pull_request_review`, `check_suite` y `workflow_run` en `integrations/github` (creado en P2.3c); permisos *Checks: read* y *Actions: read*. Sync de `ChangeRequest` (con rama base, tamaño y etapas) + issues de cierre + `change_request_reviews` y `change_request_checks`; sin importar PRs anteriores a la instalación (D75).
- Detección de ramas de integración (`05` § ramas de integración) y recálculo del coste de las PRs afectadas cuando una rama entra o sale.
- Vista `mv_change_request_costs` (ventana de la rama, sin ramas de integración, D75), `GET /v1/change-requests/cost`, job `reporting.prComment` (debounce 15 min, final al merge, upsert por marcador `<!-- forge:pr-cost -->`). La línea de referencia del comentario llega en P3.4b.
**Aceptación:** tests: dos actualizaciones de PR generan un solo comentario editado; desglose por herramienta correcto; el comentario no contiene nombres (D59); un uso en `develop` no entra en ninguna PR; tras una PR `develop → pre`, un uso en `pre` no entra en la PR `pre → main`; con la PR `56-login-parte2 → 56-login`, la PR de `56-login` (issue #56) sigue sumando su rama; una rama sin issue que pasa a ser destino recalcula la PR que sale de ella; un uso en la rama antes de crearse la rama (o la PR) no cuenta; dos revisiones humanas sobre el mismo commit = 1 ronda y una revisión de bot no cuenta; un check en rojo en una head anterior cuenta como CI en rojo antes del merge; el check de Copilot y `action_required` no cuentan; ningún cuerpo de revisión ni mensaje de commit se guarda.
**Fuera de alcance:** `forge branch` (backlog).

## P3.2 · Dashboards: Proyectos y Equipo

**Objetivo:** convertir datos en decisiones (D20): rentabilidad por proyecto y prácticas del equipo (D91, D92, D93).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ pantallas Proyectos y Equipo, Equipo: las cinco vistas, principios UX), `06-valuation.md` (§ las tres cifras), `07-data-model.md` (§ vistas de lectura), `DESIGN.md`, `docs/design/visual-direction.md` (§ Proyectos, Equipo), `11-insights.md` (§ 1, § 2, § 3, § 5.1–5.4, § 6, § 9).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F106 (proyectos (todos) enlaza al informe de cada cliente, pero el informe y los periodos son solo de manager); F107 (los proyectos Redmine sin cliente no tienen tabla, pero se cuentan y llevan importe); F109 («Coste y resultado por harness» y el filtro por herramienta no definen cómo se asigna una issue a una herramienta); F141 (la previsión lineal no tiene fórmula); F146 (los proyectos de Redmine sin cliente no tienen tabla y su importe «96,40 € sin cliente» no tiene fuente). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Vista `mv_daily_person_project` (refresco 5 min).
- API `/v1/dashboards/{projects,team}` con autorización por ámbito (D10, D63, D92).
- SPA `/projects` (por cliente y proyecto: IA por hora frente a la media, gasto diario, Coste / Tarifa API, detalle por tarea, issues con más gasto y, solo managers, por persona; enlace al informe de cada cliente) y `/team` (hallazgo del periodo del catálogo fijo, trazos típicos, lo normal de cada tipo y las cinco vistas de `09-api-spa.md`, D106, sobre las vistas de P3.4a; filtro y tabla por persona solo para managers, con enlace al Tu trabajo de cada persona).
- Naturaleza de cada cifra (provisional con estilo lápiz; estimado y calculado con nota); paleta validada en claro/oscuro.
**Aceptación:** tests de autorización (no-manager no ve detalle ajeno ni comparaciones entre personas); un tipo con menos de 10 issues entregadas muestra "sin referencia"; un hallazgo con un grupo de 9 issues no se evalúa y, entre dos válidos, gana el de mayor efecto; el trazo típico es la issue más cerca de la mediana; cada nota de Proyectos con un caso que la dispara y otro que no; la suma de Proyectos de un mes cuadra con Σ coste de los usos imputados (más "Sin imputar").
**Fuera de alcance:** alertas, lo descartado en D94.

## P3.3 · Cierre mensual e informe cliente

**Objetivo:** congelar el mes y generar el informe repercutible (D21, D49, D50).
**Lee:** `AGENTS.md`, `06-valuation.md` (§ cierre de periodo), `03-domain.md` (invariante 7), `09-api-spa.md` (§ periodos, informes, pantallas Cierre e Informe), `07-data-model.md` (§ periods, § valuation), `DESIGN.md`, `docs/design/visual-direction.md` (§ Cierre de mes, § Informe), `11-insights.md` (§ 5, § 8).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F035 (no se define qué se puede hacer con un día sin confirmar de un mes ya cerrado); F047 (carrera entre cerrar el periodo y usos o valoraciones que llegan durante el cierre); F048 (la fórmula del ajuste recoge cambios de catálogo, no fija su granularidad y diverge de D55); F049 (faltan guardas del cierre: orden de meses, mes en curso, cierre repetido y creación de la fila); F075 (el snapshot no guarda horas, PR ni usos sin precio que el informe de un mes cerrado muestra). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- `closePeriod`/`reopenPeriod` (auditados; marcan el estado en `periods` en la misma transacción, D115; reabrir solo el último mes cerrado), checklist por persona (días confirmados, alias sin decidir, consumos sin valorar, dispositivos sin conexión y recolectores en pausa, que no bloquean, D104), `period_snapshots` versionados, ingesta tardía y medidas corregidas por `parserRev` (D56, D104) como línea "Ajustes de meses anteriores" (D55), descontando los ajustes ya publicados.
- Comprobar que los recordatorios desde el día 25 (entregados en P2.5) pasan a «cierre pendiente» con el cierre real y desaparecen al cerrar (D50, D100). Cierre con días sin confirmar: el manager confirma que cierra con ellos como están (no bloquean, D50).
- SPA `/period-close` (`docs/design/visual-direction.md` § Cierre de mes; la tira de días usa `GET /v1/work-calendar`, D108) y `/reports` (fuera del menú: se abre desde los meses cerrados de Cierre y desde cada cliente en Proyectos): vista previa imprimible (el navegador genera el PDF) y export Excel (`exceljs`) con desglose cliente → proyecto → tarea → work item/PR → modelo, horas y €/h IA, y la línea de usos sin precio (D103).
**Aceptación:** tras cerrar, nuevas asignaciones, vínculos o precios no alteran importes del mes; un consumo tardío no cambia el snapshot y aparece como ajuste en el cierre siguiente, igual que un consumo de un mes cerrado cuyas medidas sustituye un `parserRev` mayor; reabrir + recerrar crea versión +1; reabrir un mes anterior al último cerrado → error; con días sin confirmar se cierra tras la vista previa de cómo quedará el mes («Cerrar así», sin casilla), y un modelo sin decidir lo impide; un segundo lote tardío del mismo mes solo publica la diferencia nueva; el Excel cuadra con la suma de snapshots; un modelo `unpriced` en Claude Enterprise permite cerrar y aparece como «N usos sin precio» en el Cierre y en el informe.
**Fuera de alcance:** PDF generado en servidor, envío por email.

## P3.4a · Unidad de trabajo: vistas, reglas y API

**Objetivo:** que cada issue cuente cuánto costó, cómo se trabajó y qué salió, y calcular las notas de la semana (D88, D89, D91, D92, D106).
**Lee:** `AGENTS.md`, `01-vision.md` (§ objetivo), `03-domain.md` (§ contrato, invariante 11), `07-data-model.md` (§ vistas de lectura), `09-api-spa.md` (§ unidad de trabajo, dashboards; pantallas Tu trabajo, Issues y Ficha de la issue; notas de la semana), `11-insights.md` (§ 1–5, § 9, § 10).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F081 («El último contextLimit visto» hace que el % de llamadas pasadas cambie y no dice por qué orden); F082 (horas Redmine y estimadas «por issue» cuando solo existen por tarea); F083 («Issue entregada» exige un cierre «tras el despliegue de Forge», pero esa fecha no está configurada en ningún sitio); F105 (no se define qué issues son de una persona (Tu trabajo, Issues «Mías», «Entregaste N issues»)); F130 (las reglas son por issue pero las medidas son por sesión, y una sesión puede repartirse entre varias issues); F133 (los «días» de una issue, de una sesión y de la mediana no tienen definición ni redondeo); F134 (la medida por issue usa las horas de la tarea, que agrupa muchas issues; las horas Forge por issue no tienen cálculo). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Vistas `mv_session_stats` y `mv_work_units` (refresco en `reporting.refresh`); issues entregadas según D99; mediana por tipo de issue con muestra mínima de 10 por medida (invariante 11).
- API `GET /v1/dashboards/work-items`, `GET /v1/work-items/{id}/unit` y, en `GET /v1/dashboards/home`, los hitos de la PR, lo normal de cada tipo y las notas de la semana (`personId` solo manager); las cinco reglas con umbrales en configuración, devueltas como `{rule, facts}`; límite efectivo de contexto (`v_context_limits`, D107).
**Aceptación:** tests: una sesión con turnos `user`, subagentes y una compactación da los recuentos correctos en `mv_session_stats`; una sesión con 2 llamadas con el contexto ≥ 70 % no es de contexto alto y con 3 sí; un uso de Copilot CLI sin `contextLimit` toma el último visto en VS Code para el mismo modelo; la ficha de una issue suma el coste de sus usos y muestra rondas, CI y etapas de su PR; con 9 issues del tipo no hay mediana y con 10 sí; una issue cerrada `not_planned` no cuenta como entregada y una entregada sin PR mergeada cuenta en el coste pero no en el ciclo ni en las rondas (D99); cada regla con un caso que la dispara y otro que no.
**Fuera de alcance:** SPA, lo descartado en D94.

## P3.4b · Unidad de trabajo: Issues, ficha y Tu trabajo en la SPA

**Objetivo:** enseñar la unidad de trabajo en la SPA y en el comentario de la PR.
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ Pantallas (Tu trabajo, Issues y Ficha de la issue), § Notas de la semana), `DESIGN.md`, `docs/design/visual-direction.md` (§ el trazo de la issue, Tu trabajo, Issues, Ficha de la issue), `11-insights.md` (§ 4, § 5, § 8), `05-attribution.md` (§ coste por PR).
**Entregables:**
- SPA `/work-items` (Issues), `/work-items/:id` (ficha; enlazada desde Tu trabajo, Issues, Horas, Proyectos y el comentario de la PR) y Tu trabajo completo (trazo con hitos y banda de lo normal, «N veces lo normal», notas al margen).
- Línea de referencia del comentario de la PR (D37, D91).
**Aceptación:** e2e: una persona no ve el Tu trabajo de otra y un manager sí; ni la ficha ni Issues muestran nombres a quien no es manager («Otra persona»). El comentario de la PR lleva la línea de referencia solo con al menos 10 issues entregadas del tipo.
**Fuera de alcance:** lo descartado en D94.
