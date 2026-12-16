#!/usr/bin/env bash
# Comprueba que cada parámetro del AppHost (`builder.addParameter("…")`) tiene su variable
# `Parameters__<nombre>` en el job de imagen de server-release.yml: `aspire do push` los resuelve
# todos aunque no los use, y uno que falte rompe el release al etiquetar (issue #3).
set -euo pipefail
cd "$(dirname "$0")/../.."
apphost=apphost/apphost.mts
workflow=.github/workflows/server-release.yml

params=$(grep -oE 'addParameter\("[a-z0-9-]+"' "$apphost" | sed -E 's/.*\("//; s/"$//' | sort -u)
if [[ -z "$params" ]]; then
  echo "No se encontró ningún addParameter en $apphost: ¿cambió la forma de declararlos?" >&2
  exit 1
fi
missing=0
for p in $params; do
  if ! grep -qE "^\s+Parameters__${p}:" "$workflow"; then
    echo "Falta Parameters__${p} en el env del job de imagen de $workflow" >&2
    missing=1
  fi
done
[[ $missing -eq 0 ]] && echo "Parámetros del AppHost en $workflow: $(echo "$params" | wc -l) de $(echo "$params" | wc -l)."
exit $missing
