#!/usr/bin/env bash
# Ejecuta cada test de integración del servidor solo (`vitest run <fichero>:<línea>`) y lista los
# que fallan: un test que solo pasa junto a otros depende de su orden (10 § Testing).
#
# Uso: tools/test-isolation/run.sh [filtro de ficheros] (por defecto, test/integration)
# Variables: JOBS (ejecuciones a la vez, por defecto 4).
set -euo pipefail
cd "$(dirname "$0")/../../server"
filter=${1:-test/integration}
jobs=${JOBS:-4}
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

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
