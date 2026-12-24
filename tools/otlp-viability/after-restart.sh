#!/bin/bash -l
# ¿Sigue activada la telemetría tras reiniciar el equipo? En Linux y WSL, con lo que deja
# TestActivationEndToEnd (cli/internal/update) con FORGE_ACTIVATION_KEEP=1. Se lanza después de reiniciar, en una
# sesión de login nueva:
#
#   sudo -iu <persona> bash -l after-restart.sh          (Linux)
#   wsl --shutdown; wsl -- bash -l after-restart.sh      (WSL)
#
# Comprueba que ese shell tiene la variable de Copilot CLI, que el puerto atiende sin que nadie ejecute forge y que
# un mensaje de Copilot CLI y otro de Claude Code llegan a Forge. Sin cuentas: contra el modelo simulado.
set -euo pipefail
out="$HOME/forge/telemetry/copilot-cli.jsonl"
fail() { echo "❌ $*" >&2; exit 1; }

[ "${COPILOT_OTEL_FILE_EXPORTER_PATH:-}" = "$out" ] || fail "COPILOT_OTEL_FILE_EXPORTER_PATH = «${COPILOT_OTEL_FILE_EXPORTER_PATH:-}»"
echo "✅ un shell de login nuevo tiene la variable de Copilot CLI"

port=$(sed -nE 's/^port *= *([0-9]+)/\1/p' "$HOME/forge/config.toml")
port=${port:-47318}
attends() { curl -sf -m 3 "http://127.0.0.1:$port/healthz" | grep -q "$(cat "$HOME/forge/state/id")"; }
for _ in $(seq 40); do attends && break; sleep .5; done
attends || fail "el puerto $port no atiende"
echo "✅ el puerto $port atiende"

model=$((20000 + RANDOM % 10000))
calls=$(mktemp)
python3 "$(dirname "$0")/model.py" "$model" "$calls" &
trap 'kill %1; rm -f "$calls"' EXIT
sleep 2
export PATH="$HOME/.npm-global/bin:$PATH" COPILOT_PROVIDER_BASE_URL="http://127.0.0.1:$model/v1" COPILOT_PROVIDER_API_KEY=k COPILOT_MODEL=gpt-5.4 COPILOT_OFFLINE=true
export ANTHROPIC_BASE_URL="http://127.0.0.1:$model" ANTHROPIC_API_KEY=k DISABLE_AUTOUPDATER=1
mkdir -p "$HOME/project" && cd "$HOME/project"
sessions() { cat "$HOME"/forge/telemetry/*.jsonl 2>/dev/null | grep -c "$1" || true; }
was=$(sessions '"api_request"')
before=$(stat -c %s "$out" 2>/dev/null || echo 0)
copilot -p "Responde solo: 1" --allow-all-tools -s --no-auto-update >/dev/null
[ "$(stat -c %s "$out")" -gt "$before" ] || fail "Copilot CLI no ha escrito en $out"
echo "✅ Copilot CLI escribe en el fichero de Forge"
claude -p --model haiku "Responde solo: 1" >/dev/null
for _ in $(seq 40); do [ "$(sessions '"api_request"')" -gt "$was" ] && break; sleep .5; done
[ "$(sessions '"api_request"')" -gt "$was" ] || fail "el mensaje de Claude Code no está en el diario"
echo "✅ el mensaje de Claude Code está en el diario"
