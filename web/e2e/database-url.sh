#!/usr/bin/env bash
# URL de la BD `forge` del Postgres que levanta `make dev` (Aspire), para sembrar el e2e.
set -euo pipefail
container="$(docker ps --filter 'name=^postgres-' --format '{{.Names}}' | head -n1)"
[ -n "$container" ] || { echo "No hay ningún contenedor postgres-*: ¿está make dev en marcha?" >&2; exit 1; }
port="$(docker port "$container" 5432/tcp | head -n1 | sed 's/.*://')"
password="$(docker exec "$container" printenv POSTGRES_PASSWORD)"
printf 'postgresql://postgres:%s@127.0.0.1:%s/forge\n' "$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$password")" "$port"
