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
	// /var/home es donde lo tienen las distros de Fedora con el sistema en solo lectura.
	userHome = regexp.MustCompile(`(?i)^(?:[a-z]:|/mnt/[a-z])?/(?:users|home)/[^/]+(?:/|$)|^/var/home/[^/]+(?:/|$)|^/root(?:/|$)`)
	// Las mismas raíces en el nombre de una carpeta, con guiones en lugar de lo que no es
	// letra ni cifra: -home-ana, -var-home-ana, C--Users-ana, -mnt-c-Users-ana,
	// --wsl--Ubuntu-home-ana. /root no está: no lleva el nombre de nadie.
	dashedUserHome = regexp.MustCompile(`(?i)^(?:(?:----)?[a-z]-|-mnt-[a-z]|-var|--wsl-(?:localhost)?-.+)?-(?:users|home)-.`)
	notAlnum       = regexp.MustCompile(`[^A-Za-z0-9]`)
)

// NormalizePath deja una ruta como la pide el contrato: relativa al home (~),
// separador /, sin nombre de usuario; kind dice su convención de origen:
// windows (C:\…, \\servidor\…, \\wsl$\…), wsl (/mnt/c/…, una unidad de
// Windows vista desde WSL) o posix. home es el home de quien ejecuta el CLI,
// en la convención del SO (vacío si no se conoce).
func NormalizePath(raw, home string) (path, kind string) {
	raw = shortWindows(raw)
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
	h, fold := slashes(home, kind), kind == PathWindows
	if h == "/" {
		h = ""
	}
	if h != "" && hasPathPrefix(p, h, fold) {
		p = "~" + p[len(h):]
	} else if loc := userHome.FindStringIndex(p); loc != nil {
		p = strings.TrimSuffix("~/"+p[loc[1]:], "/")
	}
	return hideDashedHome(p, h, fold), kind
}

// shortWindows quita a una ruta de Windows el prefijo de las rutas largas: \\?\C:\… es
// C:\…, y \\?\UNC\servidor\… es \\servidor\….
func shortWindows(p string) string {
	if rest, ok := strings.CutPrefix(p, `\\?\UNC\`); ok {
		return `\\` + rest
	}
	return strings.TrimPrefix(p, `\\?\`)
}

// hideDashedHome cambia por ~ el home que va en el nombre de una carpeta: Claude Code
// llama a las suyas con la ruta de trabajo en guiones (/tmp/claude-1000/-home-ana-dev-repo/…).
// Del propio (home, vacío si no se conoce) se conserva lo que sigue. Con cualquier otro se
// cambia el nombre entero: el guion no dice dónde acaba el usuario (-mnt-c-Users-ana-perez-dev),
// y en WSL el de Windows no tiene por qué llamarse igual.
func hideDashedHome(p, home string, fold bool) string {
	own := notAlnum.ReplaceAllString(home, "-")
	parts := strings.Split(p, "/")
	for i, s := range parts {
		switch {
		case own != "" && hasPrefix(s, own, fold) && (len(s) == len(own) || s[len(own)] == '-'):
			parts[i] = "~" + s[len(own):]
		case dashedUserHome.MatchString(s):
			parts[i] = "~"
		}
	}
	return strings.Join(parts, "/")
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
	return hasPrefix(p, prefix, fold) && (len(p) == len(prefix) || p[len(prefix)] == '/')
}

func hasPrefix(s, prefix string, fold bool) bool {
	if len(s) < len(prefix) {
		return false
	}
	head := s[:len(prefix)]
	return head == prefix || fold && strings.EqualFold(head, prefix)
}
