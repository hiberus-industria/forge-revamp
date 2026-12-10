package gitctx

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"
)

// ErrUnsupportedRemote indica una URL de remoto que no se sabe convertir a
// host/owner/name (p. ej. una ruta local).
var ErrUnsupportedRemote = errors.New("unsupported git remote url")

// HostResolver traduce un alias de host SSH al host real.
type HostResolver func(ctx context.Context, alias string) string

// scpLike: [user@]host:path, sin "://" (sintaxis corta de SSH de git).
var scpLike = regexp.MustCompile(`^(?:[^@/]+@)?([^:/]+):(.+)$`)

// CanonicalRepo convierte la URL de origin en host/owner/name, en minúsculas
// y sin .git. Las URL SSH pasan el host por resolve, para que
// git@github-trabajo:org/repo dé github.com/org/repo (D66). Las credenciales y
// el puerto de la URL nunca se conservan.
func CanonicalRepo(ctx context.Context, remote string, resolve HostResolver) (string, error) {
	remote = strings.TrimSpace(remote)
	var host, path string
	var ssh bool
	switch {
	case strings.Contains(remote, "://"):
		u, err := url.Parse(remote)
		if err != nil {
			return "", fmt.Errorf("parse remote: %w", err)
		}
		switch u.Scheme {
		case "ssh", "git+ssh", "ssh+git":
			ssh = true
		case "https", "http", "git":
		default:
			return "", fmt.Errorf("%w: scheme %q", ErrUnsupportedRemote, u.Scheme)
		}
		host, path = u.Hostname(), u.Path
	case scpLike.MatchString(remote) && !looksLikeWindowsPath(remote):
		m := scpLike.FindStringSubmatch(remote)
		host, path, ssh = m[1], m[2], true
	default:
		return "", ErrUnsupportedRemote
	}
	if ssh && resolve != nil {
		host = resolve(ctx, host)
	}
	path = strings.TrimSuffix(strings.Trim(path, "/"), ".git")
	path = strings.TrimSuffix(path, "/")
	if host == "" || !strings.Contains(path, "/") {
		return "", fmt.Errorf("%w: %q", ErrUnsupportedRemote, remote)
	}
	return strings.ToLower(host + "/" + path), nil
}

func looksLikeWindowsPath(s string) bool {
	return len(s) >= 2 && s[1] == ':' && (len(s) == 2 || s[2] == '\\' || s[2] == '/')
}

// SSHResolver resuelve alias con `ssh -G alias` (campo hostname), cacheado
// por alias. Si ssh no está o falla, el alias se queda como está.
type SSHResolver struct {
	run   func(ctx context.Context, alias string) ([]byte, error)
	mu    sync.Mutex
	cache map[string]string
}

// NewSSHResolver crea un resolvedor que ejecuta el ssh del sistema.
func NewSSHResolver() *SSHResolver {
	return &SSHResolver{run: runSSHG, cache: map[string]string{}}
}

func runSSHG(ctx context.Context, alias string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	// "--" evita que un alias con "-" se lea como opción.
	out, err := exec.CommandContext(ctx, "ssh", "-G", "--", alias).Output()
	if err != nil {
		return nil, fmt.Errorf("ssh -G %s: %w", alias, err)
	}
	return out, nil
}

// Resolve devuelve el host real del alias.
func (r *SSHResolver) Resolve(ctx context.Context, alias string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if h, ok := r.cache[alias]; ok {
		return h
	}
	host := alias
	if out, err := r.run(ctx, alias); err == nil {
		if h := hostnameFromSSHG(out); h != "" {
			host = h
		}
	}
	r.cache[alias] = host
	return host
}

func hostnameFromSSHG(out []byte) string {
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		k, v, ok := strings.Cut(strings.TrimSpace(sc.Text()), " ")
		if ok && strings.EqualFold(k, "hostname") {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
