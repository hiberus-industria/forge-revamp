package gitctx

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// checkout es un cambio de rama del reflog: "checkout: moving from A to B".
type checkout struct {
	at       time.Time
	from, to string
}

// reflog es lo que interesa de logs/HEAD: la entrada más antigua y los
// cambios de rama, ordenados por hora.
type reflog struct {
	oldest    time.Time
	checkouts []checkout
}

var objectID = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)

// readReflog lee logs/HEAD del worktree. Solo usa la hora y el mensaje de
// cada línea; el autor se ignora (D4).
func readReflog(gitDir string) (reflog, error) {
	f, err := os.Open(filepath.Join(gitDir, "logs", "HEAD"))
	if err != nil {
		return reflog{}, fmt.Errorf("open reflog: %w", err)
	}
	defer func() { _ = f.Close() }()
	var rl reflog
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		head, msg, _ := strings.Cut(sc.Text(), "\t")
		at, ok := entryTime(head)
		if !ok {
			continue // línea rota: se ignora
		}
		if rl.oldest.IsZero() || at.Before(rl.oldest) {
			rl.oldest = at
		}
		rest, ok := strings.CutPrefix(msg, "checkout: moving from ")
		if !ok {
			continue
		}
		from, to, ok := strings.Cut(rest, " to ")
		if !ok {
			continue
		}
		rl.checkouts = append(rl.checkouts, checkout{at: at, from: from, to: to})
	}
	if err := sc.Err(); err != nil {
		return reflog{}, fmt.Errorf("read reflog: %w", err)
	}
	sort.SliceStable(rl.checkouts, func(i, j int) bool { return rl.checkouts[i].at.Before(rl.checkouts[j].at) })
	return rl, nil
}

// entryTime saca la hora de "<old> <new> Nombre <email> <unix> <tz>".
func entryTime(head string) (time.Time, bool) {
	i := strings.LastIndexByte(head, '>')
	if i < 0 {
		return time.Time{}, false
	}
	fields := strings.Fields(head[i+1:])
	if len(fields) < 1 {
		return time.Time{}, false
	}
	sec, err := strconv.ParseInt(fields[0], 10, 64)
	if err != nil {
		return time.Time{}, false
	}
	return time.Unix(sec, 0).UTC(), true
}

// BranchAt devuelve la rama en la que estaba el worktree en el instante t,
// según el reflog (D66). Devuelve "" (rama nula) si no hay reflog, si t es
// anterior a su entrada más antigua o si en ese momento HEAD estaba
// desacoplado.
func (r Repo) BranchAt(t time.Time) (string, error) {
	rl, err := readReflog(r.GitDir)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return rl.branchAt(t, r.CurrentBranch)
}

func (rl reflog) branchAt(t time.Time, current func() (string, error)) (string, error) {
	if rl.oldest.IsZero() || t.Before(rl.oldest) {
		return "", nil
	}
	// Último cambio de rama hasta t: se estaba en su destino.
	idx := sort.Search(len(rl.checkouts), func(i int) bool { return rl.checkouts[i].at.After(t) })
	if idx > 0 {
		return branchName(rl.checkouts[idx-1].to), nil
	}
	// Ninguno antes de t: se estaba en el origen del primero posterior.
	if idx < len(rl.checkouts) {
		return branchName(rl.checkouts[idx].from), nil
	}
	// Ningún cambio de rama en todo el reflog: la rama actual.
	return current()
}

// branchName descarta HEAD desacoplado (un id de objeto).
func branchName(s string) string {
	if objectID.MatchString(s) {
		return ""
	}
	return s
}
