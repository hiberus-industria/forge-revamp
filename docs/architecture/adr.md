# ADR · Decisiones de arquitectura

Formato breve: contexto → decisión → consecuencias. Las decisiones de producto están en `docs/grilling/decisions.md`.

### ADR-01 · Recolección local en vez de APIs de vendors
> Sigue vigente en lo esencial (se recoge en cada equipo, sin APIs de administración); de dónde se lee cambia con ADR-16.

**Contexto:** sin acceso a APIs administrativas. **Decisión:** daemon en cada máquina que lee fuentes locales de cada harness. **Consecuencias:** cobertura depende de formatos (algunos no documentados) que cambian sin aviso y con versiones distintas en el equipo → recolectores versionados con fixtures y `doctor`; un formato desconocido pausa el recolector sin mover el cursor, así que retrasa datos en vez de perderlos, y se avisa a la persona y a los managers (D104). El plazo para arreglarlo es la retención local de cada harness.

### ADR-02 · Ficheros locales como única fuente, sin receptor OTLP
> **Sustituida por ADR-16** (2026-12-23). Describe lo que corre hasta que termine F4.

**Contexto:** managed settings corporativos podrían pisar config OTEL (D30); los JSONL/SQLite permiten backfill. **Decisión:** sin receptor OTLP; solo lectura de ficheros (VS Code usa su exportador OTEL *a fichero*, que es su único registro de uso). El OpenTelemetry de los demás harnesses queda fuera (D94). **Consecuencias:** sin puertos abiertos en local; menor dependencia de config del usuario.

### ADR-03 · Contrato canónico `UsageEvent v1` en el borde
**Decisión:** el CLI traduce cada fuente a un contrato JSON Schema versionado; el servidor nunca ve formatos de harness. **Consecuencias:** añadir harness no toca el servidor; cambios solo aditivos.

### ADR-04 · Monolito modular hexagonal + worker, en TypeScript
**Decisión:** un código, dos entrypoints (API, worker); módulos con `domain/application/adapters` y reglas de dependencia verificadas en CI. **Consecuencias:** simplicidad operativa; límites claros para extraer módulos si algún día hiciera falta.

### ADR-05 · Colas en Postgres (pg-boss), sin broker
**Decisión:** jobs y cron en Postgres. **Consecuencias:** cero infraestructura nueva; suficiente para el volumen (≈10k eventos/día).

### ADR-06 · Valoración separada de los eventos y fechada
**Decisión:** eventos inmutables en unidades brutas; precios (models.dev) y FX (BCE) versionados por fecha; valoración recalculable hasta el cierre. **Consecuencias:** tarifa API y coste reproducibles; cambios de tarifa = recálculo, no migración.

### ADR-07 · ACL por integración con traductores puros
**Decisión:** cada sistema externo tiene `client` (I/O) + `translator` (puro, testeado con fixtures) implementando puertos del dominio; IDs externos como `ExternalRef` opaco. **Consecuencias:** el dominio no se corrompe con conceptos de Redmine/GitHub/vendors; cambiar de herramienta = nuevo adaptador.

### ADR-08 · Atribución como función determinista de vínculos y asignaciones
**Decisión:** la imputación es una función de entradas, en dos partes independientes, la issue (análisis) y la tarea (contabilidad) (D98): vínculos (rama → issue → tarea Redmine), contexto activo y asignaciones manuales de consumos concretos en «Horas» (D62). **Sin reglas ni repartos** (D85): el destino es siempre una tarea Redmine. Nunca se edita el resultado; se recalcula en periodos abiertos, salvo los días confirmados, que quedan congelados hasta reabrirlos (D70). **Consecuencias:** consistencia, auditabilidad y resultados predecibles; lo que no va por rama se asigna a mano cada día.

### ADR-09 · Go + Bubble Tea para el CLI
**Decisión:** binario estático sin CGO; Bubble Tea/Lip Gloss/Huh para UX rica (D24). **Consecuencias:** instalación en un comando en todas las plataformas; degradación a texto plano en entornos sin TTY.

### ADR-10 · GitHub Projects como origen del vínculo issue → partida
**Decisión:** campo numérico "Redmine" en cada GitHub Project con el id de la tarea; Forge solo lo lee y lo valida (D67). **Consecuencias:** práctica nueva del equipo al triagear issues (escribir un número); sin sincronizar opciones ni límites de opciones; errores de tecleo detectados y avisados.

### ADR-11 · Sin integración directa con LiteLLM
**Decisión:** solo el coste/tokens que expone opencode; si viene 0, tokens × precio `tensorx` de models.dev (D29). **Consecuencias:** cero dependencia de la config del proxy corporativo; mapeo de alias confirmable.

### ADR-12 · Aprendizaje con datos ya leídos, reglas fijas y medianas por tipo
**Contexto:** el objetivo es que el equipo aprenda (D88) sin convertir Forge en una plataforma de analítica. **Decisión:** tres campos más en el contrato (`initiator`, `effort` y `contextLimit`, D107) de las fuentes que ya se leen; señales de resultado de GitHub y Redmine; read models en Postgres (`mv_session_stats`, `mv_work_units`); comparaciones solo por tipo de issue, con medianas y muestra mínima de 10; observaciones de cinco reglas fijas, sin IA; todo texto calculado (notas, titulares, hallazgos de un catálogo fijo, estados) sale de una regla con plantilla en `11-insights.md` (D106). Fuera: OTel, ficheros de conversación, inventarios y lo listado en D94. **Consecuencias:** sin infraestructura nueva ni contenido en riesgo; las observaciones son explicables y sus umbrales ajustables; con pocas issues por tipo, las comparaciones tardan en aparecer.

### ADR-13 · Aspire como modelo de la aplicación, en local y para publicar
**Contexto:** el entorno local (docker compose + `.env.dev` + un proceso que juntaba API y worker) y el compose del servidor se mantenían a mano por separado, y no había forma cómoda de ver trazas ni logs en local. **Decisión:** un AppHost de Aspire en TypeScript (`apphost/apphost.mts`) describe recursos, dependencias y configuración una vez: `aspire run` para desarrollar, `aspire publish` para generar el compose del servidor (versionado y comprobado en CI) y `aspire do push` para la imagen (D129). Lo existente en Hetzner entra como parámetros; sin `aspire deploy` (D126, sin SSH). **Consecuencias:** un solo sitio donde cambiar la topología; dashboard con telemetría en local sin infraestructura; dependencia de la CLI de Aspire (versión fijada en `aspire.config.json` y en CI); el compose generado sigue el modelo de Aspire (redes por nombre fijo, sin `healthcheck` en el compose: lo lleva el `Dockerfile`).

### ADR-14 · OpenTelemetry como única vía de observabilidad propia
**Contexto:** solo había logs pino a stdout y el área ya opera un stack Grafana/Loki/Tempo/Prometheus. **Decisión:** trazas, métricas y logs con OpenTelemetry (OTLP) en todos los procesos, configurados con las variables estándar `OTEL_*` e instrumentaciones explícitas (no el paquete de autoinstrumentación completo) (D130). **Consecuencias:** cambiar de backend es cambiar dos variables; logs enlazados a su traza; cada paquete nuevo añade sus métricas con nombres y unidades de las convenciones; vigilar la cardinalidad y lo que se escribe en atributos (D4). No cambia ADR-02: es la telemetría de Forge, no la de los harnesses.

### ADR-15 · Fallos esperados como valores (`Result`)
**Contexto:** con excepciones, el tipo de una función no dice cómo puede fallar y el manejo de errores queda disperso. **Decisión:** `Result<T, E>` propio en `shared/kernel` con errores tipados para todo fallo esperado; excepciones solo para lo inesperado; en Go, `(T, error)` con errores envueltos (D128). **Consecuencias:** los errores forman parte de la firma y el compilador obliga a tratarlos; los bordes traducen excepciones de librerías; sin dependencia externa en el dominio.

### ADR-16 · OpenTelemetry de las herramientas, con receptor local
**Contexto:** los ficheros internos de cada herramienta cambian sin aviso y cada cambio para la recolección (ADR-02, D104). Las cinco publican ya su uso con OpenTelemetry, documentado por su fabricante. **Decisión:** un receptor OTLP/HTTP en `127.0.0.1` guarda las señales en un diario local y una tabla corta por herramienta las traduce a `UsageEvent v1` (D211, `12-telemetry.md`). El puerto lo tiene launchd, systemd o un guardián mínimo, no el receptor, porque las herramientas apenas reintentan. Copilot CLI escribe en un fichero, con su exportador oficial. **Consecuencias:** un solo idioma y sin formatos internos; hay que configurar cada herramienta y vigilar que la configuración siga puesta; no hay histórico anterior a la instalación ni red de seguridad si Forge no está; los nombres de atributos aún pueden cambiar, pero se corrigen en una tabla y se vuelve a traducir el diario.
