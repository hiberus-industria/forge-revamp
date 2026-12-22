# Método de auditoría de la documentación

Método fijo y repetible para buscar problemas en la documentación antes de implementar. Las pasadas y las listas de comprobación se fijan **antes** de leer el contenido y no se adaptan a lo que se encuentra: salen de criterios genéricos de calidad de especificaciones (ISO/IEC/IEEE 29148: correcta, no ambigua, completa, consistente, verificable, trazable, viable), STRIDE, matrices CRUD, máquinas de estados y análisis de valores límite.

Se vuelve a ejecutar antes de cada fase (`python3 tools/doc-audit/extract.py` y las pasadas P1–P7).

## Principios

1. **Método antes que lectura.** Las listas no se cambian a la vista del contenido.
2. **Extraer antes que juzgar.** Lo mecanizable lo hace un script (salida idéntica en cada ejecución); el juicio trabaja sobre registros extraídos.
3. **Cobertura demostrable.** Matriz fichero × pasada completa; sin ella no se afirma «sin problemas».
4. **Cada hallazgo cita su evidencia** (`fichero:línea`) y lo verifica un segundo revisor que no ve el razonamiento del primero.
5. **Repetible.** Método y scripts versionados.

## Alcance

`AGENTS.md`, `DESIGN.md`, todo `docs/**/*.md` y, del prototipo, `docs/design/prototype/README.md` y las pantallas `*.dc.html` en modo claro (las `*Night` son la misma pantalla en oscuro y solo se comprueban en la extracción de textos). De `contracts/`, `extract.py` solo recorre `contracts/README.md`; el schema y `openapi.yaml` quedan fuera.

## Fase 0 · Inventario

Lista de ficheros (`git ls-files`) con id y hash, y matriz de cobertura vacía (filas = ficheros, columnas = pasadas). Salida: `docs/review/out/inventory.json`.

## Fase 1 · Extracción mecánica (script)

`tools/doc-audit/extract.py` construye registros definición ↔ menciones y una lista de defectos mecánicos (`docs/review/out/`):

| Registro | Extrae | Defecto detectable |
|---|---|---|
| Identificadores | `D\d+`, `ADR-\d+`, `P\d\.\d+[a-z]?`, `R\d` | referencias rotas, duplicados, definidos y nunca citados, huecos de numeración |
| Rutas y enlaces | rutas de ficheros, enlaces markdown, `§ sección` | destinos inexistentes (salvo entregables futuros) |
| Esquema | tablas y columnas de `07-data-model.md` | identificadores `snake_case` citados fuera de 07 que no son tabla ni columna |
| API | endpoints de `09-api-spa.md` | endpoints citados en otros docs sin definir, y al revés |
| Jobs | nombres `modulo.accion` | jobs citados sin definir en la tabla de jobs |
| CLI | `forge <cmd>` | comandos citados sin especificar en `08-cli.md` |
| Rutas SPA | `/ruta` | rutas citadas sin pantalla en 09 |
| Cifras | número + unidad (%, h, min, días, €…) | para revisión de P6: mismo concepto, valores distintos |
| Recuentos | «cinco reglas», «22 paquetes»… | para revisión: recuento ≠ lista enumerada |
| Términos | términos retirados por decisiones | uso de términos obsoletos |
| Marcadores abiertos | «verificar», «pendiente», «a fijar», «TBD», «?» | pendientes fuera de *Dudas abiertas* |

## Fase 2 · Matrices estructurales

- **P1 · CRUD por entidad.** Cada tabla/agregado × {crear, leer, actualizar, borrar/archivar} → actor, módulo/endpoint/job y paquete. Celda vacía sin justificar = hueco.
- **P2 · Máquinas de estados.** Cada columna `status`/`state` y cada flujo con estados: estados × eventos; cada transición con disparador, actor, efecto, camino de error y auditoría. Estados inalcanzables o sin salida.
- **P3 · Trazabilidad.** decisión → arquitectura → paquete (entregable + aceptación); pantalla → endpoint → vista/tabla → módulo; cifra o regla visible → campo del contrato → recolector (matriz campo × harness); endpoint → rol → ámbito. Cadena incompleta = hueco.
- **P4 · Ejecutabilidad por paquete.** ¿Un agente nuevo lo implementa leyendo solo su «Lee»? Todo lo que usa está en «Lee»; no usa algo de un paquete posterior; cada aceptación es verificable por test o comando.

## Fase 3 · Listas de comprobación genéricas

- **P5 · Integración externa** (cada una): autenticación y rotación/revocación de credenciales, límites de tasa, paginación, timeouts, reintentos e idempotencia, orden y reenvío de webhooks, fallos parciales, cambios de versión del proveedor, fixtures/tests de contrato, indisponibilidad.
- **P6 · Dato y cálculo** (cada uno): unidad, precisión, redondeo, moneda, zona horaria (UTC/Madrid, cambio de hora), nulos, datos tardíos o desordenados, duplicados, valores límite (=, ±1, 0, vacío, máximo), cambio de mes y de año, periodo cerrado, reproducibilidad.
- **P7 · Acciones de usuario, ciclo de vida y no funcionales**: permisos, concurrencia (dos dispositivos/pestañas), deshacer, validación, estado vacío y de error, auditoría; ciclo de vida externo (persona que se va, dispositivo perdido, clave revocada, tarea Redmine borrada o movida, issue transferida, repo/rama renombrados o borrados, proyecto archivado); STRIDE por frontera de confianza (CLI↔API, webhooks, SPA, credenciales); privacidad/RGPD (retención, borrado de persona, acceso); copias y restauración, migraciones, versionado y compatibilidad de contrato/CLI/API, volumen y rendimiento, observabilidad, despliegue y marcha atrás, entornos y secretos.

## Fase 4 · Hallazgos, verificación y priorización

- **Formato**: id, `fichero:línea`, pasada, categoría (*contradicción, omisión, ambigüedad, no verificable, sin trazar, inviable, obsoleto, redundante*), evidencia citada, resolución (*decidir / corregir doc / aceptar riesgo*).
- **Severidad por coste de arreglarlo tras implementar**: contrato del evento y datos en campo (S1) > esquema de BD (S2) > API (S3) > lógica de dominio (S4) > UI (S5) > redacción (S6).
- **Verificación adversaria**: un segundo agente recibe el hallazgo y los ficheros, sin el razonamiento, y lo confirma o descarta.
- **Deduplicación** por (entidad, pasada, categoría).
- **Entrega**: `docs/review/findings.md` con la matriz de cobertura y los hallazgos por severidad; los de tipo *decidir* pasan a *Dudas abiertas* de `progress.md`. No se corrigen documentos hasta revisar los hallazgos.
