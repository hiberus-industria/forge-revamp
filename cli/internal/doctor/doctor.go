// Package doctor son las comprobaciones de forge doctor (08 § Comandos):
// servicio, sesión, servidor, versión mínima, cola, cada recolector (D104) y
// las propias de cada harness (collect.Diagnoser). El daemon las ejecuta cada
// hora y envía los fallos en el heartbeat (device_status.doctor); --fix
// reaplica la configuración de los harnesses y el servicio.
package doctor

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/semver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// Origen del informe.
const (
	SourceCommand = "command" // forge doctor
	SourceDaemon  = "daemon"  // comprobación horaria del daemon
)

// Deps es lo que necesitan las comprobaciones. Las funciones nil se saltan.
type Deps struct {
	// Version es la versión de este CLI ("dev" en desarrollo).
	Version  string
	Registry collect.Registry
	Env      collect.Env
	DB       *sql.DB
	// Service describe el servicio de usuario (service.Check).
	Service func(ctx context.Context) (service.Status, error)
	// Session lee las credenciales (credentials.ErrNotLoggedIn, ErrUnreadable).
	Session func() (credentials.Credentials, error)
	// DeviceID es el dispositivo registrado ("" = sin registrar).
	DeviceID string
	// MinCLIVersion es la última versión mínima que dio el servidor.
	MinCLIVersion string
	// Server y Ping comprueban que el servidor responde. El daemon no lo
	// hace: lo sabe por el envío y el heartbeat.
	Server string
	Ping   func(ctx context.Context) error
	Source string
	Now    func() time.Time
}

// Report es el resultado de una ejecución.
type Report struct {
	CheckedAt time.Time
	Source    string
	Version   string
	Checks    []harnesscfg.Finding
}

// Worst es el peor nivel del informe.
func (r Report) Worst() string {
	worst := harnesscfg.CheckOK
	for _, c := range r.Checks {
		if rank(c.Status) > rank(worst) {
			worst = c.Status
		}
	}
	return worst
}

// Fixable dice si --fix tiene algo que arreglar.
func (r Report) Fixable() bool {
	return slices.ContainsFunc(r.Checks, func(c harnesscfg.Finding) bool { return c.Fixable && c.Status != harnesscfg.CheckOK })
}

func rank(s string) int {
	switch s {
	case harnesscfg.CheckFail:
		return 2
	case harnesscfg.CheckWarn:
		return 1
	}
	return 0
}

// Run ejecuta todas las comprobaciones.
func Run(ctx context.Context, d Deps) Report {
	now := time.Now
	if d.Now != nil {
		now = d.Now
	}
	r := Report{CheckedAt: now().UTC(), Source: d.Source, Version: d.Version}
	add := func(f ...harnesscfg.Finding) { r.Checks = append(r.Checks, f...) }
	if d.Service != nil {
		add(checkService(ctx, d))
	}
	if d.Session != nil {
		add(checkSession(ctx, d))
	}
	if d.Ping != nil {
		add(checkServer(ctx, d))
	}
	add(checkVersion(d))
	if d.DB != nil {
		add(checkQueue(ctx, d.DB)...)
		add(checkCollectors(ctx, d)...)
	}
	for _, c := range d.Registry {
		if dg, ok := c.(collect.Diagnoser); ok {
			add(dg.Diagnose(ctx, d.Env)...)
		}
	}
	return r
}

func checkService(ctx context.Context, d Deps) harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "forge.service", Title: "Servicio de Forge"}
	st, err := d.Service(ctx)
	switch {
	case errors.Is(err, service.ErrUnsupported):
		f.Status, f.Code, f.Detail = harnesscfg.CheckWarn, "service_unsupported", "Este sistema no tiene servicio de usuario: el daemon se arranca con cada comando forge."
	case err != nil:
		f.Status, f.Code, f.Detail = harnesscfg.CheckFail, "service_unreadable", "No se puede comprobar el servicio: "+err.Error()
		f.Fix, f.Fixable = "forge doctor --fix", true
	case !st.Installed:
		f.Status, f.Code, f.Detail = harnesscfg.CheckFail, "service_not_installed", st.Mechanism+" sin instalar: tras reiniciar el equipo el daemon no vuelve solo."
		f.Fix, f.Fixable = "forge doctor --fix", true
	case len(st.Problems) > 0:
		f.Status, f.Code, f.Detail = harnesscfg.CheckFail, "service_problem", st.Mechanism+": "+strings.Join(st.Problems, "; ")
		f.Fix, f.Fixable = "forge doctor --fix", true
	case !st.Running:
		f.Status, f.Code, f.Detail = harnesscfg.CheckFail, "daemon_not_running", st.Mechanism+" instalado, pero el daemon está parado: no se lee ni se envía nada."
		f.Fix, f.Fixable = "forge doctor --fix", true
	default:
		f.Status, f.Detail = harnesscfg.CheckOK, st.Mechanism+" instalado y daemon en marcha."
	}
	return f
}

func checkSession(ctx context.Context, d Deps) harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "forge.session", Title: "Sesión"}
	c, err := d.Session()
	switch {
	case errors.Is(err, credentials.ErrNotLoggedIn):
		f.Status, f.Code, f.Detail, f.Fix = harnesscfg.CheckFail, "not_logged_in", "Sin sesión iniciada: no se envía nada.", "forge login"
		return f
	case errors.Is(err, credentials.ErrUnreadable):
		f.Status, f.Code, f.Detail, f.Fix = harnesscfg.CheckFail, "credentials_unreadable", "Las credenciales no se pueden leer.", "forge login"
		return f
	case err != nil:
		f.Status, f.Code, f.Detail = harnesscfg.CheckFail, "credentials_unreadable", err.Error()
		return f
	case d.DeviceID == "":
		f.Status, f.Code, f.Detail, f.Fix = harnesscfg.CheckFail, "device_not_registered", "Este equipo no está registrado.", "forge login"
		return f
	}
	if c.For(d.Server) != nil {
		f.Status, f.Code, f.Fix = harnesscfg.CheckFail, "session_other_server", "forge login"
		f.Detail = "La sesión es de " + c.ServerURL + " y este equipo está configurado para " + d.Server + ": no se envía nada."
		return f
	}
	if d.DB != nil {
		b, err := queue.ReadBlocked(ctx, d.DB)
		switch {
		case err != nil:
			f.Status, f.Code, f.Detail = harnesscfg.CheckFail, "state_unreadable", err.Error()
			return f
		case b != nil && b.Reason == queue.BlockedDeviceRevoked:
			f.Status, f.Code, f.Fix = harnesscfg.CheckFail, "device_revoked", "forge login"
			f.Detail = "Este dispositivo está revocado. Lo pendiente se conserva."
			return f
		case b != nil && b.Reason == queue.BlockedNoAccess:
			f.Status, f.Code, f.Fix = harnesscfg.CheckFail, "no_access", "forge login, cuando tengas el rol"
			f.Detail = queue.NoAccessText + ". Lo pendiente se conserva."
			return f
		case b != nil:
			f.Status, f.Code, f.Fix = harnesscfg.CheckFail, "session_expired", "forge login"
			f.Detail = "La sesión ha caducado. Lo pendiente se conserva y se enviará tras iniciar sesión."
			return f
		}
	}
	who := c.Email
	if c.Name != "" {
		who = c.Name + " · " + c.Email
	}
	f.Status, f.Detail = harnesscfg.CheckOK, "Activa: "+who+"."
	return f
}

func checkServer(ctx context.Context, d Deps) harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "forge.server", Title: "Conexión con el servidor"}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := d.Ping(ctx); err != nil {
		f.Status, f.Code = harnesscfg.CheckWarn, "server_unreachable"
		f.Detail = d.Server + " no responde (" + rootCause(err) + "). Lo que uses se guarda y se envía al volver la conexión."
		f.Fix = "Comprueba la red o la VPN"
		return f
	}
	f.Status, f.Detail = harnesscfg.CheckOK, d.Server+" responde."
	return f
}

// rootCause es el error más interno, sin la cadena de contexto.
func rootCause(err error) string {
	for {
		next := errors.Unwrap(err)
		if next == nil {
			return err.Error()
		}
		err = next
	}
}

func checkVersion(d Deps) harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "forge.version", Title: "Versión de Forge"}
	// Una compilación de desarrollo o sin mínima conocida no se compara.
	if cmp, ok := semver.Compare(d.Version, d.MinCLIVersion); ok && cmp < 0 {
		f.Status, f.Code, f.Fix = harnesscfg.CheckFail, "cli_outdated", "forge update"
		f.Detail = "forge " + d.Version + " es anterior a la mínima que pide el servidor (" + d.MinCLIVersion + "). El daemon se actualizará solo; puedes adelantarlo."
		return f
	}
	f.Status, f.Detail = harnesscfg.CheckOK, "forge "+d.Version+"."
	return f
}

func checkQueue(ctx context.Context, db *sql.DB) []harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "forge.queue", Title: "Cola de envío"}
	s, err := queue.New(db).Stats(ctx)
	switch {
	case err != nil:
		f.Status, f.Code, f.Detail = harnesscfg.CheckFail, "state_unreadable", err.Error()
	case s.DeadLetter > 0:
		f.Status, f.Code = harnesscfg.CheckWarn, "dead_letter"
		f.Detail = fmt.Sprintf("%d pendientes; %d rechazados por el servidor (apartados, no bloquean el resto).", s.Pending, s.DeadLetter)
		f.Fix = "Avisa a quien mantiene Forge: los rechazos indican un fallo del recolector"
	default:
		f.Status, f.Detail = harnesscfg.CheckOK, fmt.Sprintf("%d pendientes.", s.Pending)
	}
	return []harnesscfg.Finding{f}
}

// checkCollectors es el estado de cada recolector (D104): detectado, versión
// frente a su rango probado, en pausa con motivo y desde cuándo, último
// evento y registros malformados.
func checkCollectors(ctx context.Context, d Deps) []harnesscfg.Finding {
	states, err := collect.ListStates(ctx, d.DB)
	if err != nil {
		return []harnesscfg.Finding{{ID: "forge.collectors", Status: harnesscfg.CheckFail, Code: "state_unreadable", Title: "Recolectores", Detail: err.Error()}}
	}
	byKind := map[string]collect.State{}
	for _, st := range states {
		byKind[st.Kind] = st
	}
	var out []harnesscfg.Finding
	for _, c := range d.Registry {
		st, seen := byKind[c.Kind()]
		out = append(out, collectorFinding(c, c.Detect(d.Env), st, seen))
	}
	return out
}

func collectorFinding(c collect.Collector, det harnesscfg.Detection, st collect.State, seen bool) harnesscfg.Finding {
	name := harnesscfg.DisplayName(c.Kind())
	f := harnesscfg.Finding{ID: "collector." + c.Kind(), Title: name, Status: harnesscfg.CheckOK}
	if !det.Installed && !seen {
		f.Detail = "No detectado en este equipo."
		return f
	}
	version := det.Version
	if version == "" {
		version = st.HarnessVersion
	}
	label := name
	if version != "" {
		label += " " + version
	}
	var notes []string
	switch c.Tested().Classify(version) {
	case collect.VersionNewer:
		f.Status, f.Code = harnesscfg.CheckWarn, "untested_version"
		notes = append(notes, label+": versión no probada (probadas "+rangeText(c.Tested())+"); se lee igual.")
	case collect.VersionOlder:
		f.Status, f.Code = harnesscfg.CheckWarn, "older_version"
		f.Fix = "Actualiza " + name
		notes = append(notes, label+": anterior a las probadas ("+rangeText(c.Tested())+"); algunos datos pueden faltar.")
	}
	if st.Paused() {
		f.Status, f.Code = harnesscfg.CheckFail, "paused_"+st.Reason
		f.Fix = "forge update (si no hay versión nueva, avisa a quien mantiene Forge con forge debug schema --tool " + c.Kind() + ")"
		notes = append([]string{"En pausa desde el " + st.StatusSince.Local().Format("02/01/2006 15:04") + " (" + pauseReason(st.Reason) +
			"). Lo que uses se guarda en " + name + " y se enviará al actualizar Forge."}, notes...)
	}
	if n := malformed(st); n > 0 {
		if f.Status == harnesscfg.CheckOK {
			f.Status, f.Code = harnesscfg.CheckWarn, "malformed_records"
		}
		notes = append(notes, fmt.Sprintf("%d registros descartados por malformados (%s).", n, malformedReasons(st)))
	}
	if len(notes) == 0 && !seen {
		notes = append(notes, "Detectado "+label+": el daemon lo leerá en su próxima pasada.")
	} else if len(notes) == 0 {
		notes = append(notes, "Leyendo "+label+".")
	}
	if !st.LastEventAt.IsZero() {
		notes = append(notes, "Último uso leído: "+st.LastEventAt.Local().Format("02/01/2006 15:04")+".")
	}
	f.Detail = strings.Join(notes, " ")
	return f
}

func rangeText(r collect.VersionRange) string {
	switch {
	case r.Min != "" && r.Max != "":
		return r.Min + "–" + r.Max
	case r.Max != "":
		return "hasta " + r.Max
	case r.Min != "":
		return "desde " + r.Min
	}
	return "ninguna"
}

func pauseReason(reason string) string {
	switch reason {
	case collect.ReasonFormat:
		return "formato no reconocido"
	case collect.ReasonMalformedRatio:
		return "demasiados registros malformados"
	case collect.ReasonActiveWithoutData:
		return "se usa pero no se lee nada desde hace 24 h"
	}
	return reason
}

func malformed(st collect.State) int64 {
	var n int64
	for _, k := range st.Malformed {
		n += k
	}
	return n
}

func malformedReasons(st collect.State) string {
	keys := make([]string, 0, len(st.Malformed))
	for k := range st.Malformed {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = fmt.Sprintf("%s: %d", k, st.Malformed[k])
	}
	return strings.Join(parts, ", ")
}

// --- Heartbeat ---

// reportKey es el último informe en settings: lo escribe forge doctor y la
// comprobación horaria del daemon; el heartbeat envía el más reciente.
const reportKey = "doctor_report"

// HeartbeatCheck es una comprobación que no está bien, tal como viaja al
// servidor: solo identificador, nivel y código (sin rutas ni textos).
type HeartbeatCheck struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Code   string `json:"code"`
}

// Heartbeat es device_status.doctor (contracts/openapi.yaml, DoctorReport).
type Heartbeat struct {
	CheckedAt  time.Time        `json:"checkedAt"`
	Source     string           `json:"source"`
	CLIVersion string           `json:"cliVersion"`
	Checks     []HeartbeatCheck `json:"checks"`
}

// Heartbeat resume el informe para el servidor: solo lo que falla o avisa.
func (r Report) Heartbeat() Heartbeat {
	h := Heartbeat{CheckedAt: r.CheckedAt, Source: r.Source, CLIVersion: r.Version, Checks: []HeartbeatCheck{}}
	for _, c := range r.Checks {
		if c.Status != harnesscfg.CheckOK {
			h.Checks = append(h.Checks, HeartbeatCheck{ID: c.ID, Status: c.Status, Code: c.Code})
		}
	}
	return h
}

// Save guarda el resumen del informe para el próximo heartbeat.
func Save(ctx context.Context, db *sql.DB, r Report) error {
	raw, err := json.Marshal(r.Heartbeat())
	if err != nil {
		return fmt.Errorf("encode doctor report: %w", err)
	}
	return statedb.Set(ctx, db, reportKey, string(raw))
}

// Load lee el último resumen guardado como objeto JSON para el heartbeat;
// nil si no hay ninguno.
func Load(ctx context.Context, db *sql.DB) (map[string]any, time.Time, error) {
	raw, err := statedb.Get(ctx, db, reportKey)
	if errors.Is(err, statedb.ErrNotFound) {
		return nil, time.Time{}, nil
	}
	if err != nil {
		return nil, time.Time{}, err
	}
	var h Heartbeat
	if err := json.Unmarshal([]byte(raw), &h); err != nil {
		return nil, time.Time{}, nil //nolint:nilerr // un informe corrupto se sustituye en la próxima comprobación
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, time.Time{}, nil //nolint:nilerr // ídem
	}
	return out, h.CheckedAt, nil
}

// --- Arreglo ---

// FixResult es lo que hizo --fix.
type FixResult struct {
	// Changed son los ficheros de configuración de los harnesses cambiados.
	Changed []string
	// Service: se instaló o arrancó el servicio.
	Service bool
}

// Fix reaplica la configuración de los harnesses (collect.Configurer) y,
// si el servicio falla, lo reinstala (Install es idempotente y arranca el
// daemon). Sigue aunque falle un paso.
func Fix(ctx context.Context, d Deps, r Report, installService func(ctx context.Context) error) (FixResult, error) {
	var res FixResult
	var errs []error
	for _, c := range d.Registry {
		cf, ok := c.(collect.Configurer)
		if !ok {
			continue
		}
		changed, err := cf.Configure(d.Env)
		res.Changed = append(res.Changed, changed...)
		if err != nil {
			errs = append(errs, fmt.Errorf("configure %s: %w", c.Kind(), err))
		}
	}
	serviceBroken := slices.ContainsFunc(r.Checks, func(c harnesscfg.Finding) bool {
		return c.ID == "forge.service" && c.Fixable && c.Status != harnesscfg.CheckOK
	})
	if serviceBroken && installService != nil {
		if err := installService(ctx); err != nil {
			errs = append(errs, fmt.Errorf("servicio: %w", err))
		} else {
			res.Service = true
		}
	}
	return res, errors.Join(errs...)
}
