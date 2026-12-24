package copilotvscode

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Motivos de descarte (sin valores).
const (
	malformedJSON      = "invalid_json"
	malformedLine      = "unknown_line"
	malformedUsage     = "missing_usage"
	malformedField     = "invalid_field"
	malformedNano      = "missing_nano_aiu"
	malformedNegNano   = "negative_nano_aiu"
	malformedCache     = "cache_exceeds_input"
	malformedModel     = "missing_model"
	malformedTime      = "missing_time"
	malformedSession   = "missing_session_id"
	malformedEventID   = "invalid_event_id"
	providerCopilot    = "github-copilot"
	nanoPerCredit      = 1e9 // 1 AIU = 1 crédito = 1e9 nano AIU (04 § Copilot CLI)
	nesAgent           = "XtabProvider"
	copilotCLIService  = "github-copilot"
	copilotCLIAgent    = "copilotcli"
	compactionPrefix   = "summarizeConversationHistory"
	subagentPrefix     = "tool/runSubagent"
	retryPrefix        = "retry-"
	initiatorUser      = "user"
	initiatorAgent     = "agent"
	initiatorSubagent  = "subagent"
	initiatorCompacted = "compaction"
)

// fileState es el estado del parser que se guarda con el cursor: hasta dónde
// se leyó (el cursor puede quedarse antes, en la primera llamada de una
// traza abierta) y qué trazas siguen abiertas. Solo offsets e ids.
type fileState struct {
	Scanned int64    `json:"scanned"`
	Pending []string `json:"pending,omitempty"`
}

// call es un span chat ya validado, a la espera de emitirse.
type call struct {
	offset  int64
	l       line
	nano    int64
	in, out int64
	cache   int64
}

// trace son las llamadas retenidas de un turno.
type trace struct {
	calls     []call
	root      *line           // invoke_agent raíz (cierra el turno)
	subagents map[string]bool // spanId de invoke_agent anidados (subagentes)
}

// Collect lee el fichero desde el cursor.
func (c *Collector) Collect(ctx context.Context, env collect.Env, cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor, error) {
	p := File(env.ForgeHome)
	r := &reader{c: c, ctx: ctx, env: env, since: since, now: c.now(), version: c.installedVersion(env)}
	fc, err := r.read(p, cur.File(p))
	if errors.Is(err, fs.ErrNotExist) {
		return collect.Batch{}, cur, collect.FormatError("missing vscode telemetry file")
	}
	if err != nil {
		return collect.Batch{}, cur, err
	}
	cur.SetFile(p, fc)
	cur.KeepFiles(func(f string) bool { return f == p })
	return r.batch, cur, nil
}

func (c *Collector) now() time.Time {
	if c.Now == nil {
		return time.Now()
	}
	return c.Now()
}

// reader es una pasada sobre el fichero.
type reader struct {
	c       *Collector
	ctx     context.Context
	env     collect.Env
	since   time.Time
	now     time.Time
	version string
	batch   collect.Batch
	traces  map[string]*trace
}

func (r *reader) read(path string, prev collect.FileCursor) (collect.FileCursor, error) {
	f, err := os.Open(path)
	if err != nil {
		return prev, fmt.Errorf("open vscode telemetry: %w", err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return prev, fmt.Errorf("stat vscode telemetry: %w", err)
	}
	id, err := collect.FileIdentity(path)
	if err != nil {
		return prev, err
	}
	var st fileState
	start := prev.Offset
	if prev.ID != id || info.Size() < prev.Offset {
		start = 0 // otro fichero o truncado: desde el principio
	} else if len(prev.State) > 0 && json.Unmarshal(prev.State, &st) != nil {
		st = fileState{}
	}
	if st.Scanned < start || st.Scanned > info.Size() {
		st = fileState{Scanned: start}
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return prev, fmt.Errorf("seek vscode telemetry: %w", err)
	}
	r.traces = map[string]*trace{}
	br := bufio.NewReaderSize(f, 64*1024)
	off := start
	for {
		b, err := br.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			break // una última línea sin '\n' aún se está escribiendo
		}
		if err != nil {
			return prev, fmt.Errorf("read vscode telemetry: %w", err)
		}
		at := off
		off += int64(len(b))
		// Lo ya leído en pasadas anteriores solo se relee para reconstruir las
		// trazas que quedaron abiertas.
		r.line(bytes.TrimRight(b, "\r\n"), at, at >= st.Scanned, st.Pending)
	}
	next := fileState{Scanned: off}
	held := off
	for tid, t := range r.traces {
		last := t.calls[len(t.calls)-1].l.EndTime.T
		if r.now.Sub(last) >= r.c.staleAfter() {
			r.emit(tid, t) // VS Code se cerró a mitad del turno: sin su raíz
			continue
		}
		next.Pending = append(next.Pending, tid)
		held = min(held, t.calls[0].offset)
	}
	slices.Sort(next.Pending)
	raw, err := json.Marshal(next)
	if err != nil {
		return prev, fmt.Errorf("encode vscode cursor: %w", err)
	}
	return collect.FileCursor{Offset: held, Size: info.Size(), ID: id, State: raw}, nil
}

func (c *Collector) staleAfter() time.Duration {
	if c.StaleAfter <= 0 {
		return StaleAfter
	}
	return c.StaleAfter
}

// line procesa una línea. fresh es false si ya se leyó en una pasada anterior:
// entonces solo cuentan los spans de las trazas que siguen abiertas, sin
// volver a contar malformados.
func (r *reader) line(b []byte, offset int64, fresh bool, pending []string) {
	if len(bytes.TrimSpace(b)) == 0 {
		return
	}
	l, kind := parseLine(b)
	if !fresh && (kind != kindChat && kind != kindInvoke || !slices.Contains(pending, l.TraceID)) {
		return
	}
	switch kind {
	case kindBadJSON:
		r.malformed(malformedJSON)
	case kindBad:
		r.malformed(malformedLine)
	case kindChat:
		r.chat(l, offset, fresh)
	case kindInvoke:
		r.invoke(l)
	}
}

func (r *reader) malformed(reason string) {
	r.batch.Read++
	r.batch.AddMalformed(reason)
}

// chat valida una llamada y la emite (sin traza padre) o la retiene en su
// traza.
func (r *reader) chat(l line, offset int64, count bool) {
	a := l.Attributes
	bad := func(reason string) {
		if count {
			r.malformed(reason)
		}
	}
	// Doble conteo (D60): las llamadas de Copilot CLI se leen de su BD.
	if (l.Resource != nil && l.Resource.Service == copilotCLIService) || a.AgentName == copilotCLIAgent {
		return
	}
	in, okIn, errIn := intOf(a.Input)
	out, okOut, errOut := intOf(a.Output)
	cache, _, errCache := intOf(a.CacheRead)
	nano, okNano, errNano := intOf(a.NanoAIU)
	switch {
	case errIn != nil || errOut != nil || errCache != nil || errNano != nil:
		bad(malformedField)
		return
	case !okNano && a.AgentName == nesAgent:
		return // sugerencias de edición: sin coste (comprobado en P1.5)
	case okNano && nano == 0:
		return // llamadas auxiliares gratuitas (D58)
	case !okIn || !okOut:
		bad(malformedUsage)
		return
	case !okNano:
		bad(malformedNano)
		return
	case nano < 0:
		bad(malformedNegNano)
		return
	case in < cache:
		bad(malformedCache)
		return
	case !l.EndTime.OK || !l.StartTime.OK:
		bad(malformedTime)
		return
	case l.EndTime.T.Before(r.since):
		return
	}
	cl := call{offset: offset, l: l, nano: nano, in: in, out: out, cache: cache}
	if l.Parent == nil || l.Parent.SpanID == "" {
		r.translate(cl, nil, nil)
		return
	}
	t := r.trace(l.TraceID)
	t.calls = append(t.calls, cl)
}

func (r *reader) trace(id string) *trace {
	t := r.traces[id]
	if t == nil {
		t = &trace{subagents: map[string]bool{}}
		r.traces[id] = t
	}
	return t
}

// invoke registra un invoke_agent: anidado = subagente; raíz = cierra el turno
// y emite sus llamadas.
func (r *reader) invoke(l line) {
	t, ok := r.traces[l.TraceID]
	if l.Parent != nil && l.Parent.SpanID != "" {
		r.trace(l.TraceID).subagents[l.SpanID] = true
		return
	}
	if !ok {
		return // turno sin llamadas de pago
	}
	t.root = &l
	r.emit(l.TraceID, t)
}

// emit traduce las llamadas de una traza y la cierra.
func (r *reader) emit(id string, t *trace) {
	delete(r.traces, id)
	slices.SortFunc(t.calls, func(a, b call) int { return a.l.StartTime.T.Compare(b.l.StartTime.T) })
	userDone := false
	for _, cl := range t.calls {
		init := r.initiator(cl, t, &userDone)
		r.translate(cl, t.root, init)
	}
}

// initiator (D89, 04 § Copilot en VS Code): compactación por el nombre interno
// de la llamada; subagente por el nombre o por colgar de un invoke_agent
// anidado; la primera llamada (no reintento) bajo la raíz del turno es la de
// la persona; el resto, agent. Sin la raíz no se sabe quién abrió el turno.
func (r *reader) initiator(cl call, t *trace, userDone *bool) *string {
	name, parent := cl.l.Attributes.AgentName, cl.l.Parent.SpanID
	var v string
	switch {
	case strings.HasPrefix(name, compactionPrefix):
		v = initiatorCompacted
	case strings.HasPrefix(name, subagentPrefix) || t.subagents[parent]:
		v = initiatorSubagent
	case t.root != nil && parent == t.root.SpanID && !*userDone && !strings.HasPrefix(name, retryPrefix):
		*userDone = true
		v = initiatorUser
	default:
		v = initiatorAgent
	}
	return &v
}

// translate pasa una llamada a evento.
func (r *reader) translate(cl call, root *line, initiator *string) {
	a := cl.l.Attributes
	if initiator == nil {
		switch {
		case strings.HasPrefix(a.AgentName, compactionPrefix):
			v := initiatorCompacted
			initiator = &v
		case strings.HasPrefix(a.AgentName, subagentPrefix):
			v := initiatorSubagent
			initiator = &v
		}
	}
	session := a.ChatSession
	if session == "" && root != nil {
		session = root.Attributes.ChatSession
	}
	if session == "" {
		r.malformed(malformedSession)
		return
	}
	model := a.ResponseModel
	if model == "" {
		model = a.RequestModel
	}
	if model == "" {
		r.malformed(malformedModel)
		return
	}
	id, err := event.ID(Kind, cl.l.TraceID, cl.l.SpanID)
	if err != nil {
		r.malformed(malformedEventID)
		return
	}
	r.batch.Read++
	at := cl.l.EndTime.T
	dur := int(cl.l.EndTime.T.Sub(cl.l.StartTime.T).Milliseconds())
	credits := float64(cl.nano) / nanoPerCredit
	branch := ""
	if root != nil {
		branch = root.Attributes.Branch
	}
	folderSession := session
	if a.ParentSession != "" {
		folderSession = a.ParentSession
	}
	version := r.version
	if cl.l.Resource != nil && cl.l.Resource.Version != "" {
		version = cl.l.Resource.Version
	}
	ev := event.UsageEvent{
		Schema:     event.SchemaVersion,
		EventID:    id,
		OccurredAt: at,
		DurationMs: durationOrNil(dur),
		Tool:       event.Tool{Kind: Kind, Version: nullable(version)},
		ParserRev:  ParserRev,
		Session:    event.Session{ExternalID: session, ParentExternalID: nullable(a.ParentSession)},
		Provider:   event.Provider{Raw: providerCopilot},
		Model:      event.Model{Raw: model},
		Tokens: event.Tokens{
			// input_tokens incluye la caché (comprobado con fichero real en
			// P1.5); el contrato la quiere aparte. VS Code no desglosa el
			// razonamiento: va en output (D111).
			Input: int(cl.in - cl.cache), Output: int(cl.out), CacheRead: int(cl.cache),
		},
		Speed:        "standard",
		Reported:     event.Reported{Credits: &credits},
		Context:      r.context(folderSession, branch, at),
		Initiator:    initiatorOrNil(initiator),
		Effort:       effort(a.RequestOptions.Effort),
		ContextLimit: contextLimit(a.MaxPrompt),
	}
	r.batch.Events = append(r.batch.Events, ev)
}

// context resuelve repo y ruta desde la carpeta del workspace; la rama es la
// del invoke_agent raíz y, si no viene, la del reflog (D66). Sin carpeta
// (ventana vacía, remoto) solo queda la rama del span.
func (r *reader) context(session, branch string, at time.Time) event.Context {
	ctx := translate.ResolveContext(r.ctx, r.env.Machine(), r.c.folder(r.env, session), branch, at)
	if ctx.Branch == nil && branch != "" && branch != "HEAD" {
		ctx.Branch = &branch
	}
	return ctx
}

func durationOrNil(ms int) event.UsageEventDurationMs {
	if ms < 0 {
		return nil
	}
	return &ms
}

func initiatorOrNil(v *string) *event.UsageEventInitiator {
	if v == nil {
		return nil
	}
	return event.NewInitiator(*v)
}

// contextLimit es el prompt máximo que Copilot permite para el modelo (D107).
func contextLimit(n *json.Number) event.UsageEventContextLimit {
	v, ok, err := intOf(n)
	if !ok || err != nil || v <= 0 {
		return nil
	}
	i := int(v)
	return &i
}

// effort normaliza reasoning effort (D89); otros valores → nulo.
func effort(v string) *event.UsageEventEffort {
	switch v {
	case "low", "medium", "high", "max":
		return event.NewEffort(v)
	}
	return nil
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// Activity mira si desde since se han escrito spans con atributos gen_ai.*
// (no de NES): las métricas se escriben aunque no se use el chat y no
// cuentan (D104). No decodifica las líneas: solo busca las claves y lee la
// hora de fin.
func (c *Collector) Activity(env collect.Env, since time.Time) bool {
	p := File(env.ForgeHome)
	info, err := os.Stat(p)
	if err != nil || !info.ModTime().After(since) {
		return false
	}
	f, err := os.Open(p)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 16<<20)
	for sc.Scan() {
		b := sc.Bytes()
		if !isUsageSpanLine(b) {
			continue
		}
		var s struct {
			EndTime hrTime `json:"endTime"`
		}
		if json.Unmarshal(b, &s) == nil && s.EndTime.OK && s.EndTime.T.After(since) {
			return true
		}
	}
	return false
}

// AfterCommit trunca el fichero cuando se ha consumido entero, pasa de
// TruncateSize y lleva TruncateIdle sin escribirse (D65). El ejecutor solo lo
// llama tras una pasada aceptada sin malformados (D104). VS Code escribe en
// modo append: tras truncar sigue escribiendo desde el principio.
func (c *Collector) AfterCommit(_ context.Context, env collect.Env, cur collect.Cursor) (collect.Cursor, bool, error) {
	p := File(env.ForgeHome)
	fc, ok := cur.Files[p]
	if !ok || fc.Offset != fc.Size || fc.Size < c.TruncateSize {
		return cur, false, nil
	}
	var st fileState
	if len(fc.State) > 0 && json.Unmarshal(fc.State, &st) == nil && len(st.Pending) > 0 {
		return cur, false, nil
	}
	f, err := os.OpenFile(p, os.O_WRONLY, 0)
	if err != nil {
		return cur, false, fmt.Errorf("open vscode telemetry for truncation: %w", err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return cur, false, fmt.Errorf("stat vscode telemetry: %w", err)
	}
	// Si cambió desde la lectura (VS Code escribió) o se escribió hace poco,
	// no se trunca: se reintenta en otra pasada.
	if info.Size() != fc.Size || c.now().Sub(info.ModTime()) < c.TruncateIdle {
		return cur, false, nil
	}
	// Carrera aceptada (D187): lo que VS Code añada entre el Stat y el
	// Truncate se pierde. VS Code no bloquea el fichero, así que no hay forma
	// atómica de evitarlo; solo ocurre con el fichero grande, leído entero y
	// TruncateIdle sin escribirse, en una ventana de microsegundos.
	if c.BeforeTruncate != nil {
		c.BeforeTruncate()
	}
	if err := f.Truncate(0); err != nil {
		return cur, false, fmt.Errorf("truncate vscode telemetry: %w", err)
	}
	cur.SetFile(p, collect.FileCursor{ID: fc.ID})
	return cur, true, nil
}
