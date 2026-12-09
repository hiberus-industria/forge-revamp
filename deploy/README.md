# Despliegue de Forge

Forge se añade a la infraestructura que ya existe en el servidor Hetzner del área: Postgres, Keycloak, Traefik y el registro Harbor (`registry.devhi.com.es`). Decisiones: D8, D125, D126, D127. Contexto: `docs/architecture/10-cross-cutting.md` § Despliegue.

| Fichero | Para qué |
|---|---|
| `docker-compose.yml` | `forge-api` y `forge-worker` en el servidor (labels de Traefik) |
| `forge.env.example` | Variables; se copia a `forge.env` junto al compose (no se versiona) |
| `db/create.sql` | Alta de la BD `forge` y su usuario |
| `keycloak/forge-clients.json` | Clientes `forge-web`, `forge-cli`, `forge-api` y roles de Forge, para importarlos en el realm existente |
| `keycloak/dev/forge-dev-realm.json` | Realm `forge-dev` para `make dev` (mismos clientes + usuarios de prueba) |
| `docker-compose.dev.yml` | Postgres + Keycloak en local |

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
3. **Harbor.** Crear el proyecto `forge` y una cuenta robot con permiso de *push*. En GitHub (*Settings › Secrets and variables › Actions*) añadir `REGISTRY_USERNAME` y `REGISTRY_PASSWORD` con sus credenciales.
4. **Servidor.** Copiar `docker-compose.yml` y `forge.env.example` → `forge.env` a la carpeta de despliegue y rellenar:
   - `DATABASE_URL` (host del Postgres en la red Docker), `KEYCLOAK_ISSUER` (`https://<keycloak>/realms/<realm>`). Si el contenedor no llega a la URL pública de Keycloak, añadir `KEYCLOAK_JWKS_URL` con la URL interna;
   - si los nombres del servidor no coinciden con los valores por defecto, definir en el entorno del compose `PROXY_NETWORK` (red de Traefik, por defecto `proxy`), `DB_NETWORK` (red del Postgres, por defecto `postgres`), `TRAEFIK_ENTRYPOINT` (`websecure`) y `TRAEFIK_CERTRESOLVER` (`letsencrypt`).
5. **Primera versión.** Etiquetar y empujar: `git tag server-v0.1.0 && git push origin server-v0.1.0`. El workflow `server-release` publica `registry.devhi.com.es/forge/server:0.1.0` y `:latest`. Arrancar (`docker compose up -d`) o esperar al automatismo.
6. **Comprobar.** `curl https://forge.devhi.com.es/healthz` → `{"status":"ok"}`. Los logs de `forge-api` muestran `migrations applied` y `forge-api listening`, y los de `forge-worker`, `forge-worker started`.

## Versiones nuevas

`git tag server-vX.Y.Z && git push origin server-vX.Y.Z`. El workflow pasa lint y tests, construye y publica la imagen, y el automatismo del servidor la trae. `forge-api` aplica las migraciones al arrancar; `forge-worker` espera a que estén.

**Volver atrás** (D125): fijar `FORGE_TAG=<versión anterior>` en el entorno del compose y `docker compose up -d`. Las migraciones son compatibles con la versión anterior, así que la BD no se toca.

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

`make dev` levanta Postgres (puerto 5433) y Keycloak (http://localhost:8180, admin/admin) y arranca la API (http://localhost:3000) y el worker con recarga. Los usuarios de prueba del realm `forge-dev` tienen la contraseña `forge`: `ana` (forge-user), `marta` (forge-user + forge-manager) y `sinrol` (sin roles: 403). Para obtener un token con curl, solo en local:

```
curl -s -d grant_type=password -d client_id=forge-dev-tests -d username=ana -d password=forge \
  http://localhost:8180/realms/forge-dev/protocol/openid-connect/token
```

`make dev-down` lo para (los datos de Postgres quedan en el volumen `forge-dev_postgres`).
