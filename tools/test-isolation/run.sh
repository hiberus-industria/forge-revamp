#!/usr/bin/env bash
# Ejecuta cada test de integración del servidor solo (`vitest run <fichero>:<línea>`) y lista los
# que fallan: un test que solo pasa junto a otros depende de su orden (10 § Testing).
#
# Uso: tools/test-isolation/run.sh [filtro de ficheros] (por defecto, test/integration)
# Variables: JOBS (ejecuciones a la vez, por defecto 4). Todas comparten un Postgres que el script
# arranca (FORGE_TEST_POSTGRES_URL); cada una migra su propia plantilla en él.
set -euo pipefail
cd "$(dirname "$0")/../../server"
filter=${1:-test/integration}
jobs=${JOBS:-4}
out=$(mktemp -d)
pg=""
cleanup() {
  rm -rf "$out"
  [[ -n "$pg" ]] && docker rm -f "$pg" >/dev/null
}
trap cleanup EXIT

# El mismo Postgres que arranca global-setup.ts, una sola vez para todas las ejecuciones.
pg=$(docker run -d --rm -e POSTGRES_PASSWORD=test -p 127.0.0.1::5432 \
  --tmpfs /var/lib/postgresql/data postgres:15-alpine \
  -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=500)
port=$(docker port "$pg" 5432/tcp | head -1 | sed 's/.*://')
export FORGE_TEST_POSTGRES_URL="postgres://postgres:test@127.0.0.1:$port/postgres"
for _ in $(seq 1 60); do
  docker exec "$pg" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break
  sleep 1
done

npx vitest list "$filter" --json 2>/dev/null \
  | node -e '
      const tests = JSON.parse(require("fs").readFileSync(0, "utf8"));
      const seen = new Set();
      for (const t of tests) {
        const id = `${require("path").relative(process.cwd(), t.file)}:${t.location.line}`;
        if (!seen.has(id)) { seen.add(id); console.log(id); }
      }' >"$out/ids"
total=$(wc -l <"$out/ids")
echo "Tests a ejecutar solos: $total (de $jobs en $jobs)"

run_one() {
  local id=$1 out=$2 log
  log="$out/$(echo "$id" | tr '/:' '__').log"
  if npx vitest run "$id" --reporter=dot >"$log" 2>&1; then
    echo "ok   $id"
  else
    echo "FAIL $id" | tee -a "$out/failed"
    # Motivo: las líneas de error del log de esa ejecución.
    grep -E "Error|×|expected|Timed out|No test" "$log" | head -5 | sed 's/^/     /' >&2
  fi
}
export -f run_one
xargs -P "$jobs" -I{} bash -c 'run_one "$@"' _ {} "$out" <"$out/ids"

if [[ -s "$out/failed" ]]; then
  echo
  echo "Fallan solos: $(wc -l <"$out/failed") de $total"
  sort "$out/failed"
  exit 1
fi
echo "Todos pasan solos ($total)."
