package activation

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Shown es cuánto se enseña lo que se ha configurado (08-cli.md § Comandos, forge status).
const Shown = 7 * 24 * time.Hour

// State es cómo ha quedado una herramienta.
type State string

// Estados.
const (
	// Waiting: falta activarla; se hace en otra pasada del daemon (opencode, si responde).
	Waiting State = "waiting"
	// Applied: su telemetría va a Forge.
	Applied State = "applied"
	// OtherDestination y Managed: va a otro sitio, y Forge no la toca.
	OtherDestination State = "other_destination"
	Managed          State = "managed"
	// ByHand: hay que corregir un fichero que Forge no entiende.
	ByHand State = "by_hand"
	// NotFound: Forge no encuentra su programa, y sin él no la puede activar.
	NotFound State = "not_found"
	// Failed: ha fallado, y se repite.
	Failed State = "failed"
)

// Report es lo último que se hizo, para contárselo a la persona. Solo lleva rutas y textos
// de Forge, nunca valores de su configuración, y no sale del equipo.
type Report struct {
	// Port dice por qué no atiende el puerto (es-ES). Vacío, atiende.
	Port  string `json:"port,omitempty"`
	Tools []Tool `json:"tools"`
	// InBackground: no ha dado tiempo a verla terminar, y la termina el daemon. No se guarda.
	InBackground bool `json:"-"`
}

// Tool es cómo ha quedado una herramienta.
type Tool struct {
	Kind  string `json:"kind"`
	State State  `json:"state"`
	// Version es la del CLI que la ha revisado.
	Version string `json:"version"`
	// At es cuándo cambió algo por última vez.
	At time.Time `json:"at"`
	// Where dice dónde está el otro destino o la política de la empresa.
	Where string `json:"where,omitempty"`
	// Files son los ficheros cambiados.
	Files []File `json:"files,omitempty"`
	// Touching son los ficheros que puede cambiar, con la huella de cómo estaban antes. Solo
	// queda puesto tras un corte: así se sabe cuáles llegaron a cambiar.
	Touching map[string]string `json:"touching,omitempty"`
	// Restart: hay que volver a abrirla para que Forge la cuente.
	Restart bool `json:"restart,omitempty"`
	// Fixes es lo que tiene que hacer la persona, con ByHand.
	Fixes []Fix `json:"fixes,omitempty"`
	// Error es por qué ha fallado, con Failed.
	Error string `json:"error,omitempty"`
}

// File es un fichero cambiado y su copia de seguridad ("" si lo ha creado Forge).
type File struct {
	Path   string `json:"path"`
	Backup string `json:"backup,omitempty"`
}

// Fix es lo que hay que hacer en un fichero: Help lo dice, sin punto final, y Write es lo
// que tiene que llevar.
type Fix struct {
	Help  string `json:"help"`
	Write string `json:"write,omitempty"`
}

// Failed dice si alguna ha fallado.
func (r Report) Failed() bool {
	return slices.ContainsFunc(r.Tools, func(t Tool) bool { return t.State == Failed })
}

// Waiting dice si alguna espera a que la dejen activar.
func (r Report) Waiting() bool {
	return slices.ContainsFunc(r.Tools, func(t Tool) bool { return t.State == Waiting })
}

// News es lo que hay que contar de los últimos días: lo que se ha cambiado y lo que falta. Una a
// medias, tras un corte, no: se termina en la pasada siguiente.
func (r Report) News(now time.Time) Report {
	r.Tools = slices.DeleteFunc(slices.Clone(r.Tools), func(t Tool) bool {
		return now.Sub(t.At) > Shown || t.State == "" || t.State == Applied && len(t.Files) == 0 && !t.Restart
	})
	return r
}

// tool es la de ese tool.kind, que se añade si no está.
func (r *Report) tool(kind string) *Tool {
	i := slices.IndexFunc(r.Tools, func(t Tool) bool { return t.Kind == kind })
	if i < 0 {
		i, r.Tools = len(r.Tools), append(r.Tools, Tool{Kind: kind})
	}
	return &r.Tools[i]
}

// apply pone en t lo que ha hecho Apply. State queda vacío si falta mirarla (settle).
func (t *Tool) apply(c harnesscfg.Change, err error) {
	t.State, t.Where, t.Fixes, t.Error = "", "", nil, ""
	t.add(c.Files)
	t.Restart = t.Restart || c.Telemetry
	switch {
	case err != nil:
		t.fail(err)
	case c.Deferred:
		t.State, t.Restart = Waiting, false
	}
}

// add cuenta los ficheros cambiados, cada uno una vez.
func (t *Tool) add(paths []string) {
	for _, p := range paths {
		if slices.ContainsFunc(t.Files, func(f File) bool { return f.Path == p }) {
			continue
		}
		f := File{Path: p}
		if _, err := os.Stat(p + textfile.BackupSuffix); err == nil {
			f.Backup = p + textfile.BackupSuffix
		}
		t.Files = append(t.Files, f)
	}
}

// resume cuenta lo que Apply llegó a cambiar antes de un corte.
func (t *Tool) resume() {
	now := fingerprints(slices.Sorted(maps.Keys(t.Touching)))
	for _, p := range slices.Sorted(maps.Keys(now)) {
		if now[p] != "" && now[p] != t.Touching[p] {
			t.add([]string{p})
		}
	}
	t.Touching = nil
}

// fingerprints son las huellas de esos ficheros; vacía, si no está. De una carpeta (el plugin de
// opencode) solo se sabe si está.
func fingerprints(paths []string) map[string]string {
	out := map[string]string{}
	for _, p := range paths {
		out[p] = ""
		if data, err := os.ReadFile(p); err == nil {
			out[p] = fmt.Sprintf("%x", sha256.Sum256(data))
		} else if harnesscfg.IsDir(p) {
			out[p] = "folder"
		}
	}
	return out
}

func (t *Tool) fail(err error) {
	manual, rest := harnesscfg.ByHand(err)
	t.Restart = false
	if len(rest) > 0 {
		t.State, t.Error = Failed, errors.Join(rest...).Error()
		return
	}
	t.State = ByHand
	for _, m := range manual {
		t.Fixes = append(t.Fixes, Fix{Help: m.Help(), Write: m.Write})
	}
}

// settle pone en t cómo ha quedado su configuración. changed: Apply ha cambiado su telemetría.
func (t *Tool) settle(i harnesscfg.Inspection, err error, changed bool) {
	if err != nil {
		t.fail(err)
		return
	}
	switch i.State {
	case harnesscfg.Applied:
		t.State = Applied
	case harnesscfg.OtherDestination:
		t.State = OtherDestination
	case harnesscfg.Managed:
		t.State = Managed
	case harnesscfg.Missing: // y Apply no ha dado ningún error: no ha podido ni probar, o no vale
		t.State = NotFound
		if changed {
			t.State, t.Error = Failed, "su configuración no se queda puesta"
		}
	}
	t.Where = i.Where
	// opencode vuelve a arrancar solo; a lo que va a otro sitio, reiniciarlo no lo cuenta.
	help, _ := harnesscfg.RestartHelp(t.Kind)
	t.Restart = t.Restart && t.State == Applied && help != ""
}

// changed dice si hay algo nuevo que contar.
func (t Tool) changed(was Tool) bool {
	was.At, was.Version = t.At, t.Version
	return !reflect.DeepEqual(t, was)
}

// LoadReport lee el último informe; vacío si no hay.
func LoadReport(ctx context.Context, db *sql.DB) (Report, error) {
	raw, known, err := lookup(ctx, db, reportKey)
	if err != nil || !known {
		return Report{}, err
	}
	var r Report
	if json.Unmarshal([]byte(raw), &r) != nil {
		return Report{}, nil // corrupto: se rehace al activar
	}
	return r, nil
}

func (a Activation) save(ctx context.Context, r Report) error {
	raw, err := json.Marshal(r)
	if err != nil {
		return fmt.Errorf("encode activation report: %w", err)
	}
	return a.set(ctx, reportKey, string(raw))
}
