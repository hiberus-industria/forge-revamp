#!/usr/bin/env bash
# Prepara una distro Ubuntu de WSL recién instalada y lanza la batería como usuario normal.
# Lo de cli/ llega ya compilado, porque el Go de Ubuntu es anterior al que pide: el traductor en $FORGE_TRANSLATE y, con
# FORGE_RECEIVER, el binario de Forge en $FORGE_BIN. Con FORGE_ACTIVATION_BIN, en lugar de la batería lanza
# TestActivationEndToEnd (cli/internal/update), que está compilado en esa carpeta (update.test), y deja Forge instalado
# para after-restart.sh.
set -euo pipefail
echo "PID 1: $(ps -p 1 -o comm=) · $(grep -A1 '^\[boot\]' /etc/wsl.conf 2>/dev/null | tr '\n' ' ') · $(uname -r)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq golang-go python3 git curl ca-certificates dbus-user-session >/dev/null
curl -fsSL https://nodejs.org/dist/v22.21.0/node-v22.21.0-linux-x64.tar.gz | tar xz -C /usr/local --strip-components=1
export PATH=/usr/local/bin:$PATH
npm i -g --silent "@anthropic-ai/claude-code@$CLAUDE" "@openai/codex@$CODEX" "@github/copilot@$COPILOT"
mkdir -p /opt/oc && curl -fsSL "https://opencode.ai/files/bin/$OPENCODE/opencode-linux-x64.tar.gz" | tar xz -C /opt/oc
ln -sf "$(find /opt/oc -type f -name opencode | head -1)" /usr/local/bin/opencode
useradd -m -s /bin/bash probe
if [ -z "${FORGE_HELD:-}" ]; then loginctl enable-linger probe && sleep 3; fi
cp -r "$(dirname "$0")" /home/probe/suite && chown -R probe /home/probe/suite
if [ -n "${FORGE_ACTIVATION_BIN:-}" ]; then
  cp -r "$FORGE_ACTIVATION_BIN" /home/probe/activation && chown -R probe /home/probe/activation && chmod -R u+rwx /home/probe/activation
  runtime="/run/user/$(id -u probe)"
  cd /home/probe && exec sudo -u probe env HOME=/home/probe PATH=/usr/local/bin:/usr/bin:/bin $([ -d "$runtime" ] && echo "XDG_RUNTIME_DIR=$runtime") \
    FORGE_ACTIVATION_E2E=/home/probe/suite FORGE_ACTIVATION_BIN=/home/probe/activation FORGE_ACTIVATION_KEEP=1 activation/update.test -test.v -test.run TestActivationEndToEnd -test.timeout 20m
fi
install -o probe -m 755 "$FORGE_TRANSLATE" /home/probe/translate-bin
if [ -n "${FORGE_RECEIVER:-}" ]; then install -o probe -m 755 "$FORGE_BIN" /home/probe/forge-bin; fi
cd /home/probe && sudo -u probe env HOME=/home/probe FORGE_HELD="${FORGE_HELD:-}" FORGE_RECEIVER="${FORGE_RECEIVER:-}" FORGE_BIN=/home/probe/forge-bin FORGE_TRANSLATE=/home/probe/translate-bin XDG_RUNTIME_DIR="/run/user/$(id -u probe)" PATH=/usr/local/bin:/usr/bin:/bin python3 suite/suite.py
