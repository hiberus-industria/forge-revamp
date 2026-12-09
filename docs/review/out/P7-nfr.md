# P7 · Acciones de usuario, ciclo de vida y no funcionales

Pasada P7 del método (`docs/review/audit-method.md`). Solo matriz y hallazgos; ningún documento del repo se ha modificado.

## Cobertura

| Fichero | Leído | Uso en P7 |
|---|---|---|
| AGENTS.md | completo | reglas, zona horaria |
| DESIGN.md | grep (Deshacer, Quitar) | acciones y deshacer |
| docs/README.md | no necesario | — |
| 01-vision.md | completo | alcance, no objetivos |
| 02-architecture.md | completo | volumen, versionado, despliegue |
| 03-domain.md | completo | invariantes, contrato, jobs |
| 04-acl.md | §principios, §cambios de formato, §Redmine, §GitHub, §precios, §Keycloak | ciclo de vida externo, STRIDE |
| 05-attribution.md | completo | acciones de «Horas», contexto activo |
| 06-valuation.md | completo | cierre, reapertura |
| 07-data-model.md | completo | soporte de esquema para ciclo de vida, auditoría, retención |
| 08-cli.md | completo | comandos, daemon, actualización, instalador |
| 09-api-spa.md | completo | endpoints, permisos, pantallas |
| 10-cross-cutting.md | completo | seguridad, privacidad, observabilidad, despliegue |
| 11-insights.md | §7 y encabezados | estados de dispositivo |
| adr.md | completo | ADR-03, ADR-05 |
| design/visual-direction.md | §Ajustes, §Primeros pasos, §Estados vacíos (l. 240–300) | acciones, errores |
| design/tokens.md | no aplica a P7 | — |
| design/prototype/README.md | no aplica | — |
| prototype *.dc.html | grep: Deshacer, Quitar, Error/Reintentar, rechaz/revocad, Borrar/Eliminar | textos de acción y consecuencias |
| grilling/decisions.md | completo | D-decisiones |
| phases/phase-1/2/3.md | completos | aceptación de cada acción |
| progress.md | completo | dudas abiertas |
| research/telemetry-feasibility.md | grep (retención, reflog) | retención local |
| review/out/mechanical.md | índice | marcadores abiertos (backups, rate limit) |

Términos buscados sin resultado en todo el alcance (base de las omisiones): `RGPD|GDPR|LOPD|protección de datos|base legal|consentim`, `backup|copia de seguridad|restaur` (solo 10:63), `rollback|marcha atrás|downgrade`, `staging|preproducci|entornos`, `transfer`, `DST|cambio de hora`, `CORS|CSRF|CSP`, `X-GitHub-Delivery|replay`, `deshacer|undo|desasign` (solo DESIGN.md:182), `If-Match|ETag|concurren`, `deactivated` (solo 07:12), `caduc|expir|invalid_grant`, `hash opcional` (solo decisions:59).

## (a) Acciones de usuario

| Acción | Permiso | Concurrencia | Deshacer | Validación | Vacío / error | Auditoría |
|---|---|---|---|---|---|---|
| `forge login` / registro de dispositivo | ✓ persona | ? re-login en máquina ya registrada (F3) | logout (sin efecto en servidor) | — | ✓ | ✗ |
| `forge logout` | ✓ | — | login | — | — | ✗ (no revoca nada, F4) |
| Quitar dispositivo (SPA) | ✓ persona | ? daemon sigue enviando (F3) | ✗ | — | consecuencia en prototipo, no en docs (F3) | ✓ revocación |
| Guardar clave Redmine | ✓ | — | — | ✓ `/users/current` | ✓ | ✗ (F9) |
| Quitar clave Redmine | ✗ sin endpoint (F10) | — | — | — | — | ✗ |
| Asignar uso/grupo («Horas») | ✓ | ✗ dos pestañas (F15) | ✗ (F16) | parcial | ✓ | ✗ se sobrescribe (F9) |
| Editar minutos de línea | ✓ | ✗ (F15) | — | ✗ (F18) | — | ✗ |
| Confirmar día | ✓ | ✗ usos nuevos durante confirmar (F15) | reabrir ✓ | ✓ sin «Sin tarea» | ✓ | ✗ (F9) |
| Reabrir día | ✓ | — | reconfirmar | mes abierto ✓ | — | ✗ (F9) |
| Contexto activo (`forge use`) | ✓ | ✗ varios dispositivos (F17) | `--clear` ✓ | ✗ `until` (F17, F18) | — | ✗ |
| Clientes: alta/renombrar/archivar | ✓ manager | — | recuperar ✓ | ✓ 409 | ✓ | ✓ catálogo |
| Proyectos: alta/archivar | ✓ manager | — | ? | ✗ semántica de archivo (F14) | ✓ | ✓ |
| Alias de modelo | ✓ manager | — | ? | — | ✓ | ✗ (F9) |
| Precio por crédito | ✓ manager | — | — | ✗ `valid_from` (F18) | — | ✓ |
| Cerrar / reabrir mes | ✓ manager | ✗ dos managers (F15) | reabrir ✓ | ✓ motivo | ✓ | ✓ |
| Pedir relectura | ✓ manager | duplicados sin regla | ✗ sin cancelar | ✗ `since` vs retención (F18) | ✓ | en tabla |
| Ver Tu trabajo de otra persona | ✓ manager | — | — | — | — | ✗ acceso no registrado (F9) |
| `forge update` / auto-update | dispositivo | lock ✓ | ✗ sin vuelta atrás | SHA mismo origen (F6) | — | — |
| `forge uninstall [--purge]` | local | — | reinstalar | — | — | — |
| `forge resync` | servidor lo pide | — | — | — | — | — |

## (b) Ciclo de vida externo

| Evento | Cubierto | Hallazgo |
|---|---|---|
| Persona que se va | ✗ (`deactivated_at` sin flujo) | F7 |
| Cambio de rol | ✓ (roles del JWT) | — |
| Dispositivo perdido | ✗ token offline sigue vivo | F4 |
| Dispositivo reinstalado | ✗ deviceId y cola antigua | F3 |
| Clave Redmine revocada/caducada/quitada | ✗ | F10 |
| Usuario Redmine cambiado | ✗ | F11 |
| Tarea Redmine borrada/movida/cerrada | parcial (cerrada ✓) | F12 |
| Proyecto Redmine archivado | ✗ | F12 |
| Issue transferida o borrada | ✗ | F13 |
| Repo renombrado/transferido/borrado | ✗ | F13 |
| Rama renombrada o borrada | ✗ | F13 |
| Cliente/proyecto archivado | parcial (cliente ✓) | F14 |
| Token offline de Keycloak caducado | ✗ | F5 |
| Cambio de hora | ✓ (UTC + Madrid) | — |
| Cambio de año | ✓ (D108, D100) | — |
| Reloj del dispositivo desfasado | parcial (comprobación local) | F21 |
| Zona horaria del servidor | ambigua | F28 |

## (c) STRIDE por frontera

| Frontera | S | T | R | I | D | E | Hallazgos |
|---|---|---|---|---|---|---|---|
| CLI↔API (token, deviceId, ingesta) | deviceId ✓; token robado ✗ | supersede ajeno ✗ | ✗ | — | límites sin cifra ✗ | token CLI con rol manager ✗ | F4, F19, F20 |
| Webhooks GitHub | HMAC ✓ | relectura por GraphQL ✓ | — | — | — | — | — |
| SPA↔API | PKCE ✓ | — | ✗ | almacenamiento de token, CSP ✗ | — | ámbito en `application` ✓ | F31 |
| Credenciales cifradas y su clave | — | — | — | rotación inviable, clave en env ✗ | — | — | F22 |
| Instalador `curl\|bash` y auto-update | — | SHA mismo origen ✗ | — | — | — | RCE vía servidor comprometido | F6 |
| Endpoints públicos / comentario PR | — | — | — | repos no internos ✗ | — | — | F30 |
| Clave Redmine pegada | clave ajena aceptada ✗ | — | — | — | — | — | F11 |

## (d) Privacidad / RGPD

| Aspecto | Estado | Hallazgo |
|---|---|---|
| Base jurídica / información a la plantilla | «Sin trámite legal adicional» (D59) | F8 |
| Retención de datos personales | indefinida | F8 |
| Supresión de una persona | ✗ | F7, F8 |
| Acceso / exportación | ✗ | F8 |
| Qué se ve de otros | ✓ D10, D79, D92 | — |
| Rutas en claro | contradicción «hash opcional» | F32 |
| Registro de accesos de managers | ✗ | F9 |

## (e) Operación

| Aspecto | Estado | Hallazgo |
|---|---|---|
| Copias y restauración | «verificar que incluyen la BD» | F23 |
| Clave de cifrado en copias / rotación | inviable con una variable | F22 |
| Migraciones y marcha atrás | solo hacia delante, al arrancar | F24 |
| Contrato v1 → v2, CLI nuevo vs servidor viejo | «aditivo» sin regla de campos desconocidos | F1 |
| Rechazos en `dead_letter` | sin reproceso | F2 |
| `minCliVersion` | origen y aplicación sin definir | F25 |
| Volumen | ✓ 10k/día, 4M/año | — |
| Vistas materializadas | refresco sin estrategia | F26 |
| Observabilidad propia | sin aviso externo | F27 |
| Entornos dev/prod, secretos | sin preproducción | F29 |
| Zona horaria del servidor | ambigua | F28 |

## Hallazgos

| Id | Sev. | Cat. | fichero:línea | Título | Resolución |
|---|---|---|---|---|---|
| F1 | S1 | contradicción | 02-architecture.md:118 | Evolución aditiva del contrato frente a validación Zod estricta: un CLI nuevo contra un servidor viejo pierde eventos | decidir |
| F2 | S1 | omisión | 08-cli.md:32 | `dead_letter` sin reproceso: un rechazo por error del servidor pierde el uso | decidir |
| F3 | S1 | omisión | 09-api-spa.md:9 | Dispositivo revocado o reinstalado: qué hace el daemon con el 403 y con la cola del deviceId antiguo | decidir |
| F4 | S3 | omisión | 10-cross-cutting.md:9 | Revocar un dispositivo no revoca su sesión offline de Keycloak; portátil perdido = acceso completo | decidir |
| F5 | S3 | omisión | 10-cross-cutting.md:7 | Caducidad de la sesión offline y `invalid_grant` sin tratar | decidir |
| F6 | S3 | omisión | 10-cross-cutting.md:14 | Instalador y auto-update verifican un SHA-256 servido por el mismo origen | decidir |
| F7 | S2 | omisión | 07-data-model.md:12 | Persona que se va: `deactivated_at` sin flujo; su clave Redmine se sigue usando | decidir |
| F8 | S2 | omisión | decisions.md:158 | RGPD: sin base jurídica, retención, supresión ni acceso | decidir |
| F9 | S2 | omisión | 10-cross-cutting.md:15 | Auditoría no cubre asignaciones, reaperturas de día, claves, alias ni accesos de managers | decidir |
| F10 | S3 | omisión | visual-direction.md:255 | Clave Redmine revocada o quitada: sin endpoint, sin reintento de envíos fallidos | corregir-doc |
| F11 | S3 | omisión | 04-acl.md:335 | Clave de otro usuario Redmine aceptada; cambio de usuario rompe entradas previas | decidir |
| F12 | S2 | omisión | 07-data-model.md:38 | Tarea Redmine borrada o movida y proyecto archivado sin tratar | decidir |
| F13 | S2 | omisión | 04-acl.md:48 | Repo renombrado/transferido, issue transferida/borrada y rama renombrada rompen la imputación | decidir |
| F14 | S4 | omisión | 07-data-model.md:34 | Proyecto archivado: semántica y efecto en sus tareas sin definir | decidir |
| F15 | S3 | omisión | 05-attribution.md:78 | Concurrencia en confirmar día, editar minutos y cerrar mes | decidir |
| F16 | S3 | omisión | 09-api-spa.md:13 | Asignación manual sin deshacer | decidir |
| F17 | S4 | ambigüedad | 07-data-model.md:106 | Contexto activo por persona o por dispositivo y sin fin por defecto | decidir |
| F18 | S3 | omisión | 09-api-spa.md:13 | Validaciones de entrada de acciones sin especificar | corregir-doc |
| F19 | S3 | no verificable | 10-cross-cutting.md:13 | Límites de ingesta sin cifras y en conflicto con el backfill | corregir-doc |
| F20 | S2 | omisión | 03-domain.md:69 | Sustitución por `parserRev` y colisión de `eventId` sin acotar a la persona | corregir-doc |
| F21 | S4 | omisión | 04-acl.md:66 | Reloj desfasado: el servidor no valida `occurredAt` | decidir |
| F22 | S2 | inviable | 10-cross-cutting.md:10 | Rotación por `key_version` con una sola `ENCRYPTION_KEY` | corregir-doc |
| F23 | S2 | omisión | 10-cross-cutting.md:63 | Copias y restauración sin RPO/RTO ni procedimiento | decidir |
| F24 | S3 | omisión | 10-cross-cutting.md:61 | Migraciones al arrancar sin estrategia de marcha atrás | decidir |
| F25 | S3 | ambigüedad | 08-cli.md:102 | `minCliVersion`: origen, aplicación y ventana de compatibilidad | decidir |
| F26 | S4 | ambigüedad | 07-data-model.md:159 | Refresco de vistas materializadas cada 5 min sin estrategia | corregir-doc |
| F27 | S4 | omisión | 10-cross-cutting.md:47 | Nadie se entera de que el servidor está caído | aceptar-riesgo |
| F28 | S4 | ambigüedad | 10-cross-cutting.md:60 | `TZ=Europe/Madrid` en el contenedor y zona de la sesión Postgres sin fijar | corregir-doc |
| F29 | S4 | omisión | 10-cross-cutting.md:49 | Sin entorno de preproducción para GitHub App y Redmine | aceptar-riesgo |
| F30 | S4 | omisión | decisions.md:38 | Comentario de coste en repos públicos o con colaboradores externos | decidir |
| F31 | S4 | omisión | 09-api-spa.md:31 | SPA: almacenamiento del token y cabeceras de seguridad | corregir-doc |
| F32 | S1 | contradicción | decisions.md:59 | «hash opcional» de rutas frente a ruta en claro en el contrato | decidir |

El detalle (evidencia, impacto y propuesta) de cada hallazgo va en la salida estructurada de la pasada.
