package gitctx

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ErrNotRepo indica que la ruta no está dentro de un repositorio git.
var ErrNotRepo = errors.New("not a git repository")

// ErrNoOrigin indica un repositorio sin remoto origin.
var ErrNoOrigin = errors.New("git repository has no origin remote")

// Repo es un repositorio git en disco. Solo se leen metadatos (config, HEAD y
// reflog), nunca código.
type Repo struct {
	WorkTree  string // raíz del árbol de trabajo
	GitDir    string // .git del worktree (HEAD y logs/HEAD propios)
	CommonDir string // .git compartido (config)
}

// Find busca el repositorio que contiene path, subiendo de carpeta. Admite
// .git como carpeta o como fichero "gitdir: …" (worktrees y submódulos).
func Find(path string) (Repo, error) {
	dir, err := filepath.Abs(path)
	if err != nil {
		return Repo{}, fmt.Errorf("absolute path: %w", err)
	}
	// Una ruta que ya no existe no es un repo, aunque una carpeta superior lo sea.
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		return Repo{}, ErrNotRepo
	}
	for {
		dotgit := filepath.Join(dir, ".git")
		fi, err := os.Stat(dotgit)
		switch {
		case err == nil && fi.IsDir():
			return Repo{WorkTree: dir, GitDir: dotgit, CommonDir: dotgit}, nil
		case err == nil:
			gitDir, err := readGitFile(dotgit)
			if err != nil {
				return Repo{}, err
			}
			return Repo{WorkTree: dir, GitDir: gitDir, CommonDir: commonDir(gitDir)}, nil
		case !errors.Is(err, os.ErrNotExist):
			return Repo{}, fmt.Errorf("stat %s: %w", dotgit, err)
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return Repo{}, ErrNotRepo
		}
		dir = parent
	}
}

func readGitFile(path string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read %s: %w", path, err)
	}
	line := strings.TrimSpace(string(raw))
	target, ok := strings.CutPrefix(line, "gitdir:")
	if !ok {
		return "", fmt.Errorf("%w: %s has no gitdir", ErrNotRepo, path)
	}
	target = strings.TrimSpace(target)
	if !filepath.IsAbs(target) {
		target = filepath.Join(filepath.Dir(path), target)
	}
	return filepath.Clean(target), nil
}

// commonDir devuelve el .git compartido de un worktree (fichero commondir).
func commonDir(gitDir string) string {
	raw, err := os.ReadFile(filepath.Join(gitDir, "commondir"))
	if err != nil {
		return gitDir
	}
	c := strings.TrimSpace(string(raw))
	if !filepath.IsAbs(c) {
		c = filepath.Join(gitDir, c)
	}
	return filepath.Clean(c)
}

// OriginURL lee la URL del remoto origin de config. Es un lector mínimo del
// formato de git config: secciones, claves y comillas; sin includes.
func (r Repo) OriginURL() (string, error) {
	f, err := os.Open(filepath.Join(r.CommonDir, "config"))
	if err != nil {
		return "", fmt.Errorf("open git config: %w", err)
	}
	defer func() { _ = f.Close() }()
	inOrigin := false
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || line[0] == '#' || line[0] == ';' {
			continue
		}
		if line[0] == '[' {
			inOrigin = isOriginSection(line)
			continue
		}
		if !inOrigin {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if ok && strings.EqualFold(strings.TrimSpace(k), "url") {
			return strings.Trim(strings.TrimSpace(v), `"`), nil
		}
	}
	if err := sc.Err(); err != nil {
		return "", fmt.Errorf("read git config: %w", err)
	}
	return "", ErrNoOrigin
}

func isOriginSection(line string) bool {
	end := strings.IndexByte(line, ']')
	if end < 0 {
		return false
	}
	name, sub, ok := strings.Cut(strings.TrimSpace(line[1:end]), " ")
	return ok && strings.EqualFold(name, "remote") && strings.TrimSpace(sub) == `"origin"`
}

// CurrentBranch lee la rama de HEAD; vacío si HEAD está desacoplado.
func (r Repo) CurrentBranch() (string, error) {
	raw, err := os.ReadFile(filepath.Join(r.GitDir, "HEAD"))
	if err != nil {
		return "", fmt.Errorf("read HEAD: %w", err)
	}
	ref, ok := strings.CutPrefix(strings.TrimSpace(string(raw)), "ref: refs/heads/")
	if !ok {
		return "", nil
	}
	return ref, nil
}
