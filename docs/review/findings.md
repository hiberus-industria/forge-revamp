# Auditoría de la documentación · 2026-12-09

Método: `docs/review/audit-method.md`. Fase 1 con `tools/doc-audit/extract.py` (54 ficheros), pasadas P1–P7 con un agente cada una y verificación adversaria en tres lotes. Informe generado con `tools/doc-audit/report.py`.

- **196 hallazgos brutos → 161 confirmados**, 24 duplicados y 11 refutados (ya resueltos en otro documento o ya en *Dudas abiertas*).
- Por severidad (coste de arreglar tras implementar): **S1 contrato 6 · S2 esquema 19 · S3 API 33 · S4 dominio 69 · S5 UI 12 · S6 redacción/plan 22**.
- Por resolución: **84 piden una decisión**, 73 son correcciones de documento con la respuesta ya decidida y 4 son riesgos que se pueden aceptar.
- Detalle de cada hallazgo (evidencia, impacto, propuesta y nota del verificador): `findings-detail.md`. Cobertura fichero × pasada: `coverage.md`. Matrices de cada pasada: `out/P1-crud.md` … `out/P7-nfr.md`.

**Límites de cobertura.** La verificación se hizo por lotes ordenados por fichero, así que entre lotes pueden quedar duplicados; abajo se agrupan por tema. En la pasada P3 no se consultaron las pantallas del prototipo Issues, ficha de la issue, Equipo, informe ni Primeros pasos (sí `visual-direction.md`, que las describe). La fase 1 añade dos defectos mecánicos: `sweep_runs` está definida en dos esquemas (`07-data-model.md:113` y `:134`) y 15 referencias `§ …` de los paquetes no corresponden a ningún encabezado (`out/mechanical.md`).

## Lo que hay que cerrar antes de P1.1

Estos temas cambian el contrato, el esquema o las fronteras entre módulos, que son lo más caro de cambiar cuando haya datos en los equipos.

### A · Contrato `UsageEvent v1` (S1)

| Id | Problema | Propuesta |
|---|---|---|
| ✅ F020, F126 (D109) | «Los subagentes cuentan en la sesión padre» (11 § 1), pero el contrato no lleva la sesión padre; en opencode cada subagente es una sesión propia (`parent_id`) | Añadir `session.parentExternalId` (opcional) al contrato |
| ✅ F007 (D110) | No está definida la serialización del hash de `eventId` (separador, codificación, orden) | Fijarla en el schema y en un test compartido Go/TS |
| ✅ F009 (D111) | `input` excluye la caché, pero no se dice si `output` incluye `reasoning`; opencode lo da aparte y otros no | Definir `output` sin `reasoning` y traducir en cada ACL |
| ✅ F002 (D112) | El contrato solo admite cambios aditivos, pero la validación Zod estricta rechazaría los campos nuevos: un CLI nuevo contra un servidor antiguo pierde eventos | Servidor: `passthrough`/ignorar campos desconocidos en v1 |
| ✅ F132 (D113) | 11 § 2 da por fiables los turnos de Copilot CLI y opencode; la investigación los marca aproximados | Alinear 11 § 2 con `telemetry-feasibility.md` |
| ✅ F157 | D4 habla de «hash opcional» de las rutas; el contrato envía la ruta en claro | Decidir: en claro (como ahora) y quitar la mención al hash |
| ✅ F005, F006, F016 (D114) | Un `parserRev` mayor no define qué medidas sustituye (¿`occurredAt`?), la colisión de `eventId` no se acota a la persona y no se valida `occurredAt` frente al reloj del servidor | Lista cerrada de medidas sustituibles; `eventId` único por persona o 409; rechazar fechas futuras > 1 día |

### B · Identidad de lo externo y claves de idempotencia (S2)

| Id | Problema |
|---|---|
| ✅ F015 (D118) | Repo renombrado o transferido, issue transferida o borrada y rama renombrada rompen la imputación (las claves son nombres) |
| ✅ F023, F060 (D119) | Tareas de Redmine borradas, movidas o cerradas después de enlazarlas, y miembros dados de baja, sin tratamiento |
| ✅ F022 (D120) | Se acepta la clave de otro usuario de Redmine, y cambiar de usuario deja huérfanas las entradas ya enviadas |
| ✅ F062, F065, F030 | Faltan claves únicas naturales para las sincronizaciones (`work_items`, `charge_codes`, checks sin la PR, snapshot diario de precios) |
| ✅ F063 (D121) | `reopened_count` se incrementa por webhook: no es idempotente ni reconstruible |
| ✅ F058, F040 (D122) | La rama por defecto del repo no tiene escritor, y la creación de una rama sin issue ni PR no tiene dónde guardarse (D75 la necesita) |
| ✅ F085 (D123) | Registrar un dispositivo no es idempotente (reinstalar crea otro) y su estado está en dos tablas |

### C · Fronteras entre módulos (S2/S4)

| Id | Problema |
|---|---|
| ✅ F003, F181, F067 (D115) | `attribution` y `usage` necesitan saber si un periodo está cerrado, pero el periodo es de `valuation`, que depende de ellos: ciclo. Nadie marca `late_for_closed_period` |
| ✅ F050, F179, F164 (D116) | Varias tablas las escribe un módulo que no es el dueño del esquema (`project_time_entries` desde `catalog.syncRedmine`, `audit_log` desde P1.3a…) |
| ✅ F066, F011 (D117) | El evento «inmutable» guarda campos derivados y corregibles (`subscription_id`, `model_id`, `period`); cambiar un canal no tiene disparador de revaloración |

Propuesta común: mover `periods` a un módulo base (o a `shared/kernel` como consulta) y una regla explícita «derivado ≠ evento».

## Lo que hay que cerrar antes del paquete que lo usa

### D · Cierre de mes y snapshot (S2/S4, P3.3)
✅ F075 (D195) (el snapshot no guarda horas, PR ni usos sin precio, y el informe de un mes cerrado los muestra) · ✅ F048 (D194) (la fórmula de ajustes recoge también cambios de catálogo y no fija su granularidad) · ✅ F049 (D192), ✅ F047 (D193) (guardas: orden de meses, mes en curso, cierre repetido, carreras con usos entrantes) · ✅ F074 (D192) (quién crea la fila del periodo) · ✅ F035 (D196) (día sin confirmar de un mes ya cerrado) · ✅ F051 (D142) (dónde se redondean los importes).

### E · «Horas» y envío a Redmine (S3/S4, P2.4a)
✅ F079 (D160) (transiciones del export `pending|sent|failed|deleted`) · ✅ F036 (D161), ✅ F034 (D154) (carreras export en vuelo / reabrir / editar / cerrar mes) · ✅ F037 (D155) (usos nuevos, asignar y editar en un día confirmado) · ✅ F078 (D159) (ciclo de vida de las líneas; la confirmación se guarda en tres sitios) · ✅ F072 (D158) (deshacer una asignación manual) · ✅ F095, F151, F033, F032 (D162) (clave Redmine inválida, revocada o quitada; disparador para enviar las horas pendientes) · ✅ F038 (D156) (ventanas que cruzan medianoche; mínimo de 0,25 h frente al tope del día) · ✅ F039 (D160, P2.4a2) («lo ya imputado» incluye las entradas de Forge del propio día).

### F · Robustez CLI ↔ API (S3, P1.3a–P1.7)
F088, F094 (qué hace el daemon con `duplicated`, `superseded`, 401, 403 de dispositivo revocado y 429) · F090 (rechazos a `dead_letter` sin reproceso: un error del servidor pierde usos) · F091 (de dónde salen `minCliVersion` y `latestCliVersion`) · F115, F116 (límite de ingesta sin cifras ni paquete, en conflicto con el backfill) · F111, F113 (caducidad de la sesión offline de Keycloak; revocar un dispositivo no revoca su token) · F165 (cómo conoce el CLI la URL del servidor, el issuer y el client id) · F086 (nadie envía los fallos de `doctor` ni implementa `doctor --fix`) · ✅ F017 (fichero que encoge o se sustituye con el cursor por offset) · ✅ F021 (`doctor` lee la config global de opencode, que puede tener claves de API).

### G · Pantallas sin endpoint o sin paquete (S3)
F098, F180 (alta, edición, archivo y asignación de cliente de proyectos) · F107, F146 (proyectos de Redmine sin cliente: sin tabla, pero se cuentan y llevan importe) · F147, F012 («Sincronizar» y la hora de la última sincronización) · F150 (Ajustes: quitar la clave, usuario de Redmine, estado por herramienta) · F152 (calendario laboral en Ajustes y Cierre) · ✅ F104, F153 (D168, D169), F172 (estado de Primeros pasos y fin del backfill; resumen «N imputados solos» de `forge setup`) · F158 (cuenta atrás de cierre en Tu trabajo) · ✅ F102 (D176) (coste de PR «para todos», pero su consumidor es la Action del plan B, sin JWT) · F106 (Proyectos enlaza al informe, que es solo de manager) · F110, F101 (qué meses incluyen los filtros y el formato de semana) · F099, ✅ F185 (D165) (endpoints sin paquete; datos que la SPA de P2.4b necesita y nadie construye) · F119 (Salud no muestra el estado de GitHub, Redmine, models.dev ni BCE).

### H · Definiciones de métricas y reglas (S4, P3.x)
✅ F105 (D180) (qué issues son «mías») · F109 (cómo se asigna una issue a una herramienta) · ✅ F130 (D185), F135 (sesión repartida entre varias issues o semanas) · ✅ F133 (D182) («días» de issue, sesión y mediana) · ✅ F134, F082 (D181) (horas por issue cuando Redmine solo las tiene por tarea) · F136 (cuándo un turno es de esfuerzo alto) · F137 («la media» del área) · F127 (> 70 % en las reglas frente a ≥ 70 % en la statusline) · F129 (medianas, horas y periodo anterior a 0) · ✅ F083 (D179) (fecha de despliegue de Forge sin configurar, y la necesita «issue entregada») · F044 (qué tokens cuentan para el tramo > 200k) · ✅ F045 (D141) (FX del día antes de que publique el BCE) · ✅ F081 (D184) (el «último `contextLimit` visto» cambia el % de llamadas pasadas) · ✅ F140 (D144) (motivos de «sin valorar») · F141 (fórmula de la previsión lineal) · F142 (umbral de R2 aplicado a H4) · ✅ F159 (D164) (cuenta atrás en días naturales o laborables) · F138 (48 h sin heartbeat salta cada fin de semana) · F041 (dos PRs con la misma rama head; PR reabierta).

### I · Operación, seguridad y privacidad (S4, P1.2 y P2.x)
✅ F125 (D127) (copias y restauración sin RPO/RTO) · ✅ F124 (D125) (migraciones al arrancar sin marcha atrás) · F123 (zona horaria del contenedor y de la sesión Postgres) · ✅ F121 (D152, D163, D178) (sin preproducción para la GitHub App ni Redmine) · F114 (una sola `ENCRYPTION_KEY`, sin copia) · ✅ F117 (D131) (el SHA-256 lo sirve el mismo origen que el binario) · ✅ F118 (D124) (la auditoría no cubre asignaciones, reaperturas de día, claves ni accesos de managers al detalle ajeno) · F103 (token de la SPA y cabeceras de seguridad) · F080 (refresco de vistas materializadas) · F092 (almacenamiento de los artefactos del CLI) · F161 (base jurídica, retención, supresión y acceso a datos de empleados) · ✅ F156 (D177) (comentario de coste en repos públicos o con externos) · ✅ F014 (D138), F026 (timeouts y reintentos; paginación de Redmine que provoca borrados falsos) · F027 (cómo se descubre a tiempo el vínculo rama → issue: el webhook `create` no lo trae) · F055 (las relecturas no caducan ni se cancelan) · ✅ F029 (D137) (`valid_from` de un precio detectado tarde; modelos que desaparecen de models.dev).

### J · Plan de paquetes (S6)
- **«Lee» incompleto**: F162, F166, F171, F173, F177, F188, F190.
- **No caben en una sesión**: P1.4 (F167), P2.1 (F175), P2.4a (F184), P3.4 (F195).
- **Dependencias mal ordenadas**: F169 (P1.6 depende de P1.7), F178 (P2.2 usa tablas de P2.3b), F084 (P3.2 lee snapshots de P3.3, en paralelo).
- **Duplicados o incoherentes**: F191 (recordatorios de cierre en P2.5 y P3.3), F196 (Remote-WSL en P1.5 o P1.6), F182 (sección inexistente).
- **Prerrequisitos externos no anotados**: F163.

### K · Correcciones menores (S5/S6)
✅ F008 (el ejemplo del contrato envía `costUsd` en Claude Code) · ✅ F013 (`syncRedmine` «por webhooks») · ✅ F043 (`tokens.speed` frente a `speed`) · F001 · F028 · F031 · F042 · F077 (`audit_log` sin lector) · F108 · F131 · F143 · F145 · F148 · F154 (respaldo de LiteLLM JSON sin arquitectura) · F160 (validación mensual de créditos sin pantalla).

## Siguiente paso propuesto

1. Decidir A y C (unas 10 decisiones) y aplicarlas como D109+ en `decisions.md` y en 03/07: es lo único que bloquea P1.1.
2. Aplicar en bloque las correcciones de documento (73) por tema, una sesión por tema.
3. Dejar D–I como decisiones del paquete que las usa, anotadas en su «Fuera de alcance» o en *Dudas abiertas*.
4. Repartir de nuevo P1.4, P2.1, P2.4a y P3.4, y rehacer los «Lee» (J).
5. Volver a ejecutar `extract.py` y las pasadas antes de empezar F2.

## Correcciones de documento aplicadas

Hallazgos `corregir-doc` resueltos sin decisión nueva (la elegida es la propuesta más simple). Los resueltos con decisión llevan su D en las tablas de arriba.

- **Contrato y ACL** (2026-12-09): F004 (`ActiveContext` en `attribution`; `POST/DELETE /me/active-context` en P2.5) · F008 (ejemplo del contrato y de Ajustes sin `costUsd` en Claude Code) · F013 (Redmine solo por cron) · F017 (cursor por fichero con tamaño e identidad: si encoge o cambia, se relee desde 0) · F019 (VS Code: `occurredAt` = `endTime`, `durationMs`, `tool.version` detectada; opencode y Copilot CLI ya en D113) · F021 (`doctor` lee la config de opencode con lista blanca) · F026 (paginación completa; sin lectura completa no se borra nada) · F043 (`speed` en la raíz).
- **Imputación y «Horas»** (2026-12-09): F028 (los grupos «Sin tarea» llevan `workItemId` y `chargeCodeError`) · F031 (procedencias: issue, contexto activo o a mano; se quita «revisión de PR» del prototipo) · F032 (las horas pendientes se envían al guardar la clave y con un cron horario) · F039 (fórmula de «Te faltan / Te pasas» sin contar dos veces las entradas `[Forge]`) · F041 (dos PRs con la misma head no comparten usos; PR reabierta) · F042 (una plantilla para la línea de referencia, la de 11 § 8; una línea Redmine por tarea).
- **Valoración y datos** (2026-12-09): F044 (qué es «el prompt» en el tramo > 200k y a qué se aplica) · F068 (un precio por crédito con la misma fecha sustituye si el mes está abierto; si no, 409) · F074 (mes sin fila = abierto; `markClosed` hace upsert) · F077 (el motivo de reapertura va en `periods`; `audit_log` es consulta técnica) · F080 (`REFRESH … CONCURRENTLY` solo si hubo cambios, medido en `sweep_runs`) · F084 (P3.3 antes de P3.2 en el grafo).
- **CLI ↔ API** (2026-12-09): F086 (el daemon pasa `doctor` cada hora y envía los fallos; `doctor --fix` en P1.7) · F088 (qué hace el daemon con `duplicated`/`superseded`, 401, 403 y 429) · F092 (volumen `/srv/forge/downloads` para los artefactos) · F116 (cifras de los límites de ingesta, compatibles con el backfill).
- **Seguridad y operación** (2026-12-09): F114 (anillo de claves `ENCRYPTION_KEYS_FILE` con recifrado y copia fuera del servidor) · F123 (todo en UTC; «día» y periodo con conversión explícita a Europe/Madrid) · F103 (tokens de la SPA en memoria, sin CORS, CSP y cabeceras).
- **Reglas de lectura** (2026-12-09): F127 (contexto alto con ≥ 70 %, como la statusline) · F129 (denominador 0: sin cifra ni color) · F131 (umbral sobre el valor exacto, cifra redondeada) · F135 (peso en el coste con las llamadas imputadas a la issue en la semana) · F136 (un turno no sale de su sesión; su esfuerzo es el de la llamada `user`) · F137 (media del área = cociente de totales) · F142 (H4 cuenta compactaciones en toda la issue).
- **API y pantallas** (2026-12-09): F098 (`POST/PATCH /projects` en P2.3a; archivar lo hace el manager) · F099 (se quitan `GET /charge-codes` y `GET /work-items?q`, sin consumidor; `forge use` usa `/me/assign-targets`) · F101 (`week` = lunes `YYYY-MM-DD`; qué mes muestra «Tu gasto») · F108 (Catálogo solo manager, también su contador) · F110 (periodos de los filtros en meses naturales, con el actual provisional) · F143 (en créditos, «sin precio» deja sin tarifa API, no a 0 €) · F145 (cerrar con días sin confirmar: vista previa, sin casilla).
- **API y pantallas, 2** (2026-12-09): F147 (`POST /catalog/redmine-sync` y hora de la última sincronización; `sweep_runs` pasa a `shared`, una fila por job, lo que quita además el defecto mecánico de la tabla definida dos veces) · F148 (estado «Envío a Redmine fallido» en 11 § 7) · F150 y F151 (`GET`/`DELETE /me/credentials/redmine`; un 401 marca la clave inválida; las horas pendientes se envían al guardar otra) · F152 (`GET /work-calendar?year`) · F158 (`daysToCloseTarget` en Tu trabajo) · F180 (resuelto con F098).
- **Plan de paquetes** (2026-12-09): F162, F166, F171, F173, F177, F188, F190 («Lee» completados) · F163 (accesos de despliegue en *Dudas abiertas*) · F169 (`forge update` de P1.6 contra un servidor falso) · F172 (`forge setup` resume usos enviados; el recuento de imputación, en P2.5) · F178 (`v_event_costs` nace solo con la valoración y P2.3b la amplía) · F182 (§ Recálculo) · F191 (P3.3 solo comprueba los recordatorios de P2.5) · F196 (Remote-WSL solo en P1.5). F167, F175, F184 y F195 (P1.4, P2.1, P2.4a y P3.4 repartidos en P1.4a–c, P2.1a–b, P2.4a1–a2 y P3.4a–b).
