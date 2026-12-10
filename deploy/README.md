# Despliegue de Forge

Forge se añade a la infraestructura que ya existe en el servidor Hetzner del área: Postgres, Keycloak, Traefik, el registro Harbor (`registry.devhi.com.es`) y el stack de observabilidad (Grafana/Loki/Tempo/Prometheus en `otel.devhi.com.es`). Decisiones: D8, D125, D126, D127, D129, D130. Contexto: `docs/architecture/10-cross-cutting.md` § Despliegue.

El compose **no se edita a mano**: lo genera Aspire desde `apphost/apphost.mts` (`make publish`) y CI comprueba que está al día. Un cambio (variable, label, red) se hace en el AppHost y se vuelve a publicar.

| Fichero | Para qué |
|---|---|
| `compose/docker-compose.yaml` | `forge-api` y `forge-worker` en el servidor (labels de Traefik, redes `proxy` y `postgres`). Generado |
| `compose/.env` | Parámetros que hay que rellenar en el servidor (plantilla vacía). Generado |
| `db/create.sql` | Alta de la BD `forge` y su usuario |
| `keycloak/forge-clients.json` | Clientes `forge-web`, `forge-cli`, `forge-api` y roles de Forge, para importarlos en el realm existente |
| `keycloak/dev/forge-dev-realm.json` | Realm `forge-dev` que el AppHost importa en el Keycloak local (mismos clientes + usuarios de prueba) |

## Alta inicial (una vez)

1. **Postgres.** Comprobar la versión (`SELECT version();`): Forge necesita **≥ 15**. Crear la BD y el usuario como superusuario:
   ```
   psql -v forge_password="'<contraseña>'" -f deploy/db/create.sql
   ```
   Comprobar que las copias diarias incluyen la BD `forge` (D127).
2. **Keycloak.** En el realm donde están las personas de Hiberus: *Realm settings › Action › Partial import* con `keycloak/forge-clients.json` (si un recurso ya existe, se omite). Comprobar en *Clients* que:
   - `forge-web` tiene como *Valid redirect URIs* `https://forge.devhi.com.es/*`;
   - `forge-cli` tiene activado *OAuth 2.0 Device Authorization Grant*;
   - `forge-web` y `forge-cli` llevan el mapper `audience forge-api`.

   Dar a cada persona el rol de cliente `forge-api › forge-user` (y `forge-manager` a quien gestione). Lo más cómodo es un grupo `forge` con esos roles. Sin ningún rol, la API responde 403.
3. **Harbor.** Las imágenes van al proyecto `hiberus`, en el repositorio `forge/…` (`registry.devhi.com.es/hiberus/forge/server`). Si el proyecto no existe, crearlo; después, una cuenta robot con permiso de *push* en él. En GitHub (*Settings › Secrets and variables › Actions*) añadir `REGISTRY_USERNAME` y `REGISTRY_PASSWORD` con sus credenciales.
4. **Servidor.** Copiar `compose/docker-compose.yaml` y `compose/.env` a la carpeta de despliegue y rellenar el `.env` (nunca se commitea relleno):
   - `DATABASE_URL` (host del Postgres en la red Docker `postgres`) y `KEYCLOAK_ISSUER` (`https://<keycloak>/realms/<realm>`). Si el contenedor no llega a la URL pública de Keycloak, `KEYCLOAK_JWKS_URL` con la URL interna; si no, vacío;
   - `OTEL_ENDPOINT`: URL base OTLP/HTTP del stack de observabilidad (`https://otel.devhi.com.es`, sin `/v1/traces`: el SDK añade la ruta de cada señal) y `OTEL_HEADERS` con la autenticación que pida (`Authorization=Basic …`, formato `clave=valor,clave2=valor2`). Vacío = sin telemetría;
   - Traefik: el entrypoint y el certresolver por defecto son `websecure` y `letsencrypt`; si son otros, definir `TRAEFIK_ENTRYPOINT` y `TRAEFIK_CERTRESOLVER` en el `.env`. Las redes externas se llaman `proxy` y `postgres`; si el servidor usa otros nombres, cambiar `NETWORKS` en `apphost/apphost.mts` y `make publish`.
5. **Primera versión.** Etiquetar y empujar: `git tag server-v0.1.0 && git push origin server-v0.1.0`. El workflow `server-release` publica `registry.devhi.com.es/hiberus/forge/server:0.1.0` y `:latest`. Arrancar (`docker compose up -d`) o esperar al automatismo.
6. **Comprobar.** `curl https://forge.devhi.com.es/healthz` → `{"status":"ok"}`. Los logs de `forge-api` muestran `migrations applied` y `forge-api listening`, y los de `forge-worker`, `forge-worker started`. En Grafana: trazas de `forge-api` en Tempo (`service.namespace=forge`), logs en Loki y métricas en Prometheus. Si falta la configuración, el contenedor sale con código 1 y un log `fatal` que dice qué variable falla.

## Versiones nuevas

`git tag server-vX.Y.Z && git push origin server-vX.Y.Z`. El workflow pasa lint y tests y ejecuta `aspire do push` (construye `server/Dockerfile` y publica `:X.Y.Z` y `:latest`), y el automatismo del servidor la trae. Si el AppHost cambió el compose, copiar también el `docker-compose.yaml` nuevo (y las variables nuevas del `.env`) al servidor. `forge-api` aplica las migraciones al arrancar; `forge-worker` espera a que estén.

**Volver atrás** (D125): fijar `FORGE_TAG=<versión anterior>` en el `.env` y `docker compose up -d`. Las migraciones son compatibles con la versión anterior, así que la BD no se toca.

## Restaurar una copia (D127)

Solo si la BD se ha perdido o corrompido: volver a una imagen anterior no lo requiere.

1. Parar `forge-worker` y `forge-api`.
2. Restaurar la BD `forge` desde la última copia diaria (RPO 24 h).
3. Arrancar una imagen de la fecha de la copia o posterior: aplica las migraciones que falten.
4. Pedir relectura a todos los dispositivos desde el día de la copia (`/admin/resync-requests`, P1.4a). Lo que el harness ya no conserve se pierde; VS Code no es recuperable.
5. La reconciliación `[Forge]` (D70) adopta las entradas de Redmine creadas después de la copia.
6. Si el anillo de claves de cifrado no es el de la copia, cada persona vuelve a guardar su clave de Redmine.

**Prueba trimestral**: restaurar la última copia en una BD aparte (`forge_restore_test`), arrancar `forge-api` contra ella en local y comprobar `GET /healthz` y una consulta de recuento. Anotar fecha y resultado en `docs/progress.md`.

## Entorno local

`make dev` (`aspire run`, D129) levanta con Aspire Postgres 15 (volumen persistente) y Keycloak (https://localhost:8180, realm `forge-dev` importado) en contenedores, y arranca la API (http://localhost:3000) y el worker con recarga. La consola muestra la URL del **dashboard** de Aspire: recursos, logs de consola, logs estructurados, trazas y métricas. Desde la terminal: `aspire otel traces forge-api`, `aspire otel logs forge-worker`, `aspire logs forge-api`, `aspire describe`. Ctrl+C lo para todo (`aspire start`/`aspire stop` para dejarlo en segundo plano).

Requisitos: Docker, la CLI de Aspire 17 (`curl -sSL https://aspire.dev/install.sh | bash`) y `make install` (incluye `aspire restore`, que genera el SDK del AppHost). La contraseña de admin de Keycloak la genera Aspire (se ve en el dashboard, recurso `keycloak`).

Los usuarios de prueba del realm `forge-dev` tienen la contraseña `forge`: `ana` (forge-user), `marta` (forge-user + forge-manager) y `sinrol` (sin roles: 403). Para obtener un token con curl, solo en local (`-k`: certificado de desarrollo de Aspire):

```
curl -sk -d grant_type=password -d client_id=forge-dev-tests -d username=ana -d password=forge \
  https://localhost:8180/realms/forge-dev/protocol/openid-connect/token
```

**Probar la publicación sin Harbor** (opcional): `docker run -d --rm -p 5055:5000 registry:2` y `FORGE_REGISTRY=localhost:5055 FORGE_IMAGE_TAG=prueba aspire do push` con los parámetros en el entorno (`Parameters__database-url=x`, etc., ver `.github/workflows/server-release.yml`).
