# 09 · API y SPA

> **Cambia con F4** (D211, D212): Salud, Ajustes y Primeros pasos. Describe lo que corre hoy; el diseño nuevo está en `12-telemetry.md` y cada paquete de `docs/phases/phase-4.md` actualiza su parte.

## API REST

Fuente de verdad: `contracts/openapi.yaml`. Prefijo `/v1`. JSON, errores RFC 9457 (`application/problem+json`). Autenticación Bearer JWT de Keycloak. Paginación por cursor.

| Grupo | Endpoints | Quién |
|---|---|---|
| Ingesta | `POST /ingest/events` (cuerpo `{events: [...]}`, lote ≤ 500, gzip; un evento que no valida va a `rejected[]` sin rechazar el lote; respuesta `{accepted, duplicated, superseded, rejected[]}`, con motivo de rechazo `invalid | conflict | immutable_changed | clock` (D114); el `deviceId` debe ser de la persona del token, si no 403), `GET /ingest/channels` (canales que paga Hiberus, D58) | dispositivo |
| Dispositivos | `POST /devices` (registro idempotente: reutiliza el `deviceId` guardado o casa por `machine_hash`, D123), `POST /devices/heartbeat` (estado de cada recolector, D104; recuperación del mes, D168; responde `minCliVersion` y las peticiones de relectura pendientes del dispositivo, y registra las que el dispositivo confirma como hechas), `GET /me/devices` (cada dispositivo con su último `device_status`: herramientas, versión, estado y descartados), `DELETE /me/devices/{id}` | persona |
| Contexto | `GET /me/context?repo&branch` (tarea resuelta + gasto de hoy + gasto del mes por suscripción + días sin confirmar + días para la fecha objetivo de cierre desde el día 25, D50, D100) | dispositivo |
| Yo | `GET /me` (persona, rol, Primeros pasos — `onboarding: {steps, pending, dismissed}`, D169 — y contadores del menú: días sin confirmar, y, si es manager, cosas por decidir en Catálogo y lo que falla en Salud (D105), dispositivos sin conexión, recolectores en pausa (D104) y falta de clave Redmine o clave inválida en Ajustes; días con un envío a Redmine rechazado en Horas, D167; D95), `GET /me/credentials/redmine` (usuario de Redmine, últimos 4 caracteres, si es inválida y último envío, `lastExportAt`), `PUT /me/credentials/redmine` (422 si el email de Redmine no es el de la persona; 409 si cambia de usuario con entradas enviadas, D120; al guardar, se envían las horas `pending`/`failed`, también las rechazadas, D162), `DELETE /me/credentials/redmine` (las horas nuevas quedan pendientes), `PATCH /me/onboarding` `{intro?: true, dismissed?: true}` (marca «Antes de empezar» o «Terminar más tarde», D169) | persona |
| Horas | `GET /me/timesheets?from&to` (estado por día y de su envío a Redmine), `GET /me/timesheets/{date}` (estado del envío a Redmine del día y de cada línea, `export`, D160; líneas por tarea con desglose por issue + grupos "sin tarea" del día, cada uno con su `workItemId` y `chargeCodeError` si la issue no tiene tarea válida, D67; aviso de jornada, usos nuevos tras confirmar y la `version` del día, D154), `PATCH /me/timesheets/{date}/lines/{lineId}` `{version, minutes}` (D71, D154), `GET /me/assign-targets?q` (tareas Redmine de mis proyectos e issues GitHub; vacío → recientes y mis tareas asignadas), `POST /me/timesheets/{date}/assign` `{usageEventIds \| groupKey, chargeCodeId \| workItemId}` (sin reglas: no se recuerda para otros días, D85), `DELETE /me/timesheets/{date}/assign` `{usageEventIds \| groupKey \| lineId}` (deshacer, D158), `POST /me/timesheets/{date}/confirm` `{version}` (fija, congela la imputación y exporta horas, D70; 409 si el día cambió o queda algo «Sin tarea», D154), `POST /me/timesheets/{date}/reopen` (descongela; al reconfirmar corrige o borra en Redmine solo las entradas de Forge) | persona |
| Contexto activo | `POST /me/active-context` `{chargeCodeId \| workItemId, until?, deviceId?}` (sin `until`, hasta el final del día en Madrid; el nuevo cierra el anterior, D157), `DELETE /me/active-context` | persona |
| Catálogo | `GET/POST/PATCH /clients` (alta, nombre, archivar/recuperar, D86), `GET /projects`, `POST /projects` `{redmineProjectId, clientId}` (da de alta un candidato y encola una sincronización), `PATCH /projects/{id}` `{clientId?, archived?}`, `GET /redmine/candidates` (incluye `lastSyncAt` de `catalog.syncRedmine`, los descartados con `dismissed` y `lastHoursOn`/`recentHours`: por decidir solo los no descartados con horas recientes, D148; no se ofrecen los que tienen subproyectos ni los cerrados en Redmine, D149), `PATCH /redmine/candidates/{id}` `{dismissed}` (descartar o recuperar, D147), `POST /catalog/redmine-sync` (encola `catalog.syncRedmine`; 202, D146) | manager |
| Modelos | `GET /model-aliases?status` (cualquier estado; sin él, todos; los `pending` con su sugerencia; cada uno con `unvaluedUses`, los usos que esperan a ese alias, D144), `PATCH /model-aliases/{id}` `{status: confirmed, modelId} \| {status: unpriced}` (desde cualquier estado, auditado, D140), `GET /models?q` (modelos de models.dev para asignar uno; ≥ 2 caracteres, máx. 20) | manager |
| Suscripciones | `GET /subscriptions` (unidad, proveedor de respaldo, precio de hoy e historial), `POST /subscriptions/{id}/unit-prices` (precio por crédito desde una fecha, D81; con una `valid_from` que ya existe sustituye el valor, auditado, y revalora los meses abiertos; si la fecha cae en un mes cerrado → 409) | manager |
| Calendario | `GET /work-calendar?year` (jornada de cada día del año: festivos y días de jornada reducida, D108; lo usan Ajustes › Cuenta y la tira de Cierre de mes) | persona |
| Periodos | `GET /periods` (del mes de hoy al del lanzamiento, D192; sin fila = abierto; con el motivo de la última reapertura y por qué no se puede cerrar), `GET /periods/{p}/checklist` (bloqueos, días por persona, avisos, total por suscripción y ajustes que publica), `POST /periods/{p}/close`, `POST /periods/{p}/reopen {reason}` (D192–D196) | manager |
| Dashboards | `GET /dashboards/home?week&personId*` (`week` = fecha del lunes, `YYYY-MM-DD` en Madrid; Tu trabajo: lo pendiente de «Horas» (`pending`: días sin confirmar con sus minutos y coste, y días con un envío rechazado, D167), issues de la semana con sus sesiones (con contexto alto o no) y su coste (`issues`, D165) y, en `unit`, hitos, lo normal de su tipo, veces lo normal y la nota de la semana (P3.4a), días naturales hasta la fecha objetivo de cierre desde el día 25 (`close`, D100, D164), gasto del mes por día y suscripción con previsión (D145): el mes de hoy si la semana es la actual y, si no, el mes de su domingo; euros con 6 decimales, se redondean en la SPA, D142), `GET /dashboards/projects?period&mode=cost\|api` (Proyectos: por cliente y proyecto, IA por hora frente a la media, gasto diario, notas, detalle por tarea, las 5 issues con más gasto y, solo manager, por persona y el mes del informe que se enlaza, D198; «Sin imputar» aparte, D199; meses cerrados de su snapshot, D200; hasta 12 meses y sin meses futuros), `GET /dashboards/team?period&clientId&tool&personId*` (Equipo: hallazgos con los trazos típicos, lo normal de cada tipo y las cinco vistas, D91; muestra del periodo filtrado, D202–D206; `persons`, solo manager y nulo para el resto; `personId` sin el rol, 403; hasta 12 meses y sin meses futuros) | *`personId` y comparación entre personas solo manager (D92) |
| Unidad de trabajo | `GET /dashboards/work-items?scope=mine\|team&type&projectId&from&to` (Issues: `from`/`to` en meses, por defecto el en curso; en curso y entregadas con su coste, sesiones, hitos, lo normal de su tipo y la nota de su última semana con usos, D186; «Mías» = con usos de quien mira, con su parte, D180; en `team`, los nombres solo para managers y «Otra persona» para el resto), `GET /work-items/{id}/unit` (ficha: sesiones e hitos, coste, forma de trabajar, resultado, horas y lo normal de su tipo; nombres solo para managers) | persona / manager (D92) |
| Informes | `GET /reports/clients/{id}?period=…&format=json|xlsx` (mes cerrado: de sus snapshots, con los ajustes que publicó; abierto: borrador; PDF: vista imprimible, D69, D195) | manager |
| Webhooks | `POST /webhooks/github` (firma HMAC) | GitHub |
| Distribución | `GET /install.sh`, `GET /install.ps1`, `GET /downloads/*`, `GET /cli/versions` (`{latest, min}`; forma de `/downloads` en 08 § Actualización, D131), `GET /cli/config` (`{issuer, clientId}` de Keycloak para el device flow del CLI; el issuer es el mismo con el que la API valida, P1.3b2), `GET /web/config` (`{issuer, clientId}` del cliente `forge-web` para el login de la SPA, P2.1a) | público |
| Salud | `GET /healthz`, `GET /admin/health` (D105: recolección por harness y versión con su número de dispositivos, si están probadas, recolectores en pausa con los días que quedan antes de perder datos y registros malformados; peticiones de relectura y su avance; dispositivos sin conexión (D172), con CLI por debajo de `minCliVersion`, fallos de `doctor` y canales descartados; avisos del campo «Redmine» y alias pendientes; jobs fallidos, última pasada de cada job periódico con los atrasados (D171), webhooks de GitHub, proveedores de respaldo que models.dev ya no publica y, desde el 1 de noviembre, si falta el calendario laboral del año siguiente (D108) con sus pendientes por motivo; D58, D67, D102, D104), `POST /admin/resync-requests` `{toolKind, toolVersion?, since, minCliVersion, reason}` (pide a los dispositivos afectados que relean, D104; no aplica a Copilot en VS Code, cuyo fichero se trunca tras leerlo; 422 sin dispositivos; el avance cuenta hechas, pendientes y con Forge antiguo, sin los revocados ni los que llevan 14 días sin heartbeat, D170) | público / manager |

**Autorización** (D10, D63): solo roles de Keycloak (`forge-user`, `forge-manager`); middleware que aplica a cada consulta el ámbito de la persona: detalle propio siempre; agregados por cliente/proyecto para todos; detalle por persona solo `forge-manager`. Implementado en `application` (no en SQL ad hoc en controladores).

## SPA

React + Vite, TanStack Router (rutas tipadas) + TanStack Query (cliente `openapi-fetch` con los tipos que `make gen` saca de `contracts/openapi.yaml`), shadcn/ui + Tailwind, ECharts. Login OIDC PKCE (`oidc-client-ts`, tokens en memoria; vuelta del login en `/auth/callback`; cabeceras en `10` § Seguridad). Sin rol de manager, las rutas de Gestión salvo Proyectos explican que son para managers, sin enseñar nada. UI en español, `Intl` es-ES, modo claro/oscuro. Rendimiento: rutas con *lazy loading*; dashboards leen vistas materializadas. Aspecto y anatomía de cada pantalla: `DESIGN.md` y `docs/design/visual-direction.md` (D207).

### Navegación (D95)

El menú sigue el relato de D88 (saber, entender, mejorar) y es el mismo en todas las pantallas:

```
forge
Tu trabajo · Issues · Equipo        ← tu semana, tus issues y lo que aprende el equipo
Horas  1                            ← la revisión diaria (contador: días sin confirmar o con un envío rechazado, D167)
Gestión
  Proyectos · Cierre de mes · Catálogo  4 · Salud  2   (contadores: cosas por decidir; lo que falla en Salud)
Ajustes  1                          ← contador: dispositivos sin conexión, recolectores en pausa o falta de clave Redmine
```

Sin rol de manager, Gestión solo muestra Proyectos. El contador de Salud suma recolectores en pausa, dispositivos sin conexión (D172), trabajos fallidos y jobs periódicos atrasados (D105, D171). Las pantallas de detalle marcan su sección: la ficha de la issue marca Issues y el informe de cliente marca Cierre de mes. Los contadores salen de `GET /me` y son el aviso de lo pendiente: no hay banners.

### Pantallas

| Ruta | Pantalla | Perfil | Contenido clave |
|---|---|---|---|
| `/` | **Tu trabajo** (D36) | todos; manager con `?person=` | La semana de la persona. Hoja «Issues»: entregadas y en curso, cada una con su trazo sobre un calendario común (sesiones, merge, lo normal de su tipo), sus sesiones, su coste y cuántas veces lo normal; su nota de la semana, tras un icono (D208). Al lado, «Horas» si queda algo (cuánto, el cierre si se acerca y «Confirmar el jueves 17») y «Tu gasto en <mes>» (D82): total, previsión, gasto diario y coste por suscripción. Un manager abre el Tu trabajo de cualquiera desde Equipo |
| `/onboarding` | **Primeros pasos** | todos | Ruta propia, fuera del menú. Se abre al entrar en `/` sin dispositivos conectados y sin haberla pospuesto: qué recoge Forge, instalar (comando por SO, avanza solo con el primer heartbeat), clave Redmine (posponible; hecha si ya hay clave, venga de `forge setup` o de la SPA), recuperación del mes (D168). La columna de navegación lista los pasos; "Terminar más tarde" → Tu trabajo, que recuerda los que faltan (D169) |
| `/work-items` | **Issues** (D91) | todos | Mías / Todo el equipo, filtros de tipo y proyecto. Las issues en curso y las entregadas (D99) en el periodo, con la misma fila que Tu trabajo. En «Todo el equipo», quien no es manager ve «Otra persona» en lugar del nombre (D92). Cada fila abre su ficha |
| `/work-items/:id` | **Ficha de la issue** (D91) | todos | Titular con el título de la issue. Hojas: «Día a día» (el trazo grande con sus hitos, una sesión seleccionable, y la nota), «Sesiones» (tabla sincronizada con el trazo; la columna Persona solo para managers) y, al lado, «Frente a una <tipo> normal» (cada medida y lo normal), «Modelos» y «Datos» (cliente, proyecto, tarea y PR). Se abre desde Tu trabajo, Issues, Horas, Proyectos y el comentario de la PR |
| `/team` | **Equipo** (D91, D93) | todos (agregado); manager con persona | Para la retro mensual: el hallazgo del periodo como titular, los trazos típicos que lo prueban y las cinco vistas (ver abajo; las tres primeras, en una tabla con los tipos en columnas). Manager: filtro por persona y tabla «Feature por persona» (D92); cada nombre abre su Tu trabajo |
| `/timesheet` | **Horas** (D62) | todos | Hoja del día (se cambia con las flechas, «Hoy» o el mes): una línea por tarea Redmine (horas sugeridas editables, coste, de dónde viene), «Sin tarea» agrupado dentro del día: se marca y se asigna a una tarea o issue desde la barra flotante (recientes primero, D209), aviso de jornada (D84) y «Confirmar y enviar a Redmine»; al lado, el mes con el estado de cada día; aviso de usos nuevos tras confirmar; atajos de teclado |
| `/projects` | **Proyectos** (D20) | todos (agregado); «Por persona» solo manager | Proyectos por cliente, de más a menos IA por hora (gasto IA ÷ horas Redmine, D52), con el gasto diario del periodo, el total del área y la media. Al pie, «Sin imputar» (D199) y el total del área. La fila abre su ficha. Periodo: mes, mes anterior, 3 meses; Coste / Tarifa API |
| `/projects/:id` | **Ficha de un proyecto** (D209) | todos (agregado); «Por persona» y el informe solo manager | Con el mismo periodo y cifra que la lista: gasto día a día, por tarea de Redmine e issues con más gasto (por herramienta, D59); al lado, su IA por hora frente al área y por persona. Lee `GET /v1/dashboards/projects` |
| `/period-close` | **Cierre de mes** (D50) | manager | Titular con lo que falta para cerrar y, al lado, «Cerrar <mes>» (desactivado con el motivo si hay bloqueos). Hojas: modelos sin decidir (bloquean), días confirmados por persona (no bloquean, D50; con el aviso de dispositivos sin conexión o recolectores en pausa y enlace a Salud, D55, D104, D105), total por suscripción con los ajustes de meses anteriores (D55) y los usos sin precio (D103) y meses cerrados (versión, reapertura con motivo y enlace a sus informes de cliente) |
| `/reports` | **Informe de cliente** (D49) | manager | Fuera del menú: se abre desde Cierre de mes y desde Proyectos. Vista previa A4 imprimible (PDF desde el navegador, D69) + Excel; mes abierto = borrador; si hay usos sin precio, una línea por proyecto y una nota al pie (D103) |
| `/catalog` | **Catálogo** | manager | «Sincronizar» (Redmine) y cuatro pestañas: **Por decidir** (se abre en ella si hay algo: proyectos de Redmine sin cliente con horas recientes, D148, y modelos sin identificar), **Clientes** (alta, renombrar, archivar; D86), **Proyectos** (por cliente; «cerrado en Redmine» si lo está, D149; los demás de Redmine, plegados) y **Suscripciones** (unidad y precio por crédito desde una fecha, D81). Los canales no se editan aquí: son un seed (D96) |
| `/health` | **Salud** (D105) | manager | ¿Estamos perdiendo datos? Titular con lo más urgente y su plazo. Hojas: versiones por revisar (en pausa con los días antes de perder datos, sin probar), relecturas («Pedir relectura» y su avance), dispositivos con problemas (estados de `11-insights.md` § 7), issues con una tarea de Redmine que no vale y servidor (último barrido de valoración e imputación con lo pendiente, trabajos fallidos). Cada fila se abre con qué pasa con los datos, qué comando lo arregla y a quién afecta (D209). Solo escribe la relectura |
| `/settings` | **Ajustes** | todos | Abre en lo que no funciona, si lo hay. Pestañas **Cuenta** (clave Redmine; jornada y calendario laboral, D84, D108, y acceso, solo lectura), **Dispositivos** (estado, último envío, herramientas con su versión y su estado: leyendo, versión no probada o en pausa con qué pasa con los datos, D104; usos descartados, quitar y añadir) y **Privacidad** (D59: qué se recoge y para qué, qué no, un evento tal cual sale del equipo, las rutas en claro relativas al home y sin usuario, quién ve qué y el aviso del equipo pequeño, D79) |

### Equipo: las cinco vistas (D91)

Todas por tipo de issue (D93), sobre issues entregadas (D99) y con medianas; un tipo con menos de 10 issues entregadas en el periodo no tiene referencia y no se compara (invariante 11). Definiciones de cada cifra: `11-insights.md` § 5.1.

1. **Coste y ciclo**: mediana de coste y de días (rama creada → merge) por issue entregada, con su variación frente al periodo anterior.
2. **Qué salió**: rondas de revisión, % de PRs con CI en rojo antes del merge, % cerradas sin merge, % de issues reabiertas.
3. **Cómo se trabajó**: contexto máximo sobre el límite efectivo (D107), sesiones con contexto alto, compactaciones por issue, turnos de la persona por issue, % de coste en subagentes, tasa de caché.
4. **Modelo y esfuerzo**: reparto del coste por modelo y nivel de esfuerzo en cada tipo de issue.
5. **Por herramienta**: coste y resultado por harness. El resultado de cada issue cuenta en su herramienta dominante, la de más coste, igual que en el filtro; el coste se reparte entre todas (D202).

Filtros: periodo (último mes, 3 meses, 6 meses), cliente, herramienta y, solo managers, persona.

**Periodos de los filtros** (Equipo, Issues, Proyectos): meses naturales en Madrid. «Último mes» (o «mes») = el mes en curso, provisional; «mes anterior» = el último mes completo; «3 meses» y «6 meses» = el mes en curso y los 2 o 5 anteriores. El periodo anterior (H3, variaciones) son los mismos meses desplazados. En la API, `period=YYYY-MM` o `YYYY-MM..YYYY-MM`.

### Notas de la semana (D91, D106)

Observaciones de **cinco reglas fijas** sobre los usos de la persona en la semana (sin IA; umbrales en la configuración de `reporting`, revisables tras el primer mes). Cada nota es un hecho con cifras más un consejo fijo de su regla; sale tras un icono en la fila de la issue que la produce en Tu trabajo e Issues (una por issue: la de más peso en el coste) y a la vista en la ficha. Condiciones, plantillas y ejemplos: `11-insights.md` § 4.

| Regla | Se cumple si… | Cómo se ve |
|---|---|---|
| Contexto alto | Alguna sesión de la issue es **sesión con contexto alto**: 3 o más llamadas con el contexto ≥ 70 % del límite efectivo (D107) sin compactar ni empezar sesión nueva | Nota con el pico, la duración y el peso en el coste; las sesiones afectadas en rojo en el trazo y en la tabla de la ficha |
| Muchas compactaciones | Una issue acumula 3 o más compactaciones en la semana (`initiator = compaction`; sin heurística, D107) | Nota |
| Esfuerzo alto en turnos cortos | Más del 30 % del coste de la issue en la semana va a turnos de ≤ 3 llamadas con esfuerzo `high` o `max` | Nota |
| Caché baja | Sesiones de 10 o más llamadas con tasa de caché < 50 % | Nota |
| Issue cara | Una issue (también en curso, con su coste hasta hoy) cuesta más de 2× la mediana de su tipo (con referencia, invariante 11) | «3,2 veces lo normal» en rojo junto a su coste |

Sin nota, la fila no dice nada.

### Titulares, hallazgos y estados (D106)

- **Titulares y entradillas** de cada pantalla: plantillas fijas en `11-insights.md` § 5.
- **Equipo**: el titular es el hallazgo de mayor efecto de un catálogo fijo de cuatro (contexto lleno, esfuerzo, evolución, compactaciones), cada grupo con al menos 10 issues entregadas; los dos siguientes ocupan sus hojas. Los trazos típicos son la issue entregada más cerca de la mediana de coste de su grupo (`11-insights.md` § 5.2–5.3).
- **Proyectos**: nota de variación (IA por hora ±25 % frente al periodo anterior) y de concentración (una tarea con ≥ 50 % del gasto) (`11-insights.md` § 6).
- **Dispositivos** (Ajustes y Salud): sin conexión (dos días laborables sin heartbeat, rojo; en grafito y sin contar si otro dispositivo de la persona sí se conecta, D172; lo calcula el servidor, `connection` en `GET /me/devices`), sin uso (con heartbeat, grafito, no es un problema), herramienta en pausa, versión no probada, Forge antiguo, VS Code sin configurar y usos descartados (`11-insights.md` § 7).
- La API devuelve cada regla con sus cifras (`{rule, facts}`); la SPA compone el texto.

### Principios de UX

- **Cada pantalla empieza por su conclusión**: el titular es el hallazgo, con cifras; las pruebas van debajo.
- **Una cosa, una vez** (D207): lo que dice el título no lo repite la entradilla, ni la fila lo que dice su columna.
- **Dos líneas por fila** (D208), **un marco que no se mueve y cada acción según a qué afecta** (D209).
- **Cero estados vacíos mudos**: cada vacío explica lo que pasó y el siguiente paso, con el arreglo en el mismo sitio (p. ej. la clave de Redmine se pega en Horas).
- **Una acción principal por pantalla**, en la hoja a la que afecta o en la cabecera.
- **La naturaleza de cada cifra se ve, no se etiqueta**: provisional (mes abierto, día sin confirmar) con el estilo lápiz; estimado (sin tokens) y calculado (sin coste reportado) con una nota junto a la cifra. Sin badges.
- **Lo pendiente se cuenta en el menú** (Horas, Catálogo, Salud, Ajustes) y en la acción principal de Tu trabajo; sin banners. Desde el día 25, también en la statusline y en `forge status` (D50).
- Accesibilidad AA, colores de gráficos validados en claro/oscuro.
