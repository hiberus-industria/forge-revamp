package copilotvscode

import (
	"net/url"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/collect"
)

// LocalPath traduce la URI de la carpeta de un workspace de VS Code a una
// ruta de este equipo:
//
//   - file:///home/u/repo → /home/u/repo; file:///c%3A/Users/u/repo →
//     C:\Users\u\repo en Windows y /mnt/c/Users/u/repo en WSL.
//   - vscode-remote://wsl+<distro>/home/u/repo (el + puede venir como %2B) →
//     /home/u/repo solo en esa misma distro (WSL_DISTRO_NAME).
//   - Cualquier otra (ssh-remote, dev-container, otra distro) → "": el uso
//     ocurre fuera de este dispositivo (D76).
func LocalPath(env collect.Env, uri string) string {
	scheme, rest, ok := strings.Cut(uri, "://")
	if !ok {
		return ""
	}
	authority, p, _ := strings.Cut(rest, "/")
	path, err := url.PathUnescape("/" + p)
	if err != nil {
		return ""
	}
	host, err := url.PathUnescape(authority)
	if err != nil {
		return ""
	}
	switch strings.ToLower(scheme) {
	case "file":
		if host != "" {
			return "" // UNC u otro host
		}
		return filePath(env, path)
	case "vscode-remote":
		kind, distro, _ := strings.Cut(host, "+")
		if !strings.EqualFold(kind, "wsl") || env.GOOS != "linux" ||
			!strings.EqualFold(distro, env.Env("WSL_DISTRO_NAME")) {
			return ""
		}
		return path
	}
	return ""
}

// filePath pasa la ruta de una URI file:// a ruta local.
func filePath(env collect.Env, p string) string {
	drive := len(p) >= 3 && p[0] == '/' && p[2] == ':' && isLetter(p[1])
	switch {
	case drive && env.GOOS == "windows":
		return strings.ToUpper(p[1:2]) + ":" + strings.ReplaceAll(p[3:], "/", `\`)
	case drive && env.Env("WSL_DISTRO_NAME") != "":
		return "/mnt/" + strings.ToLower(p[1:2]) + p[3:]
	case drive:
		return ""
	}
	return p
}

func isLetter(b byte) bool { return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') }
