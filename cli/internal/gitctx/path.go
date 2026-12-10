package gitctx

import (
	"regexp"
	"strings"
)

// Convenciones de ruta del contrato (context.pathKind).
const (
	PathPosix   = "posix"
	PathWindows = "windows"
	PathWSL     = "wsl"
)

var (
	windowsDrive = regexp.MustCompile(`^[A-Za-z]:[\\/]`)
	wslUNC       = regexp.MustCompile(`(?i)^//wsl(?:\$|\.localhost)/[^/]+`)
	wslMount     = regexp.MustCompile(`^/mnt/[a-z]/`)
	// Carpeta personal en cualquier convención: se sustituye por ~ y así nunca
	// sale el nombre de usuario (04 § ACL de harnesses).
	userHome = regexp.MustCompile(`(?i)^(?:[a-z]:|/mnt/[a-z])?/(?:users|home)/[^/]+(?:/|$)|^/root(?:/|$)`)
)

// NormalizePath deja una ruta como la pide el contrato: relativa al home (~),
// separador /, sin nombre de usuario; kind dice su convención de origen:
// windows (C:\…, \\servidor\…, \\wsl$\…), wsl (/mnt/c/…, una unidad de
// Windows vista desde WSL) o posix. home es el home de quien ejecuta el CLI,
// en la convención del SO (vacío si no se conoce).
func NormalizePath(raw, home string) (path, kind string) {
	if raw == "" {
		return "", ""
	}
	kind = PathPosix
	switch {
	case windowsDrive.MatchString(raw) || strings.HasPrefix(raw, `\\`):
		kind = PathWindows
	case wslMount.MatchString(raw):
		kind = PathWSL
	}
	p := slashes(raw, kind)
	// Una ruta de una distro vista desde Windows: \\wsl$\Ubuntu\home\… → /home/…
	if loc := wslUNC.FindStringIndex(p); loc != nil {
		p = p[loc[1]:]
		if p == "" {
			p = "/"
		}
	}
	if h := slashes(home, kind); h != "" && h != "/" && hasPathPrefix(p, h, kind == PathWindows) {
		return "~" + p[len(h):], kind
	}
	if loc := userHome.FindStringIndex(p); loc != nil {
		rest := p[loc[1]:]
		if rest == "" {
			return "~", kind
		}
		return "~/" + rest, kind
	}
	return p, kind
}

func slashes(p, kind string) string {
	if kind == PathWindows || strings.Contains(p, `\`) {
		p = strings.ReplaceAll(p, `\`, "/")
	}
	if len(p) > 1 {
		p = strings.TrimRight(p, "/")
	}
	return p
}

func hasPathPrefix(p, prefix string, fold bool) bool {
	if len(p) < len(prefix) {
		return false
	}
	head := p[:len(prefix)]
	if fold && !strings.EqualFold(head, prefix) || !fold && head != prefix {
		return false
	}
	return len(p) == len(prefix) || p[len(prefix)] == '/'
}
