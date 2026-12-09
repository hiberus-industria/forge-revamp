-- Alta de la base de datos de Forge en el Postgres existente (una vez, como superusuario).
--   psql -v forge_password="'…'" -f deploy/db/create.sql
-- Forge necesita Postgres ≥ 15 (UNIQUE NULLS NOT DISTINCT). forge-api lo comprueba al arrancar.
SELECT version();

CREATE ROLE forge LOGIN PASSWORD :forge_password;
CREATE DATABASE forge OWNER forge ENCODING 'UTF8' TEMPLATE template0;
-- Los esquemas (shared, identity, …, pgboss) los crean las migraciones y pg-boss con el usuario forge.
