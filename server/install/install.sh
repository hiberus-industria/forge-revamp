#!/usr/bin/env bash
# Instalador de Forge para macOS, Linux y WSL (08-cli § Instalación en un comando):
#
#   curl -fsSL https://forge.devhi.com.es/install.sh | bash
#
# Descarga el CLI del servidor de Forge, comprueba su SHA-256 frente a checksums.txt (D132; la
# firma la verifican el servidor antes de servirlo, D134, y `forge update`), lo instala en
# ~/.local/bin y ejecuta `forge setup`. No necesita permisos de administrador.
#
# Variables opcionales:
#   FORGE_VERSION      versión concreta (X.Y.Z); por defecto, la última publicada
#   FORGE_INSTALL_DIR  carpeta de instalación; por defecto, ~/.local/bin
#   FORGE_URL          servidor de Forge; por defecto, https://forge.devhi.com.es
set -euo pipefail

DEFAULT_URL="https://forge.devhi.com.es"
CHOSEN_URL="${FORGE_URL:-}" # vacío: la persona no ha elegido servidor
CHOSEN_URL="${CHOSEN_URL%/}"
FORGE_URL="${FORGE_URL:-$DEFAULT_URL}"
FORGE_URL="${FORGE_URL%/}"
INSTALL_DIR="${FORGE_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "forge: $*" >&2
  exit 1
}

# Sistema y arquitectura (WSL es Linux).
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "sistema no soportado: $(uname -s). En Windows, usa install.ps1 desde PowerShell." ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "arquitectura no soportada: $(uname -m)" ;;
esac
# Rosetta: un shell x86_64 en un Mac con Apple Silicon instala el binario nativo.
if [ "$os" = darwin ] && [ "$arch" = amd64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi

command -v curl >/dev/null 2>&1 || fail "hace falta curl"
command -v tar >/dev/null 2>&1 || fail "hace falta tar"
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  fail "hace falta sha256sum o shasum"
fi

fetch() { curl -fsSL --proto '=https' --tlsv1.2 "$@"; }
if [ "${FORGE_URL#https://}" = "$FORGE_URL" ]; then
  # Solo para probar contra un servidor local (http://localhost:3000).
  fetch() { curl -fsSL "$@"; }
fi

version="${FORGE_VERSION:-}"
if [ -z "$version" ]; then
  versions="$(fetch "$FORGE_URL/v1/cli/versions")" || fail "no se pudo consultar la última versión en $FORGE_URL"
  version="$(printf '%s' "$versions" | sed -n 's/.*"latest"[[:space:]]*:[[:space:]]*"\([0-9.]*\)".*/\1/p')"
fi
version="${version#v}"
printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail "versión no válida: '$version'"

archive="forge_${version}_${os}_${arch}.tar.gz"
base="$FORGE_URL/downloads/$version"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Descargando Forge $version ($os/$arch)…"
fetch -o "$tmp/checksums.txt" "$base/checksums.txt" || fail "no se pudo descargar checksums.txt"
fetch -o "$tmp/$archive" "$base/$archive" || fail "no se pudo descargar $archive"

expected="$(awk -v f="$archive" '$2 == f || $2 == "*" f { print $1 }' "$tmp/checksums.txt")"
[ -n "$expected" ] || fail "$archive no aparece en checksums.txt"
actual="$(sha256 "$tmp/$archive")"
[ "$expected" = "$actual" ] || fail "el SHA-256 de $archive no coincide: no se instala nada"

tar -xzf "$tmp/$archive" -C "$tmp" forge || fail "el archivo no contiene forge"
chmod 0755 "$tmp/forge"
mkdir -p "$INSTALL_DIR"
bin="$INSTALL_DIR/forge"

if [ -x "$bin" ] && "$bin" version >/dev/null 2>&1; then
  # Ya instalado: `forge update` (verifica la firma, reinicia el daemon y no deja procesos con
  # el binario anterior).
  echo "Forge ya está instalado en $bin: actualizando…"
  FORGE_SERVER_URL="$FORGE_URL" "$bin" update || fail "no se pudo actualizar; prueba «forge doctor»"
else
  # En la misma carpeta y con rename: nunca queda un binario a medias.
  cp "$tmp/forge" "$bin.new"
  mv -f "$bin.new" "$bin"
  echo "✓ Forge $version instalado en $bin"
fi

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo
    echo "Aviso: $INSTALL_DIR no está en tu PATH. Añádelo a tu shell, por ejemplo:"
    echo "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.bashrc   # o ~/.zshrc en macOS"
    echo
    ;;
esac

# Solo si la persona dio FORGE_URL: setup lo guarda en ~/forge/config.toml, de donde lo leen el
# daemon y los demás comandos (no heredan esta variable). Sin FORGE_URL se queda el que hubiera.
if [ -n "$CHOSEN_URL" ]; then
  export FORGE_SERVER_URL="$CHOSEN_URL"
fi

# Con `curl | bash` la entrada es el propio script: setup pregunta por la terminal.
if [ -t 0 ]; then
  exec "$bin" setup
elif { exec 3</dev/tty; } 2>/dev/null; then
  exec 3<&-
  exec "$bin" setup </dev/tty
else
  echo "Sin terminal: termina la instalación con «${CHOSEN_URL:+FORGE_SERVER_URL=$CHOSEN_URL }forge setup»."
fi
