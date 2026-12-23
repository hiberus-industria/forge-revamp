# Sondas de la instancia de Redmine

> Registro vivo, como `harness-probes.md` (D113) pero para Redmine. Forge lee de Redmine el catálogo, las tareas, los miembros y las horas (P2.3a), y P2.4a2 escribirá en él. Cada supuesto del adaptador `server/src/integrations/redmine` y de `04-acl.md` § Redmine tiene aquí una comprobación repetible. Si una comprobación falla, se corrige el documento o la decisión antes de seguir, no el dato.

## Cómo se usa

```
python3 tools/redmine-probe/probe.py                          # pide URL y clave (sin eco)
python3 tools/redmine-probe/probe.py --project mi-proyecto    # identificador de la URL o id numérico (repetible)
python3 tools/redmine-probe/probe.py --write 4521 --day 2026-12-14   # + ciclo de escritura en la tarea 4521
python3 tools/redmine-probe/probe.py --out /ruta/informe.md   # guarda la tabla
python3 tools/redmine-probe/probe.py --hierarchy              # jerarquía con nombres y campos personalizados
python3 tools/redmine-probe/probe.py --non-member mi-proyecto # horas que ve quien no es miembro
```

- La URL sale de `--url`, de `FORGE_REDMINE_URL` o se pregunta; la clave sale de `REDMINE_API_KEY` o se pregunta. Hay que ejecutarla en una terminal propia: pide la clave sin mostrarla.
- **Solo lectura por defecto** (solo `GET`). `--write` pide confirmación y crea **una** entrada de 0,25 h con el comentario `[Forge] sonda`, la cambia a 0,5 h y la borra. Si el borrado falla, la sonda imprime el id de la entrada para borrarla a mano.
- Usa la clave de una persona **sin privilegios de administrador** que sea miembro de los proyectos que se analizan: así se ve lo mismo que verá Forge con la clave de cualquier miembro (D52). Sin `--project`, se analizan a fondo hasta 3 proyectos en los que esa clave tiene horas en los últimos 60 días.
- Al final imprime la **forma de las respuestas** (claves y tipos, sin valores): sirve para rehacer las fixtures de `server/src/integrations/redmine/__fixtures__` con la forma real.
- `--hierarchy` es aparte: imprime **nombres** de proyectos y valores de sus campos personalizados, y dónde están sus tareas y horas, para decidir qué son los proyectos padre. Esa salida **no** se copia al repo.
- `--non-member` también es aparte: con la clave de un miembro del proyecto y la de otra persona que no lo sea (`REDMINE_NON_MEMBER_API_KEY` o se pregunta sin eco), compara cuántas horas del proyecto ve cada una. Solo lee, y su tabla sí se copia aquí.
- No imprime nombres, emails, asuntos ni comentarios (D4). La tabla final no lleva la URL ni ids de proyecto (repo público): se pega en *Resultados* tal cual.
- **Duda nueva sobre Redmine**: se añade una comprobación a `probe.py`, se ejecuta y se anota aquí.

## Supuestos que se comprueban

| Id | Supuesto | Si falla |
|---|---|---|
| R01 | La URL base responde sin redirecciones (el adaptador usa `redirect: error`) | Toda llamada falla: corregir `FORGE_REDMINE_URL` |
| R03 | `/users/current.json` trae `mail` (D120) | La clave no se puede guardar (422) |
| R05 | Paginación `offset`/`limit=100`/`total_count` completa y sin duplicados | Faltarían proyectos, tareas u horas |
| R06, R06b, Pn-J | No hay subproyectos (D80); forma de la jerarquía y lugar de cada proyecto analizado | Las tareas y horas de un hijo no se ven desde el padre: revisar D80 |
| Sn-T, Sn-H, Sn-H2 | En un proyecto con hijos: qué traen los filtros sueltos (lo de antes) y si `f[]=subproject_id op=!*` (lo de ahora) deja solo lo del propio proyecto | Tareas que saltan entre proyectos y horas contadas dos veces |
| R07 | Estado de los proyectos (Forge no lo lee) | Proyectos cerrados como candidatos y sin poder recibir horas |
| R08 | `/issue_statuses.json` trae `is_closed` booleano en todos los estados (D146) | El traductor rechaza la respuesta y la sincronización de tareas falla |
| R09, Pn-A | Una actividad predeterminada activa y habilitada en cada proyecto (D87) | El envío de horas sin `activity_id` falla (P2.4a2) |
| R10, R11, Pn-H4 | Solo la sintaxis `f[]`/`op[]`/`v[]` filtra por persona y fecha (D148) | Horas de otros o fuera de la ventana |
| Pn-M | Los miembros son usuarios, no grupos (D52) | Quien es miembro por grupo no cuenta como miembro del proyecto |
| Pn-T, Pn-T2 | `issues.json?project_id&subproject_id=!*&status_id=*` = tareas abiertas y cerradas del proyecto, comparado con la sintaxis `f[]` (D67, D80) | Tareas de más o de menos en el catálogo |
| Pn-T3 | `status.is_closed` coincide con los estados (Redmine ≥ 5.1) | Estado cerrado mal calculado |
| Pn-T4 | Las tareas se asignan a personas miembro | Un grupo asignado se guarda como si fuera una persona |
| Pn-H, Pn-H2 | La clave de un miembro ve las horas de todo el proyecto, filtradas por proyecto y ventana (D52, D146) | IA por hora y el informe cliente se quedan cortos |
| N1, N2 | Qué horas del proyecto devuelve la clave de quien no es miembro (D52). Forge da por hecho que pueden faltar: con ella añade y corrige, pero no borra | Nada que corregir: si las ve todas, la regla solo es prudente |
| R30 | Una tarea inexistente da 404 (D119) | Tareas borradas sin detectar |
| W1 | `POST /time_entries.json` sin `activity_id` crea la entrada con la actividad predeterminada (D87) | Hay que enviar actividad: revisar D87 |
| W1b | Sin enviar campos personalizados, la entrada creada tiene los mismos valores que las que la persona crea a mano | Horas de Forge con campos vacíos en los informes de Redmine |
| W2 | La reconciliación encuentra la entrada por persona, día y tarea, con el comentario `[Forge]` (D70) | Riesgo de duplicar horas al reintentar |
| W3 | `PUT` sin actividad cambia las horas y conserva la actividad | Se pisaría la actividad elegida en Redmine |
| W4 | `DELETE` borra la entrada | Reabrir un día dejaría horas huérfanas |

## Resultados

Pendiente de ejecutar en la instancia: N1 y N2 (`--non-member`), que necesitan las claves de dos personas.

(Pegar aquí la tabla de cada ejecución con la versión de Redmine si se conoce. Lo más reciente, arriba.)

### 2026-12-14 · jerarquía (`--hierarchy`; la salida con nombres no se versiona)

- Los 4 proyectos con hijos son **tipos de contratación**, no clientes: «Proyectos» (67 hijos, 18 activos), «Bolsa de horas» (21, 8 activos), «Mantenimientos» (11, 8 activos) y «Genérica» (5, internos: formación, offering, eventos, partnership, propuesta de valor). No tienen trabajo propio: ninguna hora en 60 días; todo está en los hijos.
- **Un mismo cliente aparece bajo varios padres** (proyecto, bolsa y mantenimiento del mismo cliente): el cliente solo está en el nombre del hijo. D86 (clientes de Forge, asignados por un manager) se mantiene.
- Las otras 9 raíces son proyectos sueltos (alguno de cliente, con trabajo propio) o de imputación interna (vacaciones, bajas y ausencias, no imputables, formación).
- Campo personalizado de proyecto `OT (solo para sincro con ADN)` relleno en 109 de 117 con 49 valores: varias hojas comparten OT (orden de trabajo). No se usa por ahora.
- Las horas tienen dos campos personalizados, «Rol de imputación» y «Tipo»; las tareas, «Área responsable». W1 creó la entrada sin enviarlos (no son obligatorios), pero no se ha visto con qué valor quedan (W1b). Decisión del usuario (2026-12-14): se ignoran de momento.

### 2026-12-14 · tercera pasada (con `--write`, 3 proyectos del catálogo y 2 padres)

- **Escritura (W1–W4) ✅**: `POST` sin `activity_id` crea la entrada con la actividad predeterminada (D87 confirmado; la instancia no expone las actividades por proyecto, así que esta es la única comprobación posible); la reconciliación encuentra la entrada por persona, día y tarea con `[Forge]` (D70); `PUT` sin actividad conserva la actividad; `DELETE` la borra (404 después). Aún sin comprobar: proyectos donde la actividad predeterminada esté deshabilitada.
- **Subproyectos**: S1-H2 y S2-H2 ✅: con `f[]=subproject_id op=!*` las horas de un padre son solo suyas. Los padres analizados apenas tienen nada propio (S1: 1 tarea de 142, 0 horas de 15; S2: 0 tareas de 899, 0 horas de 107): todo el trabajo está en las hojas.
- Los 3 proyectos del catálogo son hojas; sus filtros, miembros y horas, correctos.

### 2026-12-14 · segunda pasada (`--project` de un proyecto del catálogo, sin `--write`)

| Id | Hallazgo | Consecuencia |
|---|---|---|
| R06b | Jerarquía de dos niveles: 13 proyectos raíz y 104 hijos; solo 4 tienen hijos (uno, 21 visibles). El proyecto del catálogo analizado es una hoja | Pendiente: qué representan los 4 padres (*Dudas abiertas*) |
| R08 | `issue_statuses`: `is_closed: true` en 5 estados y **sin la clave** en los otros 19 (nunca `false`) | **Bug confirmado**: el traductor exigía el booleano y la sincronización de tareas fallaba. Corregido el 2026-12-14 (sin la clave = abierto) |
| S1-T | El padre con `subproject_id=!*` suelto trae 142 tareas, 141 de sus hijos; con `f[]` sin hijos, 1 | **Bug**: `subproject_id` suelto se ignora. Corregido: tareas con `f[]=subproject_id op=!*` y descarte por proyecto |
| S1-H | Las horas del padre (sin filtro) traen 15 entradas, las 15 de sus hijos | **Bug**: horas contadas dos veces si padre e hijo están en el catálogo. Corregido igual que S1-T; S1-H2 lo comprueba en la próxima pasada |
| P1-T2 | `status_id` suelto se ignora; con `f[]` coincide el número de tareas | Se pasa a `f[]=status_id op=*` para no depender del valor por defecto |
| Forma | Las tareas no traen `estimated_hours` si está vacío (clave ausente); las horas traen `activity`, `comments` y `custom_fields`; `users/current` trae `api_key` | El traductor ya trata `estimated_hours` como opcional y descarta el resto (lista blanca, D4) |

### 2026-12-14 · primera pasada (solo lectura, clave sin privilegios, 3 proyectos con horas propias)

Correcto: sin redirecciones, `mail` presente, paginación completa (117 proyectos), una actividad predeterminada en la instancia, filtros `f[]` de persona y fecha respetados, horas de todo el proyecto visibles para un miembro, miembros sin grupos, 404 en tareas inexistentes.

| Id | Hallazgo | Impacto |
|---|---|---|
| R06 | **104 de 117 proyectos visibles tienen padre**: D80 («no se usan subproyectos») no se cumple | Hay que saber qué nivel es «proyecto» para Forge y si las consultas de un padre traen lo de sus hijos (Sn-T, Sn-H en la segunda pasada) |
| R07 | 69 de 117 proyectos están cerrados en Redmine | Salen como candidatos en Catálogo y no admiten horas |
| R08 | `/issue_statuses.json` no trae `is_closed` en todos los estados (24 estados, 5 cerrados) y las tareas tampoco lo traen (Redmine < 5.1) | El traductor exige el booleano: la sincronización de tareas de cualquier proyecto del catálogo falla. Confirmar en la segunda pasada |
| Pn-T2 | El filtro suelto `status_id` se ignora (`open` y `closed` devuelven lo mismo), como `user_id`, `from` y `to` | No se sabe aún si llegan las cerradas; la segunda pasada compara con `f[]` |
| Pn-A | La instancia no devuelve las actividades por proyecto (`include=time_entry_activities`) | D87 solo se puede comprobar escribiendo (W1) |

