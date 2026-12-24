# Despliegue de Forge

Forge corre como dos contenedores (`forge-api` y `forge-worker`, misma imagen) en un servidor propio dentro de la infraestructura del área, que ya tiene Postgres, Keycloak, un proxy inverso con TLS y un agente de observabilidad. Este documento recoge solo lo que Forge necesita; cómo se aprovisiona cada pieza sigue los procedimientos internos del área. Decisiones: D8, D125, D126, D127, D129, D130, D134. Contexto: `docs/architecture/10-cross-cutting.md` § Despliegue.

El compose **no se edita a mano**: lo genera Aspire desde `apphost/apphost.mts` (`make publish`) y CI comprueba que está al día.

| Fichero | Para qué |
|---|---|
| `compose/docker-compose.yaml` | `forge-api` (puerto 3000 del host → 8080) y `forge-worker`, ambos en la red externa `alloy`. Generado |
| `compose/.env` | Parámetros que hay que rellenar en el servidor (plantilla vacía). Generado |
| `keycloak/forge-clients.json` | Clientes `forge-web`, `forge-cli`, `forge-api` y roles de Forge, para importarlos en el realm existente |
| `keycloak/dev/forge-dev-realm.json` | Realm `forge-dev` que el AppHost importa en el Keycloak local (mismos clientes + usuarios de prueba) |

## Qué necesita Forge

- **Postgres ≥ 15** con una BD `forge` y un usuario dedicado que sea su propietario (`forge-api` aplica las migraciones al arrancar). Las copias diarias deben incluir la BD `forge` (D127).
- **Keycloak**: en el realm de las personas de Hiberus, *Realm settings › Action › Partial import* con `keycloak/forge-clients.json`. Comprobar que `forge-web` tiene como redirect `https://forge.devhi.com.es/auth/callback` y como origen web `https://forge.devhi.com.es` (la SPA renueva el token contra Keycloak desde el navegador), que `forge-cli` tiene activado *OAuth 2.0 Device Authorization Grant* y que ambos llevan el mapper `audience forge-api`. **Scope** (D188; la importación parcial trae desactivado *Full scope allowed*, pero no los roles, y con `ifResourceExists: SKIP`, tampoco cambia clientes que ya existen): en `forge-web` y `forge-cli`, *Client scopes › forge-…-dedicated › Scope*, desactivar *Full scope allowed* y asignar los roles de cliente `forge-api › forge-user` y `forge-manager`. Para comprobarlo, *Client scopes › Evaluate* con una persona que tenga roles en otras apps: el access token debe llevar `aud` = `forge-api` y en `resource_access` solo `forge-api`. Por la misma vía manual: en `forge-web`, *Valid redirect URIs* = `https://forge.devhi.com.es/auth/callback` y *Valid post logout redirect URIs* = `https://forge.devhi.com.es/`; en `forge-cli`, *Advanced › Client Offline Session Max* = 90 días (solo cuenta si el realm tiene activado *Offline Session Max Limited*, en *Realm settings › Sessions*, con un máximo mayor). Cada persona necesita el rol `offline_access` del realm (viene en los roles por defecto; el CLI pide un refresh token offline) y el rol de cliente `forge-api › forge-user` (y `forge-manager` quien gestione); sin rol, la API responde 403.
- **Imagen**: `registry.devhi.com.es/hiberus/forge/server`, publicada por el workflow `server-release` con los secretos `REGISTRY_USERNAME`/`REGISTRY_PASSWORD` del repositorio. El servidor tiene que poder hacer `pull`.
- **Proxy inverso** con TLS para `https://forge.devhi.com.es` hacia el puerto 3000 de `forge-api`.
- **Salida HTTPS a `api.github.com`** desde `forge-worker` (la GitHub App lee repos, issues, PRs y CI, y publica el comentario de coste de la PR) y **entrada** de GitHub a `POST /webhooks/github` por el proxy inverso.
- **Salida HTTPS a GitHub** desde `forge-api` (`api.github.com`, `github.com` y el CDN al que redirigen las descargas de releases): `/downloads/*` y `GET /v1/cli/versions` hacen de proxy de las GitHub Releases `cli-v*` del repositorio y verifican firma y SHA-256 antes de servir (D134). Sin salida, las descargas responden 503 (lo ya cacheado se sigue sirviendo hasta el siguiente redespliegue).
- **Salida HTTPS a Redmine** desde `forge-api` y `forge-worker` (P2.3a): la API comprueba la clave de cada persona y el worker sincroniza el catálogo cada hora y envía las horas confirmadas con esas claves (D18, D146, D160).
- **Salida HTTPS a `models.dev` y `www.ecb.europa.eu`** desde `forge-worker`: precios de los modelos y tipos de cambio, cada día y al arrancar (`pricing.snapshot`). Sin ella, los usos se quedan sin valorar.
- **Agente OTLP** alcanzable como `alloy:4318` en la red Docker externa `alloy` (D130). Si la red no existe, el compose no arranca.

## Parámetros (`compose/.env`)

Copiar `compose/docker-compose.yaml` y `compose/.env` a la carpeta de despliegue y rellenar el `.env` (nunca se commitea relleno):

| Variable | Valor |
|---|---|
| `DATABASE_URL` | `postgres://<usuario>:<contraseña>@<host>:5432/forge` |
| `KEYCLOAK_ISSUER` | `https://keycloak.devhi.com.es/realms/<realm>` |
| `KEYCLOAK_JWKS_URL` | Vacío, salvo que el contenedor no llegue al JWKS del issuer |
| `OTEL_ENDPOINT` | `http://alloy:4318` (sin `/v1/traces`: el SDK añade la ruta de cada señal). Vacío = sin telemetría |
| `OTEL_HEADERS` | Vacío, salvo que el endpoint pida autenticación (`clave=valor,clave2=valor2`) |
| `MIN_CLI_VERSION` | Versión mínima del CLI (`X.Y.Z`) que publica el heartbeat; por debajo, el daemon se actualiza solo. Ponerla siempre explícita (vacío = `0.0.0`) |
| `REDMINE_URL` | URL base de Redmine, sin `/` final. Vacío = sin Redmine: no se guardan claves ni se sincroniza el catálogo |
| `WEB_URL` | URL pública de la SPA (`https://forge.devhi.com.es`), para el enlace del comentario de la PR (D189). Vacío = sin enlace |
| `ENCRYPTION_KEYS` | Secreto. Anillo con el que se cifran las claves de Redmine: `1:<clave>` con `<clave>` = `openssl rand -base64 32`. Para rotarlo, § Rotar la clave de cifrado. Guardar una copia en el gestor de secretos del equipo: sin él, las claves guardadas no se pueden leer. Vacío = sin Redmine |
| `GITHUB_APP_ID` | Id numérico de la GitHub App de Forge (en su página de ajustes, «App ID»). Vacío = sin GitHub: no se leen issues ni ramas y nada se imputa solo. No desinstales y reinstales la App: las PRs que Forge no conoce solo entran si se crearon después de instalarla (D75) |
| `GITHUB_APP_PRIVATE_KEY` | Secreto. Clave privada de la App (`.pem` que da GitHub). En una línea: `base64 -w0 app.pem` (recomendado) o el PEM con los saltos de línea escritos como `\n`. Solo la usa forge-worker |
| `GITHUB_WEBHOOK_SECRET` | Secreto. El *webhook secret* de la App; forge-api comprueba con él la firma de `POST /webhooks/github`. Vacío = la ruta no existe y solo queda la sincronización cada 15 min |
| `FORGE_TAG` | Opcional: versión de la imagen; por defecto `latest`. Fijarla detiene las actualizaciones automáticas |

Si falta o no es válida alguna variable, el contenedor sale con código 1 y un log `fatal` que dice cuál. Las variables nuevas de una versión llevan valor por defecto, así que una imagen nueva arranca con el compose anterior; aun así, al cambiar el compose generado hay que copiarlo al servidor, porque es el que dice qué valores corren.

## Primera versión

1. Etiquetar: `git tag server-v0.1.0 && git push origin server-v0.1.0`. El workflow publica `:0.1.0` y `:latest`.
2. En el servidor: `docker compose pull && docker compose up -d`.
3. Comprobar: `curl https://forge.devhi.com.es/healthz` → `{"status":"ok"}`. Los logs de `forge-api` muestran `migrations applied` y `forge-api listening`, y los de `forge-worker`, `forge-worker started`. En Grafana, trazas, logs y métricas con `service.namespace=forge`.

## Versiones nuevas

`git tag server-vX.Y.Z && git push origin server-vX.Y.Z`. El workflow publica `:X.Y.Z` y mueve `:latest`; el servidor comprueba `:latest` cada pocos minutos y, si ha cambiado, hace `docker compose pull && docker compose up -d` y espera a que `forge-api` esté sano (cada despliegue queda en sus logs). Para desplegar al momento, ese mismo comando a mano. Si el AppHost cambió el compose, copiar también el `docker-compose.yaml` nuevo (y las variables nuevas del `.env`). `forge-api` aplica las migraciones al arrancar; `forge-worker` espera a que estén.

**Volver atrás** (D125): fijar `FORGE_TAG=<versión anterior>` en el `.env` y `docker compose up -d`; mientras esté fijada, el servidor no se actualiza solo (quitarla y `docker compose pull && docker compose up -d` lo reanuda; sin el `pull`, arranca la `:latest` que ya estaba descargada). Las migraciones son compatibles con la versión anterior, así que la BD no se toca. Excepción: hecho el borrado del corte de F4 (D214), no se vuelve a una imagen anterior a la suya, salvo si se restaura la copia antes de publicar el CLI (`docs/phases/phase-4.md` § P4.6c).

## Publicar el CLI (D131, D134, D136)

1. Etiquetar: `git tag cli-vX.Y.Z && git push origin cli-vX.Y.Z`. El workflow `cli-release` pasa lint y tests, compila con GoReleaser, firma `checksums.txt` con el secreto `FORGE_RELEASE_SIGNING_KEY` y crea la GitHub Release con los archivos, `checksums.txt` y `checksums.txt.sig`.
2. En unos minutos (caché de la lista de versiones), `curl https://forge.devhi.com.es/v1/cli/versions` devuelve `latest: X.Y.Z`. La primera descarga de cada archivo la verifica y la cachea el servidor; una release con firma o SHA-256 incorrectos no se sirve (`forge.cli.invalid_releases` y un log `warn`).
3. Si el antivirus marca un binario como malware (falso positivo, 10 § Distribución sin firma): enviarlo al portal de muestras de Microsoft y no hacer *latest* esa versión hasta resolverlo (borrar la release o publicar otra mayor).
4. Para obligar a actualizar: subir `MIN_CLI_VERSION` en el `.env` del servidor; los daemons por debajo se actualizan solos.

Endurecimiento recomendado en GitHub: un *ruleset* que proteja los tags `cli-v*` (solo administradores) y releases inmutables, para que nadie pueda sustituir los ficheros de una versión ya publicada.

## Rotar la clave de cifrado (D219)

Con `1` como versión en uso y `2` como la nueva. No hace falta avisar a nadie: las claves de Redmine guardadas siguen valiendo.

1. Generar la clave: `openssl rand -base64 32`. Guardarla en el gestor de secretos del equipo **sin borrar la anterior**.
2. En el `.env` del servidor, ponerla delante: `ENCRYPTION_KEYS=2:<nueva>,1:<anterior>`. La primera es la que cifra; las demás solo descifran.
3. Reiniciar primero `forge-api`, para que las claves que se guarden desde ahí usen la nueva, y después `forge-worker`. Con `up -d`, no con `restart`, que no lee el `.env`:

   ```bash
   docker compose up -d forge-api
   ```

   ```bash
   docker compose up -d forge-worker
   ```

4. Al arrancar, `forge-worker` vuelve a cifrar con la versión `2` las claves guardadas con otra, y lo dice en su log: `redmine keys by encryption version`, con `resealed` (las que ha pasado), `unreadable` (las que no ha podido leer) y `byVersion` (cuántas quedan con cada versión).
5. Si `byVersion` solo trae la `2`, retirar la antigua: `ENCRYPTION_KEYS=2:<nueva>` y repetir el paso 3.

Si queda alguna con la `1`, no retirarla todavía:

- Con `unreadable` a 0, alguien guardó su clave durante el cambio: reiniciar `forge-worker` (`docker compose restart forge-worker`) y volver a mirar.
- Con `unreadable` mayor que 0, cada una sale antes en el log (`redmine key cannot be decrypted`, con la persona y el motivo). Forge no puede usarla: esa persona la vuelve a guardar en Ajustes o, si está de baja, se borra su fila (§ Baja de una persona).

La clave retirada se conserva en el gestor de secretos mientras haya copias de la BD anteriores a la rotación: sus filas siguen cifradas con ella.

## Baja de una persona (D166)

Sin pantalla ni endpoint: con siete personas se hace a mano.

1. En Keycloak, quitarle los roles `forge-user` y `forge-manager` (o desactivar la cuenta). No obtiene tokens nuevos con acceso; el que ya tenga vale hasta que caduque o hasta el paso 2.
2. En la BD `forge`, en una transacción:

   ```sql
   UPDATE identity.persons SET deactivated_at = now() WHERE email = '<email>';
   UPDATE identity.devices SET revoked_at = now()
     WHERE person_id = (SELECT id FROM identity.persons WHERE email = '<email>') AND revoked_at IS NULL;
   DELETE FROM identity.credentials
     WHERE person_id = (SELECT id FROM identity.persons WHERE email = '<email>');
   ```

3. Con `deactivated_at`, la API responde 403 aunque el token siga siendo válido; los dispositivos revocados no pueden enviar. Sus usos, horas y envíos a Redmine se conservan.

## Restaurar una copia (D127)

Solo si la BD se ha perdido o corrompido, o para deshacer el corte de F4 (`docs/phases/phase-4.md` § P4.6c). Volver a cualquier otra imagen anterior no lo requiere.

1. Parar `forge-worker` y `forge-api`.
2. Restaurar la BD `forge` desde la última copia diaria (RPO 24 h) o, para deshacer el corte de F4, desde `forge-before-cutover.dump` (§ El corte de F4, paso 3): las diarias posteriores no tienen los usos.
3. Si es otro servidor de Postgres, **antes de arrancar**, poner al día los cursores de los barridos (D143). Sus transacciones se numeran desde el principio, por debajo del cursor de la copia, y Forge no imputaría ni valoraría ningún uso nuevo. En el mismo servidor no hace falta, pero no estorba:

   ```sql
   BEGIN;
   UPDATE usage.usage_events e
      SET change_xid = CASE WHEN (e.change_xid, e.id) > (c.change_xid, c.usage_event_id)
                            THEN pg_current_xact_id() ELSE '3' END
     FROM (SELECT change_xid, usage_event_id FROM attribution.resolve_cursor
           UNION ALL SELECT change_xid, usage_event_id FROM valuation.value_cursor
           ORDER BY 1, 2 LIMIT 1) c;
   UPDATE attribution.resolve_cursor SET change_xid = '3', usage_event_id = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
   UPDATE valuation.value_cursor SET change_xid = '3', usage_event_id = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
   COMMIT;
   ```

4. Arrancar una imagen de la fecha de la copia o posterior: aplica las migraciones que falten. Para deshacer el corte de F4, primero el compose con la `FORGE_LAUNCH_DATE` anterior, porque con la del corte se rechazaría lo releído y no se podrían cerrar los meses restaurados; con el CLI del corte sin publicar, también la imagen anterior (`FORGE_TAG` con su versión: `:latest` es la del corte); ya publicado, la nueva (`docs/phases/phase-4.md` § P4.6c).
5. Pedir relectura desde el día de la copia, una por herramienta (Salud › «Pedir relectura»): cada dispositivo vuelve a traducir su diario local, que guarda 30 días. Lo anterior se pierde y, al deshacer el corte de F4 con el CLI ya publicado, también lo anterior a que ese equipo se actualizara. Solo llega a los dispositivos que ya constan con esa herramienta en su último heartbeat: al deshacer el corte de F4 la copia no trae ese dato, así que se pide cuando lo hayan enviado. Se repite cuando vuelvan los que faltaban, también los del paso 8 (o `forge resync` en el propio equipo): repetir no duplica.
6. La reconciliación `[Forge]` (D70) adopta las entradas de Redmine creadas después de la copia.
7. Si la copia es anterior a una rotación de la clave de cifrado, volver a poner la versión antigua en el anillo, detrás de la activa, antes de arrancar (§ Rotar la clave de cifrado). Si no se conserva, cada persona vuelve a guardar su clave de Redmine.
8. Avisar al equipo: un dispositivo dado de alta después de la copia recibe 403 hasta que ejecute `forge login`, y los días confirmados después de la copia hay que confirmarlos otra vez.

**Prueba trimestral**: restaurar la última copia en una BD aparte (`forge_restore_test`), ejecutar el paso 3, arrancar `forge-api` contra ella en local y comprobar `GET /healthz` y una consulta de recuento. Anotar fecha y resultado en `docs/progress.md`.

## El corte de F4

Se hace una vez, a primera hora del día elegido, con `docs/phases/phase-4.md` § P4.6c delante (D214). Borra los usos, su valoración, su imputación y los días de «Horas»; lo demás se conserva. **`apply` no lo ejecuta nadie, tampoco un agente, sin el sí del usuario a lo que enseña `check` ese mismo día.** Las órdenes del día se lanzan en la carpeta de despliegue del servidor, nunca dentro de un clon del repositorio: `accepted.json` y la copia de la BD se guardan donde se lanzan.

`accepted.json`, `rehearsal.json` (el del ensayo) y la pantalla de `check` llevan nombres de personas y horas de cada una: no se comparten, no se suben al repositorio ni a una PR, y se borran al terminar. `forge-before-cutover.dump` y la copia del ensayo llevan los datos de todo el equipo, con emails, horas y claves de Redmine cifradas: tampoco se comparten, y se guardan fuera del repositorio, en un sitio con acceso restringido.

**Ensayo, antes del día.** Lo hace o lo autoriza el usuario, sobre una copia restaurada en un Postgres local, sin `REDMINE_URL` ni `GITHUB_APP_ID` y sin arrancar `forge-worker`. La imagen se construye en local, en la raíz del repositorio y en el commit del corte: no se etiqueta `server-v*` para ensayar, porque movería `:latest` y el servidor la desplegaría solo. La copia se restaura y se ponen al día sus cursores como en la prueba trimestral (§ Restaurar una copia). Después, en un terminal aparte, se arranca contra ella `forge-api`, que la migra. Construida la imagen, se sigue en una carpeta temporal, para que `rehearsal.json` no quede en el repositorio, que es público:

```bash
umask 077
docker build -f server/Dockerfile -t forge-cutover .
cd "$(mktemp -d)"
export DATABASE_URL='postgres://<usuario>:<contraseña>@localhost:5432/forge_restore_test'
export FORGE_LAUNCH_DATE=$(TZ=Europe/Madrid date +%F)
docker run -d --name forge-rehearsal --network host -e PORT=3100 -e DATABASE_URL -e FORGE_LAUNCH_DATE -e KEYCLOAK_ISSUER='https://keycloak.devhi.com.es/realms/<realm>' forge-cutover
docker logs -f forge-rehearsal
```

Cuando el log diga `forge-api listening`, Ctrl+C y, en el mismo terminal, se ejecuta el script:

```bash
cutover() { docker run --rm -i --network host -e DATABASE_URL -e FORGE_LAUNCH_DATE forge-cutover node src/main/cutover.ts "$@"; }
cutover check > rehearsal.json
cutover apply --events <usos> < rehearsal.json
```

Después se borran la BD restaurada y el fichero descargado de la copia y, con esto, `rehearsal.json`, el contenedor y la imagen:

```bash
rm rehearsal.json
docker rm -f forge-rehearsal && docker image rm forge-cutover
```

**El día del corte:**

1. Fijar en el `.env` la versión en uso, `FORGE_TAG=<X.Y.Z en uso, sin «server-v»>`, y aplicarlo. Desde aquí nada se despliega solo:

   ```bash
   docker compose up -d
   ```

2. Publicar la imagen del corte, `X.Y.Z`: con la PR del corte fusionada, en otro terminal, desde el repositorio y sobre ese commit de `main`. Esperar al workflow. Con `FORGE_TAG` fijada, no se despliega:

   ```bash
   git tag server-vX.Y.Z && git push origin server-vX.Y.Z
   ```

3. Copia de la BD, y comprobar que se puede restaurar en una BD aparte:

   ```bash
   (umask 077 && pg_dump --format=custom --file=forge-before-cutover.dump '<DATABASE_URL>')
   ```

4. Comprobar. No escribe nada y vale con la versión anterior en marcha; aún avisará de la fecha, de las migraciones y de `forge-worker`:

   ```bash
   (umask 077 && FORGE_TAG=X.Y.Z docker compose run --rm -T --no-deps forge-worker node src/main/cutover.ts check > accepted.json)
   ```

   En pantalla sale a qué base se conecta, cuántas filas se borran y se conservan de cada cosa, y cuatro listas de lo que se pierde: meses anteriores sin cerrar, horas confirmadas que Redmine no tiene, días pasados sin confirmar y días de hoy ya confirmados o enviados a Redmine, aunque después se reabrieran. Una lista vacía también lo dice.

5. El usuario lee esa salida entera y las consecuencias de `docs/phases/phase-4.md` § P4.6c, y dice que sí o que no. Si alguien confirma sus días o se cierra un mes para acortar las listas, se repite el paso 4 y se le vuelve a preguntar.
6. Levantar la imagen y el compose del corte a la vez. Guardar el compose anterior, copiar el nuevo (`deploy/compose/docker-compose.yaml` del commit del paso 2, con la `FORGE_LAUNCH_DATE` de hoy), poner `FORGE_TAG=X.Y.Z` en el `.env` y:

   ```bash
   docker compose pull && docker compose up -d
   ```

   Los dos contenedores tienen que decir `X.Y.Z` y la fecha de hoy:

   ```bash
   docker compose exec -T forge-api printenv FORGE_VERSION FORGE_LAUNCH_DATE
   docker compose exec -T forge-worker printenv FORGE_VERSION FORGE_LAUNCH_DATE
   ```

7. Parar `forge-worker` y borrar. `<usos>` es el número que enseñó `check` en la última línea, escrito a mano: es la última barrera contra hacerlo en otra base:

   ```bash
   docker compose stop forge-worker
   ```

   ```bash
   docker compose run --rm -T --no-deps forge-worker node src/main/cutover.ts apply --events <usos> < accepted.json
   ```

   Es una sola transacción. Si algo no es como se aceptó, no borra nada y dice por qué (código de salida 1). Si dice que alguien está usando las tablas, se repite la orden. Con cualquier otro motivo, `docker compose start forge-worker` y se vuelve al paso 4. Si se cancela con Ctrl+C o se corta la conexión, se repite el `check` del paso 4 sin guardar el fichero: dice si el borrado ya se hizo.

8. Arrancar `forge-worker` y ver que sus procesos acaban sin error:

   ```bash
   docker compose start forge-worker
   ```

   ```sql
   SELECT job, last_succeeded_at, error FROM shared.sweep_runs ORDER BY job;
   ```

   Lo que enseñó `apply` en «Se ha conservado» tiene que coincidir con el paso 4, salvo:
   - Lo que trae la imagen nueva: 1 suscripción más (Codex) y 2 canales más.
   - Lo que cambia solo entre medias: auditoría, dispositivos y su estado, Redmine, GitHub, modelos, precios, tipos de cambio y últimas pasadas.

9. Publicar el CLI (§ Publicar el CLI). Cuando `GET /v1/cli/versions` devuelva la versión nueva, subir `MIN_CLI_VERSION` en el `.env` y:

   ```bash
   docker compose up -d forge-api
   ```

10. Quitar `FORGE_TAG` del `.env` y volver a `:latest`. El `pull` no se puede saltar: sin él arrancaría la `:latest` descargada antes del corte:

    ```bash
    docker compose pull && docker compose up -d
    ```

    Repetir la comprobación del paso 6: los dos contenedores tienen que seguir diciendo `X.Y.Z` y la fecha de hoy. Borrar `accepted.json`. La copia del paso 3 se conserva: es la única con los usos.

**Si se deja para otro día** antes de borrar: el compose anterior y `FORGE_TAG` con la versión del paso 1, `docker compose up -d` y borrar `accepted.json`. `FORGE_TAG` sigue fijada hasta el corte, porque `:latest` ya es la imagen del corte. Si se llegó al paso 6, además, pedir relectura desde la víspera, una por herramienta (Salud): lo rechazado mientras tanto no se reenvía solo. **Si hay que deshacerlo** después de borrar: § Restaurar una copia.

## Entorno local

`make dev` (`aspire run`, D129) levanta con Aspire Postgres 15 (volumen persistente) y Keycloak (http://localhost:8180, solo http, realm `forge-dev` importado) en contenedores, y arranca la API (http://localhost:3000), la SPA con Vite (http://localhost:5173, entra como `ana`/`forge` o, con rol de manager, `marta`/`forge`; `/v1` se reenvía a la API), el worker con recarga y el daemon del CLI (`forge-daemon`, centro en `.forge-dev/`, consumos falsos de Claude Code cada 30 s). La consola muestra la URL del **dashboard** de Aspire: recursos, logs de consola, logs estructurados, trazas y métricas. Desde la terminal: `aspire otel traces forge-api`, `aspire otel logs forge-worker`, `aspire logs forge-api`, `aspire describe`. Ctrl+C lo para todo (`aspire start`/`aspire stop` para dejarlo en segundo plano).

Requisitos: Docker, la CLI de Aspire 17 (`curl -sSL https://aspire.dev/install.sh | bash`) y `make install` (incluye `aspire restore`, que genera el SDK del AppHost). La contraseña de admin de Keycloak la genera Aspire (se ve en el dashboard, recurso `keycloak`).

Los usuarios de prueba del realm `forge-dev` tienen la contraseña `forge`: `ana` (forge-user), `marta` (forge-user + forge-manager) y `sinrol` (sin roles: 403). Para obtener un token con curl, solo en local:

```
curl -s -d grant_type=password -d client_id=forge-dev-tests -d username=ana -d password=forge \
  http://localhost:8180/realms/forge-dev/protocol/openid-connect/token
```

**El CLI contra la API local** (P1.3b2): con `make dev` en marcha, `make dev-login` hace `forge login` (device flow; entra como `ana`/`forge`) sobre `.forge-dev/` y registra el dispositivo; desde ese momento el `forge-daemon` de Aspire envía consumos y heartbeat. `make dev-status` muestra su estado. Keycloak va solo por http en local: el CLI saca el issuer de `GET /v1/cli/config`, que es el mismo `KEYCLOAK_ISSUER` con el que la API valida los tokens; con https y el certificado de desarrollo de Aspire, el CLI (Go) no confía en Keycloak, y un token pedido por otra URL lleva otro `iss` (401).

**Probar la publicación sin Harbor** (opcional): `docker run -d --rm -p 5055:5000 registry:2` y `FORGE_REGISTRY=localhost:5055 FORGE_IMAGE_TAG=prueba aspire do push` con los parámetros en el entorno (`Parameters__database-url=x`, etc., ver `.github/workflows/server-release.yml`).
