#!/usr/bin/env bash
# Instala las cuatro herramientas de terminal, con las versiones de la batería, donde las dejan sus instaladores: Forge
# las busca ahí cuando el daemon no ve el PATH de la persona. En la CI las deja además en el PATH. Linux, macOS y Windows
# (Git Bash).
set -euo pipefail
CLAUDE="${CLAUDE:-2.1.345}" CODEX="${CODEX:-0.169.0}" COPILOT="${COPILOT:-1.0.124}" OPENCODE="${OPENCODE:-2.5.0}"
case "$(uname -s)" in
  Linux) prefix="$HOME/.npm-global" bin="$HOME/.npm-global/bin" asset=opencode-linux-x64.tar.gz ;;
  Darwin) prefix="$HOME/.npm-global" bin="$HOME/.npm-global/bin" asset=opencode-darwin-$([ "$(uname -m)" = arm64 ] && echo arm64 || echo x64).zip ;;
  *) prefix="$(cygpath -m "$APPDATA")/npm" bin="$prefix" asset=opencode-windows-x64.zip ;;
esac
mkdir -p "$prefix" "$HOME/.opencode/bin"
npm config set prefix "$prefix"
npm i -g --silent "@anthropic-ai/claude-code@$CLAUDE" "@openai/codex@$CODEX" "@github/copilot@$COPILOT"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp" && curl -fsSLO "https://opencode.ai/files/bin/$OPENCODE/$asset"
case "$asset" in *windows*) python -m zipfile -e "$asset" . ;; *.zip) unzip -q "$asset" ;; *) tar xzf "$asset" ;; esac
cp "$(find . -type f \( -name opencode -o -name opencode.exe \) | head -1)" "$HOME/.opencode/bin/"
if [ -n "${GITHUB_PATH:-}" ]; then
  for d in "$bin" "$HOME/.opencode/bin"; do
    if command -v cygpath >/dev/null; then cygpath -w "$d"; else echo "$d"; fi >> "$GITHUB_PATH"
  done
fi
