# F5 · El código cumple el diseño

**Resultado usable:** el envío no se para sin motivo, no se pierde ni se borra nada que valga, y cada pantalla dice lo que es.

Decisiones: D216 a D220, y las que cita cada paquete. Origen: la lectura del código frente a la documentación del 2026-12-23, con 30 fallos numerados. Cada uno está en el apartado **Corrige** de un paquete, con el sitio del código donde se ve; el 14 y el 22, en dos, porque tienen parte de servidor y parte de CLI.

## Condición de entrada

Ninguna: no depende de nadie de fuera. **P5.1 se publica antes del 1 de enero de 2027**: ese día Proyectos y Equipo empiezan a comparar enero con diciembre, que solo tiene datos desde el 15.

## Orden

Además de su «Lee», cada paquete lee las decisiones que cita (una fila cada una en `docs/grilling/decisions.md`). El diseño ya está en los documentos: un paquete no los cambia, salvo donde su «Entregables» lo dice.

```
P5.1 ─► P5.2a ─► P5.2b ─┬─► P5.2c ─► P5.2d
                        └─► P5.5b
P5.3a ─► P5.3b ─► P5.3c
P5.4a ─► P5.4b ─► P5.4c ─► P5.4d ─► P5.4e
P5.5a
P5.6a ─► P5.6b
                    todo lo anterior ─► F4
                    P4.4a ─► P5.7a ─► P5.7b
```

| Bloque | Qué arregla | Paquetes |
|---|---|---|
| 1 · Lanzamiento | Comparaciones con un mes a medias | P5.1 |
| 2 · Envío | El uso llega siempre, y a su dueño | P5.2a–d |
| 3 · Redmine y GitHub | Lo guardado sigue a la realidad sin borrar de más | P5.3a–c |
| 4 · Pantallas | Cada pantalla dice lo que es | P5.4a–e |
| 5 · Control | Auditoría, claves de cifrado y usos rechazados | P5.5a–b |
| 6 · Cifras | Sesiones de subagentes y tarifa API | P5.6a–b |
| 7 · Código | Dominio sin nombres de herramientas y métricas con tests | P5.7a–b |

- Con una sola sesión a la vez, el orden es el de la tabla. P5.3a es el único que evita una pérdida que no se arregla sola: si hay prisa, va justo después de P5.1.
- **F4 empieza con los bloques 1 a 6 cerrados**, y tiene que estar publicada antes de febrero de 2027 (VS Code retira el agente Local). El bloque 7 va después de P4.4a, que toca los mismos ficheros.
- **Migraciones**: las llevan P5.5b, P5.6a y P5.6b. No van en paralelo entre sí ni con P4.4a (Drizzle las encadena).
- P5.4b, P5.4c y P5.4d tocan `contracts/openapi.yaml` o las mismas pantallas: de una en una.
- **Publicación del bloque 2**: primero `server-v*` con P5.2a, que basta para proteger a los CLI instalados: ya repiten ante un 503. Después `cli-v*` con P5.2b, P5.2c y P5.2d, y `MIN_CLI_VERSION`. Un equipo con el envío ya parado no manda heartbeat y no se actualiza solo: su dueño ejecuta `forge update` y `forge login`.
- **Publicación de P5.5b**: cambia el heartbeat, así que lleva su `server-v*` y, después, su `cli-v*`.

## Bloque 1 · Lanzamiento

### P5.1 · Fecha de lanzamiento

**Objetivo:** que nada se compare ni se cuente con días en los que Forge no estaba (D179, D201).
**Lee:** `AGENTS.md`, `11-insights.md` (§ 5, § 6), `phase-4.md` (P4.6a, P4.6c).
**Corrige:**
- (7) La comparación con el periodo anterior acepta el mes del lanzamiento aunque Forge empezara a mitad: compara meses, no días (`reporting/application/projects.ts`, `reporting/application/team.ts`).
- (2) Tu trabajo cuenta como entregadas issues cerradas antes del lanzamiento (`classifyIssue` en `reporting/domain/week-issues.ts`). Hoy no se ve en pantalla: la SPA solo pide la semana en curso.

**Entregables:**
- Una sola función en `reporting/domain`, que usan Proyectos y Equipo: el periodo anterior se compara solo si su **primer día** es `FORGE_LAUNCH_DATE` o posterior.
- `classifyIssue` recibe la fecha de lanzamiento y usa `isDelivered`, como Issues y Equipo.
- No se toca el primer mes que se puede cerrar (D192), que sí va por meses.

**Aceptación:** con lanzamiento el 15-12-2026, enero no se compara con diciembre y febrero sí con enero; con lanzamiento el 1-12-2026, enero sí se compara; con «3 meses», solo si los tres anteriores son enteros; una issue cerrada el 14-12-2026 no es entregada en Tu trabajo. `server/test/integration/team.test.ts` espera hoy la comparación con diciembre: se corrige. Publicado antes del 1 de enero de 2027.
**Fuera de alcance:** la fecha de lanzamiento de F4 (P4.6c).

## Bloque 2 · Envío

### P5.2a · El servidor distingue sus fallos

**Objetivo:** que el servidor diga si el token no vale, si no puede comprobarlo o si la persona no tiene acceso (D216).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ API REST), `04-acl.md` (§ ACL de Keycloak), `08-cli.md` (§ Daemon), `10-cross-cutting.md` (§ Seguridad).
**Corrige:**
- (14, servidor) Si Keycloak no sirve sus claves un momento, el servidor responde 401 a tokens válidos (`integrations/keycloak/jwt-identity-provider.ts` convierte cualquier error en token inválido), y cada daemon que envíe entonces se para hasta que su dueño entra otra vez.
- (22, servidor) «Sin acceso a Forge» y «Dispositivo no autorizado» son dos 403 que solo se distinguen por su texto (`shared/http/problem.ts` siempre pone `about:blank`).
- La reingesta compara el `deviceId` (`sameIdentity` en `usage/domain/usage-event.ts`): quien dio de alta otra vez su equipo no puede corregir usos anteriores (D114).

**Entregables:**
- Error `provider_unavailable` en el puerto de identidad, que `requirePerson` traduce a 503. Son 503: fallo de red, tiempo agotado al pedir las claves, y claves o respuesta que no se entienden. El resto (firma, emisor, audiencia, caducidad, clave desconocida) sigue en 401.
- Los cuatro `type` de `09-api-spa.md` § API REST en `problem.ts`, en los sitios que los usan y en `openapi.yaml`.
- La SPA decide «Forge no está conectado a Redmine» por el `type`, no por cualquier 503 (`keyState` en `web/src/screens/timesheet-model.ts`; `saveError` y los reintentos de `web/src/screens/redmine-key.tsx`; también Ajustes y Primeros pasos). Va aquí: sin ello, el 503 nuevo diría eso mismo con Keycloak caído.
- La reingesta conserva el primer `deviceId` y no lo compara.

**Aceptación:** con el JWKS caído, 503 y ningún 401; con un token caducado, de otro emisor o de otra audiencia, 401; cada 403 con su `type`; con 503 de identidad, Horas no dice que falte Redmine; un `parserRev` mayor con otro `deviceId` de la misma persona da `superseded`. Tests en `keycloak-claims.test.ts`, `authenticate.test.ts`, `api.test.ts` e `ingest-plan.test.ts`.
**Fuera de alcance:** el CLI (P5.2b).

### P5.2b · El envío no se para ni aparta sin motivo

**Objetivo:** que solo paren el envío las tres causas de D216, y que lo demás se repita solo.
**Lee:** `AGENTS.md`, `08-cli.md` (§ Comandos, § Daemon, § Centro Forge), `09-api-spa.md` (§ API REST), `11-insights.md` (§ 8), `docs/design/visual-direction.md` (§ Statusline).
**Corrige:**
- (15) Un 404 o un 408 del proxy aparta en `dead_letter` hasta 500 usos válidos (`fail` en `cli/internal/queue/sender.go`).
- (14, CLI) Un 401 para el envío sin probar antes a renovar el token (`fail`, y el heartbeat en `cli/internal/cli/daemon.go`).
- (22, CLI) A quien pierde el rol se le dice «dispositivo revocado» y se le manda a `forge login`, que falla (`cli/internal/hint/hint.go`, `cli/internal/tui/status.go`).

**Entregables:**
- `fail` según `08-cli.md` § Daemon: red, 5xx, 404, 408 y 403 sin `type` conocido, backoff; 401, renovar una vez y repetir la petición, y si sigue, backoff; solo paran `invalid_grant` o no tener credenciales, dispositivo revocado y cuenta sin acceso. El heartbeat sigue las mismas reglas.
- La fuente del token admite forzar la renovación, bajo el mismo `credentials.lock`, y la petición se puede enviar dos veces.
- Motivo de bloqueo `no_access`, con su texto en `forge status`, `forge setup`, `forge doctor`, la statusline y el toast: «Tu cuenta no tiene acceso a Forge: pide el rol forge-user a quien gestiona Forge», y después `forge login`.
- `forge setup` dice «sin Redmine» por el `type`, no por cualquier 503 (`cli/internal/setup/redmine.go`). Con otro 503, la clave queda pendiente porque Forge no responde.
- Un uso que el servidor acepta se borra de `dead_letter`. La primera vez que arranca, esta versión devuelve a la cola lo que se apartó por un 404 o un 408.

**Aceptación:** 404, 408 y 503 dejan la cola entera y repiten con backoff; 401 con refresco posible envía sin que la persona haga nada; 401 tras renovar no para el envío; `invalid_grant` y los dos 403 conocidos lo paran, cada uno con su texto; un 400 del lote entero sigue yendo a `dead_letter`; lo apartado por un 404 se envía al actualizar y sale de `dead_letter`. Se corrigen los tests que fijan hoy lo contrario: `TestWholeBatchClientErrorIsDeadLettered`, `TestUnauthorizedBlocksSendingAndKeepsQueue`, `TestForbiddenBlocks`, `TestHeartbeatForbiddenBlocksSending` y `TestStatusBlocked`.
**Fuera de alcance:** enseñar los rechazados en Salud (P5.5b).

### P5.2c · El dispositivo y su dueño

**Objetivo:** que quitar y volver a dar de alta un equipo no atasque la cola, y que nadie envíe el uso de otra persona (D123, D217).
**Lee:** `AGENTS.md`, `08-cli.md` (§ Comandos, § Daemon, § Centro Forge), `07-data-model.md` (§ identity), `docs/design/visual-direction.md` (§ Ajustes).
**Corrige:**
- (13) Tras quitar un dispositivo en Ajustes, `forge login` no reanuda el envío: los usos de la cola llevan el id anterior y el servidor rechaza el lote entero con 403, también lo nuevo que va detrás (`register` en `cli/internal/login/login.go`; `ingest.ts`). Además, `forge login` deja entrar con otra cuenta en el mismo `~/forge`, y su cola pasaría a esa persona.
- (23) Un equipo WSL se registra como `linux` (`register` usa el sistema con el que se compiló).

**Entregables:**
- El `deviceId` se pone al enviar, no al encolar, y se vuelve a leer antes de cada heartbeat: un `forge login` puede cambiarlo con el daemon en marcha.
- `settings` guarda el email del dueño y el servidor del dispositivo. `forge login` los compara **antes** de guardar las credenciales, el email sin distinguir mayúsculas. Los dos casos de D217 no entran, no tocan nada y dicen qué hacer.
- `forge setup` vuelve a pedir login también con el envío parado (`needsLogin` en `cli/internal/cli/setup.go`).
- El sistema sale de `service.DetectPlatform()`. Un equipo ya registrado se corrige en su siguiente `forge login`.
- En Ajustes, el diálogo de quitar un dispositivo dice lo que pasa: lo pendiente se envía si se vuelve a entrar en él (`web/src/screens/settings.tsx` dice hoy que se pierde).

**Aceptación:** con usos en cola, quitar el dispositivo y entrar otra vez los envía todos con el id nuevo; otra cuenta no entra y credenciales, cola y dueño quedan como estaban; la misma cuenta con el email en mayúsculas entra; hacia otro servidor con la cola llena no entra y dice cuántos usos hay y de qué servidor, y con la cola vacía sí; en WSL el dispositivo sale como `wsl`. A mano, con el Keycloak real: quitar y volver a entrar, y entrar desde WSL.
**Fuera de alcance:** saber de quién es una cola de antes de guardar el dueño: la adopta quien entre primero.

### P5.2d · El servidor elegido se mantiene

**Objetivo:** que el daemon envíe al servidor con el que se instaló Forge (D217).
**Lee:** `AGENTS.md`, `08-cli.md` (§ Comandos, § Centro Forge, § Servicio sin administrador, § Actualización, § Instalación en un comando).
**Corrige:**
- (16) Con `FORGE_URL`, el instalador configura `forge setup` contra otro servidor, pero el daemon envía al de producción, y le manda el token de otro (`server/install/`, `cli/internal/cli/daemon.go`).
- (30) En Windows, reinstalar con `FORGE_VERSION` apunta esa versión en «Aplicaciones instaladas» aunque se instale la última (`server/install/install.ps1`).

**Entregables:**
- `forge login` y `forge setup` escriben `server_url` en `config.toml` cuando el servidor llega por `FORGE_SERVER_URL`, sin tocar el resto del fichero.
- Si `forge login` o `forge setup` cambian el servidor, reinician el daemon con la señal de `08-cli.md` § Actualización: el que está en marcha lee el servidor solo al arrancar.
- `install.ps1` pasa `FORGE_SERVER_URL` a `forge update` y la quita después. A `forge setup` solo le llega si la persona dio `FORGE_URL`: si no, reinstalar devolvería el equipo al servidor de producción.
- `forge status` enseña el servidor si no es el de por defecto. `forge setup` pide login si el servidor del dispositivo no es el configurado.
- El instalador de Windows apunta la versión que dice el binario instalado. Se corrige el comentario de `install.sh` que da por hecho que el daemon hereda la variable.

**Aceptación:** `config.toml` con comentarios y tablas conserva todo tras escribir `server_url`; sin `FORGE_SERVER_URL` no se escribe nada; con el daemon en marcha, cambiar de servidor hace que envíe al nuevo sin reiniciar el equipo; reinstalar sin `FORGE_URL` conserva el servidor elegido, también en Windows; a mano, instalar con `FORGE_URL`, reiniciar el equipo y ver que el daemon envía a ese servidor; en Windows, reinstalar con `FORGE_VERSION` anterior deja la versión real en «Aplicaciones instaladas».
**Fuera de alcance:** dos servidores a la vez en un mismo `~/forge`.

## Bloque 3 · Redmine y GitHub

### P5.3a · Redmine no borra lo que otra clave ve

**Objetivo:** que una tarea o unas horas solo se den por borradas cuando se sabe (D52, D119).
**Lee:** `AGENTS.md`, `04-acl.md` (§ ACL de Redmine), `docs/research/redmine-probes.md`.
**Corrige:**
- (19) Una tarea que la primera clave no puede ver se marca borrada aunque otra la vea, y sus usos sin confirmar quedan «Sin tarea» (`resolveMissing` en `catalog/application/sync-tracker.ts`). Lo mismo si todas las claves dan 401.
- Las horas que faltan en una lectura se marcan borradas aunque la clave no sea de un miembro y pueda no verlas todas (`syncTimeEntries` en `postgres-catalog-repository.ts`).

**Entregables:**
- Una sola función que pregunta a todas las claves, compartida con la consulta del campo «Redmine» (`TrackerReaders` en `catalog/application/tracker-readers.ts`): un 404 basta para borrar; un 403 pasa a la siguiente; si ninguna la ve y alguna no pudo contestar, no se toca nada. Con el campo «Redmine» recién puesto, sin respuesta no se guarda el valor, y la siguiente pasada vuelve a preguntar (D153).
- Las horas de un proyecto solo se borran si las leyó la clave de un miembro.
- Reparación: cada pasada vuelve a preguntar por las tareas marcadas borradas en los últimos 60 días y recupera las que existan. Se recalculan sus usos.
- `tools/redmine-probe/probe.py` con una comprobación opcional: qué horas devuelve la clave de quien no es miembro. El resultado va a `docs/research/redmine-probes.md`.

**Aceptación:** dos claves, la primera sin permiso: la tarea sigue; todas dicen que no la ven: borrada; todas con 401: nada cambia; con Redmine caído, una issue con el campo recién puesto no queda como «no existe» y se enlaza en la siguiente pasada; una tarea borrada por error vuelve en la siguiente pasada y sus usos, a su tarea; con clave de no miembro, las horas nuevas entran, las cambiadas se corrigen y las que faltan siguen. Tests en `catalog.test.ts`, con `support/fake-redmine.ts` capaz de ocultar por clave.
**Fuera de alcance:** elegir la clave a mano.

### P5.3b · GitHub se corrige sin webhooks ni reinicios

**Objetivo:** que la sincronización de cada 15 minutos arregle sola lo que un webhook perdido o una reinstalación deja mal (D118, D121, D151).
**Lee:** `AGENTS.md`, `04-acl.md` (§ ACL de GitHub), `deploy/README.md`.
**Corrige:**
- (17) Una issue borrada o transferida cuyo webhook se pierde queda en curso para siempre: la sincronización no compara con las abiertas guardadas (`refreshOpenIssues` en `catalog/application/sync-code-host.ts`).
- (18) Si se reinstala la GitHub App, la sincronización falla hasta reiniciar `forge-worker`, y las PRs que ya seguía no se actualizan más (`installation` en `integrations/github/client.ts`; `applyChangeRequest` en `sync-code-host.ts`).
- (24) Leer una PR con issues de cierre borra la rama por defecto del repo hasta la siguiente pasada (`upsertRepository` en `postgres-code-repository.ts`).

**Entregables:**
- Cada pasada pide una a una las issues abiertas guardadas que no han venido en la lista, y les aplica lo mismo que al aviso de esa issue. El puerto distingue «repo sin issues abiertas» de «repo que la App no ve»: en el segundo no se toca nada. Antes de escribir el caso de la transferida, se comprueba con la API real qué devuelve GitHub y se anota en el test.
- Un 401 de GitHub, o un 404 al pedir el token, olvida la instalación guardada y repite una vez.
- Una PR ya guardada se actualiza siempre. El corte por fecha de instalación solo vale para las que Forge no conoce (D75).
- La rama por defecto solo se escribe si viene en la respuesta.
- En `deploy/README.md` se borra la petición de reiniciar `forge-worker` tras reinstalar la App.

**Aceptación:** issue borrada, issue transferida y repo sin permiso, sin webhook: las dos primeras se corrigen en una pasada y el tercero no cambia nada; con la App reinstalada, la siguiente pasada funciona sin reiniciar y una PR anterior sigue su curso hasta el merge; tras leer una PR, la rama por defecto es la que era. Tests en `github.test.ts`, `github-acl.test.ts` y `change-requests.test.ts`.
**Fuera de alcance:** los repos que salen de la instalación, y las issues ya cerradas que se borran sin aviso.

### P5.3c · Una pasada cortada recalcula lo que ya guardó

**Objetivo:** que un fallo a mitad de una pasada no deje usos en una tarea o una issue que ya cambió (D119, D151).
**Lee:** `AGENTS.md`, `05-attribution.md` (§ Recálculo).
**Corrige:**
- Las dos sincronizaciones guardan los cambios según leen y piden el recálculo al final. Si una lectura falla antes, lo guardado no se recalcula, y la siguiente pasada no lo ve como un cambio (`run` en `catalog/application/sync-tracker.ts`; `runSync` y `handleCodeHostSignal` en `sync-code-host.ts`). Los usos sin tarea los recoge el barrido de imputación, pero los de una tarea recién borrada o movida, o de una issue que cambió de tarea, siguen donde estaban. Visto en P5.3a.

**Entregables:**
- Al cortarse, la pasada y el aviso de un webhook piden el recálculo de lo que ya guardaron, con lo mismo que al terminar bien (ramas de integración y comentario de las PRs mergeadas incluidos), y después devuelven el fallo: la pasada sigue contando como fallida y pg-boss la repite.

**Aceptación:** una tarea borrada en un proyecto y, en el siguiente, un listado que falla: la pasada falla y los usos de esa tarea quedan «Sin tarea»; una issue que cambia de tarea en un repo y un fallo al leer el siguiente: sus usos van a la tarea nueva; sin cambios guardados, una pasada cortada no recalcula nada. Tests en `catalog.test.ts` y `github.test.ts`.
**Fuera de alcance:** que `forge-worker` se pare a mitad de una pasada.

## Bloque 4 · Pantallas

### P5.4a · Lo que ya se ve se conserva

**Objetivo:** que un fallo pasajero no quite la pantalla ni lo que se está escribiendo (D220).
**Lee:** `AGENTS.md`, `DESIGN.md` (§ Components), `docs/design/visual-direction.md` (§ Estados vacíos y avisos).
**Corrige:** (27) Un fallo pasajero de `/v1/me` quita la pantalla entera y se pierde lo que se esté escribiendo (`web/src/layout/app-shell.tsx` mira el error antes que los datos). Otras once pantallas hacen lo mismo con sus lecturas.

**Entregables:**
- Una función pura para el marco de la aplicación, con cuatro estados: cargando, fallo, sin acceso y listo. «Fallo» solo si no hay datos; «sin acceso» (403), siempre.
- El mismo orden, datos antes que error, en `timesheet.tsx`, `home.tsx`, `issues.tsx`, `projects.tsx`, `project.tsx`, `team.tsx`, `work-item.tsx`, `report.tsx`, `settings.tsx`, `catalog.tsx` y sus pestañas, y `period-close.tsx`. Un 403 o un 404 sí sustituyen lo que hubiera. `health.tsx` ya lo hace bien: es el modelo.
- Con la pantalla cargada no se avisa del fallo: lo dice la acción que falle.

**Aceptación:** e2e: con Horas abierta y unas horas a medio escribir, `/v1/me` y la lectura del día fallan y todo sigue en su sitio; sin datos, «Reintentar»; con 403 al recargar, la pantalla de sin acceso.
**Fuera de alcance:** guardar lo escrito entre recargas.

### P5.4b · «No se pudo leer» no es «no hay»

**Objetivo:** que ninguna pantalla afirme algo que no ha podido leer (D220).
**Lee:** `AGENTS.md`, `DESIGN.md` (§ Components), `docs/design/visual-direction.md` (§ Estados vacíos y avisos), `11-insights.md` (§ 12).
**Corrige:** (29) Si falla la carga de un proyecto, el titular dice que no tiene uso de IA (`web/src/screens/project.tsx`). Lo mismo pasa en otros sitios:

| Pantalla | Qué afirma sin saberlo |
|---|---|
| Catálogo | Que no hay nada por decidir, si falla una de sus listas; en los diálogos que piden cliente, que ninguno tiene ese nombre |
| Ajustes | «Redmine recibe tus horas», si falla la lectura de la clave |
| Cierre de mes | Que ningún cliente tuvo uso, si fallan los informes del mes |
| Horas | Nada: se queda en blanco si falla la lectura de los días |
| «Buscar» | Que no hay resultados, si falla una de sus búsquedas |

**Entregables:** cada hoja dice qué no se pudo leer y ofrece «Reintentar»; el titular se queda con el nombre de la pantalla («Proyecto» en la ficha de un proyecto); los contadores que dependen de esa lectura no salen. En Ajustes, sin la lectura de la clave, la entradilla no habla de Redmine.
**Aceptación:** un test por fila, y por el proyecto, con la petición a 500: ninguna pantalla enseña un vacío ni un «no hay», y «Reintentar» la recupera.
**Fuera de alcance:** cambiar los vacíos de verdad.

### P5.4c · Horas y clave de Redmine

**Objetivo:** que Horas distinga lo que Redmine rechaza de lo que Forge va a repetir, y que quitar la clave avise de lo que pasa.
**Lee:** `AGENTS.md`, `DESIGN.md` (§ Components), `05-attribution.md` (§ Envío a Redmine), `09-api-spa.md` (§ API REST), `11-insights.md` (§ 12), `docs/design/visual-direction.md` (§ Ajustes).
**Corrige:**
- (12) Con Redmine caído, el día dice «Redmine no aceptó parte de las horas» aunque Forge lo vaya a repetir solo (D160; `dayStatus` en `web/src/screens/timesheet-model.ts`).
- (3) Quitar la clave de Redmine se confirma en la propia hoja, no en un diálogo (`web/src/screens/settings.tsx`).

**Entregables:**
- `export` del día admite `retrying`, en el contrato y en `timesheets/application/timesheets.ts`: `failed` queda solo para lo rechazado. `make gen`.
- Los textos de `11-insights.md` § 12 en el día, en el mes y en la línea. Solo lo rechazado va en rojo.
- Un diálogo para quitar la clave, como el de quitar un dispositivo.
- Un día con el envío en repetición en `make demo`.

**Aceptación:** un día con una línea transitoria y otra rechazada es `failed`; con solo transitorias, `retrying`, sin rojo en el día ni en el mes, y sin sumar al contador de Horas; cancelar el diálogo no quita la clave; `make audit` revisado.
**Fuera de alcance:** cuándo se repite el envío.

### P5.4d · Issues recientes y personas

**Objetivo:** que «Más recientes» lo sea, y que un manager llegue a la semana de cualquiera que use IA (D92, D191).
**Lee:** `AGENTS.md`, `DESIGN.md`, `docs/design/visual-direction.md` (§ Navegación, § Tu trabajo, § Issues, § Equipo), `11-insights.md` (§ 5), `09-api-spa.md`.
**Corrige:**
- (11) «Más recientes» en Issues, el orden por defecto, enseña el orden de la API, que es por coste (`sorted` en `web/src/screens/issues-model.ts`).
- (21) Un manager no tiene enlace al Tu trabajo de quien no ha entregado ninguna issue en el periodo (`teamFacets` en `reporting/domain/team.ts`, `web/src/layout/command-palette.tsx`).

**Entregables:**
- La lista de Issues lleva la fecha del último uso de cada una (en «Mías», el de quien mira) y la SPA ordena por ella las que están en curso; las entregadas, por su fecha de entrega.
- Equipo devuelve, solo a managers, a todas las personas con uso en el periodo y con los filtros puestos, también con 0 entregadas. «Buscar» y «Feature por persona» usan esa lista.

**Aceptación:** una issue barata usada hoy sale antes que una cara de hace dos semanas; en «Mías» no cuenta el uso de otra persona; quien solo tiene issues en curso sale en «Buscar» y en Equipo con «0 de 10»; sin ninguna entregada, la hoja sigue ahí; sin rol de manager, la API no devuelve nombres.
**Fuera de alcance:** otras formas de ordenar.

### P5.4e · Gestión y Ajustes dicen lo que es

**Objetivo:** que Cierre de mes, el Informe, Catálogo, Salud y Ajustes no digan nada falso.
**Lee:** `AGENTS.md`, `DESIGN.md` (§ Components), `11-insights.md` (§ 7, § 12), `docs/design/visual-direction.md` (§ Cierre de mes, § Informe de cliente, § Catálogo, § Salud, § Ajustes).
**Corrige:**
- (10) Un cliente archivado no sale en «Informes de {mes}» ni en el selector del Informe, tampoco en meses cerrados en los que tuvo uso (D86; `web/src/screens/period-close.tsx`, `web/src/screens/report.tsx`).
- (20) Un dispositivo que nunca se ha conectado cuenta como problema en el menú y en Salud, pero Ajustes dice «Todo al día» (D172; `deviceState` en `web/src/screens/settings-model.ts`).
- (25) Catálogo dice «Impiden cerrar» con el mes en curso aunque el bloqueado sea el anterior (`web/src/screens/catalog.tsx`).
- (26) Al elegir «Sin precio», Catálogo dice «Sus usos quedan sin coste.», y no es así si la herramienta lo reporta (D103; `web/src/screens/catalog-decide.tsx`).
- (28) Salud pinta como correcto «Webhooks de GitHub · Ninguno recibido» (`web/src/screens/health-model.ts`).

**Entregables:** solo SPA. Los clientes archivados con uso o ajustes en el mes, al final y con «(archivado)»; `deviceState` mira primero lo que dice el servidor (`connection`) y, sin heartbeat, cuenta desde el alta; el mes que bloquean los modelos es el que `GET /v1/periods` da como bloqueado (`closeBlockedBy`), si su checklist trae modelos sin decidir; los textos de `11-insights.md` § 7 y § 12; en Salud, cada fila del servidor declara su tono, y «Ninguno recibido» y «Aún no ha terminado bien» van en hueco mientras no haya retraso.
**Aceptación:** un test por fallo en el modelo de su pantalla (el de Ajustes no tiene fichero de tests: se crea); con un dispositivo sin conectar desde hace tres días laborables, el menú, Salud y Ajustes dicen lo mismo; `make audit` revisado en claro, oscuro y móvil.
**Fuera de alcance:** las pantallas de telemetría (P4.4b).

## Bloque 5 · Control

### P5.5a · Auditoría y claves de cifrado

**Objetivo:** que la auditoría diga qué cambió, y que rotar la clave de cifrado termine (D124, D219).
**Lee:** `AGENTS.md`, `10-cross-cutting.md` (§ Seguridad), `07-data-model.md` (§ shared, § identity), `05-attribution.md` (§ Envío a Redmine), `deploy/README.md`.
**Corrige:** (4) `audit_log` no recoge, al confirmar o reabrir un día, las entradas de Redmine corregidas o borradas, y al reasignar solo guarda cuántos usos son (`attribution/application/commands.ts`). Además, las claves guardadas con una versión antigua del anillo no se vuelven a cifrar.

**Entregables:**
- Asignar, reasignar y deshacer guardan los ids de los usos y su destino anterior.
- El envío de horas registra cada entrada de Redmine que corrige o borra, con su id y sus horas; crear y no hacer nada, no. El módulo `timesheets` recibe el puerto `audit` en la API y en el worker.
- `forge-worker`, al arrancar, vuelve a cifrar con la versión activa las credenciales que usan otra. Escribe solo si la fila sigue igual que al leerla. El log dice cuántas quedan con cada versión.
- `deploy/README.md`: la rotación paso a paso (primero se reinicia `forge-api` y después `forge-worker`) y cuándo se retira la versión antigua.

**Aceptación:** reasignar dos veces deja las dos en `audit_log`, cada una con su destino anterior; confirmar de nuevo con otras horas deja la corrección; con dos versiones en el anillo, tras arrancar ninguna fila usa la antigua y el envío a Redmine funciona sin ella; una fila que no se puede leer no impide arrancar; ni la clave ni su cifrado salen en logs ni en `audit_log`.
**Fuera de alcance:** una pantalla de auditoría, y registrar quién consulta qué.

### P5.5b · Usos rechazados en Salud

**Objetivo:** que un manager vea qué usos rechaza el servidor y por qué (D218).
**Lee:** `AGENTS.md`, `DESIGN.md`, `docs/design/visual-direction.md` (§ Salud), `11-insights.md` (§ 5, § 7), `09-api-spa.md`, `07-data-model.md` (§ identity), `08-cli.md` (§ Daemon).
**Corrige:** (5) Los usos rechazados no se ven en Salud: el heartbeat lleva un aviso sin número ni motivo, y Salud solo enseña los fallos (`cli/internal/doctor/doctor.go`; `identity/application/team-health.ts`).

**Entregables:**
- `rejected` en el heartbeat: herramienta, motivo y número de los últimos 30 días. Opcional en el contrato (un CLI anterior no lo manda), con su columna en `device_status`.
- La fila «Usos rechazados» de `11-insights.md` § 7 entre los dispositivos con problemas, sin sumar al contador del menú.

**Aceptación:** un lote con dos usos de más de una hora en el futuro sale en Salud como «2 usos rechazados», con su herramienta y su motivo, y si no hay nada más urgente es el titular; pasados 30 días, no sale; un heartbeat sin el campo se acepta; ningún id de uso ni texto viaja en él.
**Fuera de alcance:** volver a enviar desde Salud lo rechazado.

## Bloque 6 · Cifras

### P5.6a · Sesión raíz por toda la cadena

**Objetivo:** que un subagente de un subagente sume en la sesión de la que cuelga todo (D109).
**Lee:** `AGENTS.md`, `07-data-model.md` (§ Vistas de lectura), `11-insights.md` (§ 1).
**Corrige:** (1) Las estadísticas por sesión suben un solo nivel (`server/drizzle/0014_work_units.sql` y `postgres-reporting-repository.ts`): una cadena de tres sale como dos sesiones.

**Entregables:** la vista `v_session_roots`, recursiva y con corte de ciclos; una migración que rehace `mv_call_stats`, `mv_session_stats` y `mv_work_units` sobre ella, con las mismas columnas e índices; el repositorio usa la misma vista.
**Aceptación:** tres niveles son una sesión con todo su coste; el orden de llegada no importa; si falta el padre, la sesión es su propia raíz; un ciclo no cuelga el refresco; el refresco con los datos de `make demo` no tarda más del doble.
**Fuera de alcance:** enseñar el árbol de subagentes.

### P5.6b · Tarifa API al decidir y ajustes a cero

**Objetivo:** que un modelo decidido a mano tenga la misma tarifa API que uno reconocido solo, y que cambiar un proyecto de cliente se entienda (D139, D194).
**Lee:** `AGENTS.md`, `DESIGN.md` (§ Components), `06-valuation.md`, `11-insights.md` (§ 12), `docs/design/visual-direction.md` (§ Cierre de mes, § Catálogo).
**Corrige:**
- (9) Si el modelo lo crea un manager al decidir un alias, su tarifa API no mira el proveedor de respaldo del canal: un modelo de pesos abiertos de LiteLLM no se queda con la de TensorX (`decide` en `pricing/application/models.ts`).
- Un proyecto que cambia de cliente deja en Cierre de mes ajustes que suman 0 € (`adjustmentTotals` en `valuation/application/period-close.ts`), y el diálogo no avisa de que habrá ajuste.

**Entregables:**
- `decide` toma el proveedor de respaldo de la suscripción que más usa ese modelo, por un puerto que implementa `valuation`.
- Una migración que lo pone en los modelos ya decididos sin él. Va antes del corte de F4: después no quedan usos de los que deducirlo.
- El aviso de `visual-direction.md` en el diálogo «Cambiar de cliente», si `GET /v1/periods` trae algún mes cerrado.
- Cierre de mes no enseña un ajuste que suma 0 €. El informe de cada cliente enseña el suyo.

**Aceptación:** decidir un modelo de LiteLLM a mano da la tarifa de TensorX, la misma que si se reconoce solo; el coste no cambia, salvo en los usos que se valoran con esa tarifa porque la herramienta no reporta el suyo; tras cambiar de cliente un proyecto y cerrar el mes, el cliente anterior tiene un ajuste negativo, el nuevo el mismo en positivo y Cierre de mes no enseña ninguno; con un ajuste de verdad en la misma suscripción, sale solo ese.
**Fuera de alcance:** elegir el proveedor de respaldo en pantalla.

## Bloque 7 · Código (después de P4.4a)

### P5.7a · Dominio sin nombres de herramientas

**Objetivo:** que `domain/` y `application/` no nombren ninguna herramienta ni sistema externo, y que un test lo vigile.
**Lee:** `AGENTS.md`, `02-architecture.md`.
**Corrige:** (6) `identity/domain/onboarding.ts` y `reporting/domain/work-units.ts` nombran Redmine; en `application/`, al menos `reporting/application/work-units.ts`, `pricing/application/snapshot.ts` y `timesheets/application/export.ts` nombran herramientas o sistemas.

**Entregables:** esos nombres pasan a los del dominio (el gestor de tareas, las horas registradas); la API no cambia: los adaptadores traducen. El test de reglas de dependencia (`dependency-rules.test.ts`) busca los nombres en `domain/` y `application/`, sin mirar los comentarios ni los nombres de job ya guardados en la cola.
**Aceptación:** el test falla si se añade «redmine» a un fichero de `domain/`; `make gen` no cambia nada; tests en verde sin tocar los de la API.
**Fuera de alcance:** `main/`, la configuración y los adaptadores, que sí pueden nombrarlos.

### P5.7b · Tests de las métricas de negocio

**Objetivo:** que cada métrica `forge.*` tenga un test que diga qué cuenta (D130).
**Lee:** `AGENTS.md`, `10-cross-cutting.md` (§ Observabilidad propia, § Testing).
**Corrige:** (8) Ningún test mira las métricas de negocio del servidor.

**Entregables:** un proveedor de métricas en memoria para los tests, registrado antes de cargar los módulos; un test por métrica de los módulos, los jobs, `integrations/` y `shared/`; otro que recorre el código y falla si una métrica `forge.*` no tiene test o lleva un atributo de persona, de uso o un email.
**Aceptación:** quitar una suma de una métrica rompe un test; añadir una métrica sin test, también.
**Fuera de alcance:** métricas nuevas, paneles y alertas.
