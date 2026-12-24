package gitctx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// fixtureRepo monta un repo mínimo (config, HEAD y reflog de testdata) en un
// directorio temporal: git no versiona una carpeta .git anidada.
func fixtureRepo(t *testing.T, origin string) string {
	t.Helper()
	root := t.TempDir()
	gitDir := filepath.Join(root, ".git")
	must(t, os.MkdirAll(filepath.Join(gitDir, "logs"), 0o755))
	reflog, err := os.ReadFile(filepath.Join("testdata", "reflog-HEAD.txt"))
	must(t, err)
	must(t, os.WriteFile(filepath.Join(gitDir, "logs", "HEAD"), reflog, 0o644))
	must(t, os.WriteFile(filepath.Join(gitDir, "HEAD"), []byte("ref: refs/heads/develop\n"), 0o644))
	cfg := "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = https://github.com/other/fork.git\n"
	if origin != "" {
		cfg += "[remote \"origin\"]\n\turl = " + origin + "\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n"
	}
	must(t, os.WriteFile(filepath.Join(gitDir, "config"), []byte(cfg), 0o644))
	return root
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func at(h, m int) time.Time { return time.Date(2026, 12, 4, h, m, 0, 0, time.UTC) }

func TestBranchAtFromReflog(t *testing.T) {
	repo, err := Find(fixtureRepo(t, "git@github.com:org/repo.git"))
	must(t, err)
	// Reflog: clon 09:00 (main), checkout a 56-… 11:00, HEAD desacoplado
	// 13:00, checkout a develop 14:00.
	cases := []struct {
		t    time.Time
		want string
	}{
		{at(8, 59), ""}, // antes de la entrada más antigua
		{at(9, 30), "main"},
		{at(10, 59), "main"}, // justo antes del checkout
		{at(11, 0), "56-cambiar-color-boton"},
		{at(12, 30), "56-cambiar-color-boton"},
		{at(13, 30), ""}, // desacoplado
		{at(18, 0), "develop"},
	}
	for _, c := range cases {
		got, err := repo.BranchAt(c.t)
		must(t, err)
		if got != c.want {
			t.Errorf("BranchAt(%s) = %q, want %q", c.t.Format("15:04"), got, c.want)
		}
	}
}

func TestBranchAtWithoutReflogIsNull(t *testing.T) {
	root := fixtureRepo(t, "")
	must(t, os.Remove(filepath.Join(root, ".git", "logs", "HEAD")))
	repo, err := Find(root)
	must(t, err)
	got, err := repo.BranchAt(at(12, 0))
	if err != nil || got != "" {
		t.Fatalf("BranchAt = %q, %v", got, err)
	}
}

func TestBranchAtWithoutCheckoutsUsesCurrentBranch(t *testing.T) {
	rl := reflog{oldest: at(9, 0)}
	got, err := rl.branchAt(at(12, 0), func() (string, error) { return "main", nil })
	if err != nil || got != "main" {
		t.Fatalf("branchAt = %q, %v", got, err)
	}
}

func TestCanonicalRepo(t *testing.T) {
	aliases := map[string]string{"github-trabajo": "github.com", "gh": "github.com"}
	resolve := func(_ context.Context, alias string) string {
		if h, ok := aliases[alias]; ok {
			return h
		}
		return alias
	}
	cases := map[string]string{
		"git@github-alias:org/repo":                         "github.com/org/repo",
		"git@github-trabajo:Org/Repo.git":                   "github.com/org/repo",
		"git@github.com:org/repo.git":                       "github.com/org/repo",
		"ssh://git@gh:22/org/repo.git":                      "github.com/org/repo",
		"https://github.com/org/repo.git":                   "github.com/org/repo",
		"https://user:secret@github.com/org/repo":           "github.com/org/repo",
		"https://gitlab.example.com/group/sub/project.git/": "gitlab.example.com/group/sub/project",
	}
	aliases["github-alias"] = "github.com"
	for in, want := range cases {
		got, err := CanonicalRepo(context.Background(), in, resolve)
		if err != nil || got != want {
			t.Errorf("CanonicalRepo(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"/srv/git/repo.git", `C:\repos\x`, "file:///tmp/x", "https://github.com/onlyowner"} {
		if _, err := CanonicalRepo(context.Background(), in, resolve); !errors.Is(err, ErrUnsupportedRemote) {
			t.Errorf("CanonicalRepo(%q) err = %v, want ErrUnsupportedRemote", in, err)
		}
	}
}

func TestSSHResolverReadsHostnameAndCaches(t *testing.T) {
	calls := 0
	r := &SSHResolver{cache: map[string]string{}, run: func(_ context.Context, alias string) ([]byte, error) {
		calls++
		if alias == "broken" {
			return nil, errors.New("exit 255")
		}
		return []byte("user git\nhostname github.com\nport 22\n"), nil
	}}
	ctx := context.Background()
	if h := r.Resolve(ctx, "github-trabajo"); h != "github.com" {
		t.Fatalf("Resolve = %q", h)
	}
	r.Resolve(ctx, "github-trabajo")
	if calls != 1 {
		t.Fatalf("ssh -G called %d times, want 1 (cached)", calls)
	}
	if h := r.Resolve(ctx, "broken"); h != "broken" {
		t.Fatalf("failed alias resolved to %q", h)
	}
}

func TestResolverWithAliasRemote(t *testing.T) {
	root := fixtureRepo(t, "git@github-alias:org/repo")
	sub := filepath.Join(root, "web", "src")
	must(t, os.MkdirAll(sub, 0o755))
	r := NewResolver(filepath.Dir(root), func(_ context.Context, a string) string {
		if a == "github-alias" {
			return "github.com"
		}
		return a
	})
	c, err := r.Resolve(context.Background(), sub)
	must(t, err)
	if c.Repo != "github.com/org/repo" || c.Path != "~/"+filepath.Base(root)+"/web/src" || c.PathKind != PathPosix {
		t.Fatalf("context = %+v", c)
	}
	if b, _ := c.BranchAt(at(12, 0)); b != "56-cambiar-color-boton" {
		t.Fatalf("branch = %q", b)
	}
}

func TestResolverWithoutRepoOrMissingPath(t *testing.T) {
	r := NewResolver("", nil)
	plain := t.TempDir()
	c, err := r.Resolve(context.Background(), plain)
	must(t, err)
	if c.Repo != "" || c.Path == "" {
		t.Fatalf("plain dir context = %+v", c)
	}
	// Ruta ya borrada dentro de un repo: no se atribuye al repo padre.
	gone := filepath.Join(fixtureRepo(t, "git@github.com:org/repo.git"), "deleted")
	c, err = r.Resolve(context.Background(), gone)
	must(t, err)
	if c.Repo != "" {
		t.Fatalf("missing path resolved to repo %q", c.Repo)
	}
}

func TestFindWorktreeUsesCommonConfig(t *testing.T) {
	main := fixtureRepo(t, "git@github.com:org/repo.git")
	wtGit := filepath.Join(main, ".git", "worktrees", "feat")
	must(t, os.MkdirAll(filepath.Join(wtGit, "logs"), 0o755))
	must(t, os.WriteFile(filepath.Join(wtGit, "commondir"), []byte("../..\n"), 0o644))
	must(t, os.WriteFile(filepath.Join(wtGit, "HEAD"), []byte("ref: refs/heads/feat\n"), 0o644))
	wt := t.TempDir()
	must(t, os.WriteFile(filepath.Join(wt, ".git"), []byte("gitdir: "+wtGit+"\n"), 0o644))

	repo, err := Find(wt)
	must(t, err)
	origin, err := repo.OriginURL()
	if err != nil || origin != "git@github.com:org/repo.git" {
		t.Fatalf("origin = %q, %v", origin, err)
	}
	if b, _ := repo.CurrentBranch(); b != "feat" {
		t.Fatalf("worktree branch = %q", b)
	}
}

func TestNormalizePath(t *testing.T) {
	cases := []struct{ raw, home, path, kind string }{
		{"/home/ana/dev/repo", "/home/ana", "~/dev/repo", PathPosix},
		{"/Users/ana/dev/repo", "", "~/dev/repo", PathPosix},
		{"/home/otra/dev", "/home/ana", "~/dev", PathPosix},
		{"/srv/build/repo", "/home/ana", "/srv/build/repo", PathPosix},
		{"/root/x", "", "~/x", PathPosix},
		{`C:\Users\Ana\dev\repo`, `C:\Users\Ana`, "~/dev/repo", PathWindows},
		{`c:\users\ana\dev\repo`, `C:\Users\Ana`, "~/dev/repo", PathWindows},
		{`D:\work\repo`, `C:\Users\Ana`, "D:/work/repo", PathWindows},
		{`\\wsl$\Ubuntu\home\ana\dev`, "", "~/dev", PathWindows},
		{`\\wsl.localhost\Ubuntu\home\ana`, "", "~", PathWindows},
		{"/mnt/c/Users/Ana/dev/repo", "/home/ana", "~/dev/repo", PathWSL},
		{"/mnt/d/work", "/home/ana", "/mnt/d/work", PathWSL},
		{"/home/ana", "/home/ana", "~", PathPosix},
		{"/home/anabel/x", "/home/ana", "~/x", PathPosix},
		// El home, bajo otra raíz.
		{"/var/home/ana/x", "/home/ana", "~/x", PathPosix},
		{"/var/home/ana", "", "~", PathPosix},
		{"/var/homework/ana/x", "/home/ana", "/var/homework/ana/x", PathPosix},
		// Rutas largas de Windows.
		{`\\?\C:\Users\Ana\proj`, `C:\Users\Ana`, "~/proj", PathWindows},
		{`\\?\C:\Users\Ana\proj`, "/home/ana", "~/proj", PathWindows},
		{`\\?\UNC\servidor\equipo\proj`, `C:\Users\Ana`, "//servidor/equipo/proj", PathWindows},
		{`\\?\UNC\wsl$\Ubuntu\home\ana\dev`, "", "~/dev", PathWindows},
		// El home en el nombre de una carpeta, como las de Claude Code.
		{"/tmp/claude-1000/-home-ana-dev-acme/0f/scratchpad", "/home/ana", "/tmp/claude-1000/~-dev-acme/0f/scratchpad", PathPosix},
		{"/home/ana/.claude/projects/-home-ana", "/home/ana", "~/.claude/projects/~", PathPosix},
		{"/tmp/-home-ana-perez-dev", "/home/ana.perez", "/tmp/~-dev", PathPosix},
		{`D:\tmp\c--users-ana-dev\x`, `C:\Users\Ana`, "D:/tmp/~-dev/x", PathWindows},
		// Si no es el propio tal cual, no se sabe dónde acaba el usuario: se va el nombre entero.
		{"/tmp/claude-1000/-mnt-c-Users-ana-dev-acme/0f/scratchpad", "/home/ana", "/tmp/claude-1000/~/0f/scratchpad", PathPosix},
		{"/tmp/claude-1000/-mnt-c-Users-ana-perez-dev", "/home/ana", "/tmp/claude-1000/~", PathPosix},
		{"/tmp/claude-1000/-var-home-ana-dev/0f", "/home/ana", "/tmp/claude-1000/~/0f", PathPosix},
		{"/tmp/claude-1000/-home-ana-dev", "/var/home/ana", "/tmp/claude-1000/~", PathPosix},
		{"/tmp/claude-1000/-var-home-ana-dev", "/var/home/ana", "/tmp/claude-1000/~-dev", PathPosix},
		{"/tmp/-home-anabel-dev", "/home/ana", "/tmp/~", PathPosix},
		{"/tmp/-Users-ana-dev", "", "/tmp/~", PathPosix},
		{"/mnt/c/Users/Ana/.claude/projects/C--Users-Ana-dev", "/home/ana", "~/.claude/projects/~", PathWSL},
		{`C:\Users\Ana\AppData\Local\Temp\claude\--wsl--Ubuntu-22-04-home-ana-dev`, `C:\Users\Ana`, "~/AppData/Local/Temp/claude/~", PathWindows},
		{`D:\tmp\--wsl-localhost-Ubuntu-home-ana-dev\x`, `C:\Users\Ana`, "D:/tmp/~/x", PathWindows},
		{`D:\tmp\----C--Users-luis-dev\x`, `C:\Users\Ana`, "D:/tmp/~/x", PathWindows},
		// Nombres que solo se parecen.
		{"/tmp/-var-homework-ana", "/home/ana", "/tmp/-var-homework-ana", PathPosix},
		{"/tmp/-srv-home-ana", "/home/ana", "/tmp/-srv-home-ana", PathPosix},
		{"/tmp/-mnt-d-work", "/home/ana", "/tmp/-mnt-d-work", PathPosix},
		{"/srv/x-home-ana", "/home/ana", "/srv/x-home-ana", PathPosix},
		{"/srv/a-b", "/", "/srv/a-b", PathPosix},
	}
	for _, c := range cases {
		p, k := NormalizePath(c.raw, c.home)
		if p != c.path || k != c.kind {
			t.Errorf("NormalizePath(%q, %q) = %q, %q; want %q, %q", c.raw, c.home, p, k, c.path, c.kind)
		}
	}
}
