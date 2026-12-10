package claudecode

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
)

// line es la lista blanca de una línea de transcript (04 § Claude Code,
// principio 7). No hay ningún campo de contenido: ni message.content,
// toolUseResult, attachment.content/stdout ni attachment.sent.turns. Las
// líneas api-request, last-prompt, ai-title, queue-operation… se descartan
// por su type sin mirar nada más. Un test falla si aparece un campo de
// contenido en estos structs.
type line struct {
	Type             string      `json:"type"`
	UUID             string      `json:"uuid"`
	ParentUUID       string      `json:"parentUuid"`
	Timestamp        string      `json:"timestamp"`
	SessionID        string      `json:"sessionId"`
	Version          string      `json:"version"`
	Cwd              string      `json:"cwd"`
	GitBranch        string      `json:"gitBranch"`
	Entrypoint       string      `json:"entrypoint"`
	RequestID        string      `json:"requestId"`
	Effort           string      `json:"effort"`
	IsMeta           bool        `json:"isMeta"`
	IsCompactSummary bool        `json:"isCompactSummary"`
	Origin           *origin     `json:"origin"`
	Message          *message    `json:"message"`
	Attachment       *attachment `json:"attachment"`
}

// origin.kind de una línea user: human, peer, task-notification, coordinator…
type origin struct {
	Kind string `json:"kind"`
}

type message struct {
	ID    string `json:"id"`
	Model string `json:"model"`
	Usage *usage `json:"usage"`
}

type usage struct {
	InputTokens   *int           `json:"input_tokens"`
	OutputTokens  *int           `json:"output_tokens"`
	CacheRead     int            `json:"cache_read_input_tokens"`
	CacheCreation *int           `json:"cache_creation_input_tokens"`
	CacheDetail   *cacheCreation `json:"cache_creation"`
	OutputDetail  *outputDetail  `json:"output_tokens_details"`
	Speed         string         `json:"speed"`
}

type cacheCreation struct {
	Ephemeral5m *int `json:"ephemeral_5m_input_tokens"`
	Ephemeral1h *int `json:"ephemeral_1h_input_tokens"`
}

type outputDetail struct {
	ThinkingTokens int `json:"thinking_tokens"`
}

// attachment: solo las llamadas model_call de model-calls (D107).
type attachment struct {
	Type   string `json:"type"`
	Source string `json:"source"`
	Sent   *sent  `json:"sent"`
	Came   *came  `json:"came"`
}

// sent: solo el modelo. sent.turns es la conversación y no se lee nunca.
type sent struct {
	Model string `json:"model"`
}

type came struct {
	RequestID string `json:"requestId"`
	IsAborted bool   `json:"isAborted"`
	Usage     *usage `json:"usage"`
}

// Tipos de línea y valores que se leen.
const (
	typeAssistant  = "assistant"
	typeUser       = "user"
	typeAttachment = "attachment"
	modelCall      = "model_call"
	synthetic      = "<synthetic>"
	originHuman    = "human"
	sourceCompact  = "compact"
	entrypointSDK  = "sdk-ts"
)

// Motivos de descarte (sin valores).
const (
	malformedJSON        = "invalid_json"
	malformedField       = "invalid_field"
	malformedTimestamp   = "invalid_timestamp"
	malformedMessageID   = "missing_message_id"
	malformedModel       = "missing_model"
	malformedUsage       = "missing_usage"
	malformedSession     = "missing_session_id"
	malformedRequestID   = "missing_request_id"
	malformedReasoning   = "reasoning_exceeds_output"
	malformedCacheWrite  = "cache_write_mismatch"
	malformedEventID     = "invalid_event_id"
	malformedUnpairedCal = "unpaired_model_call"
)

// decode lee una línea. ok = false si no es JSON o un campo de la lista
// blanca tiene otro tipo; typ es el type si se pudo leer.
func decode(raw []byte) (l line, typ string, ok bool) {
	if err := json.Unmarshal(raw, &l); err == nil {
		return l, l.Type, true
	}
	var head struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(raw, &head) != nil {
		return line{}, "", false
	}
	return line{}, head.Type, false
}

// translator acumula la pasada y traduce líneas a eventos.
type translator struct {
	ctx   context.Context
	env   collect.Env
	since time.Time
	batch collect.Batch
	// seen son los eventId de esta pasada: la misma respuesta en dos
	// ficheros (fork de subagente, /btw, resume) sale una vez (el servidor
	// deduplica igualmente).
	seen map[string]bool
}

func newTranslator(ctx context.Context, env collect.Env, since time.Time) *translator {
	return &translator{ctx: ctx, env: env, since: since, seen: map[string]bool{}}
}

// malformed cuenta un registro candidato descartado.
func (t *translator) malformed(reason string) {
	t.batch.Read++
	t.batch.AddMalformed(reason)
}

// badLine trata una línea que no se pudo decodificar: solo cuenta si era un
// registro candidato a consumo (o si ni siquiera es JSON).
func (t *translator) badLine(typ string, calls bool) {
	switch {
	case typ == "":
		t.malformed(malformedJSON)
	case typ == typeAssistant && !calls, typ == typeAttachment && calls:
		t.malformed(malformedField)
	}
}

// occurred lee la marca de tiempo; ok = false si hay que saltar la línea
// (anterior a since, o malformada y ya contada).
func (t *translator) occurred(l *line) (time.Time, bool) {
	at, err := time.Parse(time.RFC3339Nano, l.Timestamp)
	if err != nil {
		t.malformed(malformedTimestamp)
		return time.Time{}, false
	}
	return at.UTC(), !at.Before(t.since)
}

// call es lo común a una línea assistant y a una llamada de model-calls.
type call struct {
	key       []string // partes del eventId tras tool.kind
	model     string
	usage     *usage
	requestID string
	effort    *event.UsageEventEffort
	initiator *event.UsageEventInitiator
}

// emit valida una llamada y añade su evento a la pasada.
func (t *translator) emit(l *line, at time.Time, c call) {
	id, err := event.ID(append([]string{Kind}, c.key...)...)
	if err != nil {
		t.malformed(malformedEventID)
		return
	}
	if t.seen[id] {
		return
	}
	t.seen[id] = true
	t.batch.Read++
	if c.model == "" {
		t.batch.AddMalformed(malformedModel)
		return
	}
	if l.SessionID == "" {
		t.batch.AddMalformed(malformedSession)
		return
	}
	tokens, reason := translateUsage(c.usage)
	if reason != "" {
		t.batch.AddMalformed(reason)
		return
	}
	var version *string
	if l.Version != "" {
		v := l.Version
		version = &v
	}
	t.batch.Events = append(t.batch.Events, event.UsageEvent{
		Schema:     event.SchemaVersion,
		EventID:    id,
		OccurredAt: at,
		Tool:       event.Tool{Kind: Kind, Version: version},
		ParserRev:  ParserRev,
		Session:    event.Session{ExternalID: l.SessionID},
		Provider:   event.Provider{Raw: provider(l.Entrypoint, c.requestID)},
		Model:      event.Model{Raw: c.model},
		Tokens:     tokens,
		Speed:      speed(c.usage),
		Context:    t.context(l.Cwd, l.GitBranch, at),
		Initiator:  c.initiator,
		Effort:     c.effort,
	})
}

// translateUsage pasa usage a tokens del contrato: output sin el
// razonamiento (D111) y escritura de caché por TTL.
func translateUsage(u *usage) (event.Tokens, string) {
	if u == nil || u.InputTokens == nil || u.OutputTokens == nil {
		return event.Tokens{}, malformedUsage
	}
	tk := event.Tokens{Input: *u.InputTokens, Output: *u.OutputTokens, CacheRead: u.CacheRead}
	if u.OutputDetail != nil {
		tk.Reasoning = u.OutputDetail.ThinkingTokens
	}
	if tk.Reasoning > tk.Output {
		return event.Tokens{}, malformedReasoning
	}
	tk.Output -= tk.Reasoning
	d := u.CacheDetail
	switch {
	case d != nil && (d.Ephemeral5m != nil || d.Ephemeral1h != nil):
		if d.Ephemeral5m != nil {
			tk.CacheWrite5M = *d.Ephemeral5m
		}
		if d.Ephemeral1h != nil {
			tk.CacheWrite1H = *d.Ephemeral1h
		}
		if u.CacheCreation != nil && d.Ephemeral5m != nil && d.Ephemeral1h != nil &&
			*u.CacheCreation != tk.CacheWrite5M+tk.CacheWrite1H {
			return event.Tokens{}, malformedCacheWrite
		}
	case u.CacheCreation != nil:
		tk.CacheWrite5M = *u.CacheCreation
	}
	return tk, ""
}

// provider aplica D60: el agente Claude de VS Code (sdk-ts) por el proxy de
// Copilot no trae requestId.
func provider(entrypoint, requestID string) string {
	if entrypoint == entrypointSDK && requestID == "" {
		return "github-copilot"
	}
	return "anthropic"
}

func speed(u *usage) event.UsageEventSpeed {
	if u != nil && u.Speed == "fast" {
		return "fast"
	}
	return "standard"
}

// effort normaliza assistant.effort (D89); otro valor o ausente → nulo.
func effort(v string) *event.UsageEventEffort {
	switch v {
	case "low", "medium", "high", "max":
		return event.NewEffort(v)
	}
	return nil
}

// context resuelve repo, rama y ruta del cwd de la línea. La rama es la que
// apunta Claude Code en la línea; si no la trae (o es HEAD), la del reflog en
// ese momento (D66).
func (t *translator) context(cwd, branch string, at time.Time) event.Context {
	if cwd == "" {
		return event.Context{}
	}
	var gc gitctx.Context
	if t.env.Git != nil {
		gc, _ = t.env.Git.Resolve(t.ctx, cwd)
	}
	if gc.Path == "" {
		gc.Path, gc.PathKind = gitctx.NormalizePath(cwd, t.env.UserHome)
	}
	out := event.Context{Path: strPtr(gc.Path), Repo: strPtr(gc.Repo)}
	if gc.PathKind != "" {
		out.PathKind = event.NewPathKind(gc.PathKind)
	}
	if branch == "" || branch == "HEAD" {
		branch, _ = gc.BranchAt(at)
	}
	out.Branch = strPtr(branch)
	return out
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// lastVersion lee el campo version de la última línea que lo tenga en los
// últimos 64 KiB del fichero.
func lastVersion(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	if info, err := f.Stat(); err == nil && info.Size() > 64*1024 {
		_, _ = f.Seek(-64*1024, io.SeekEnd)
	}
	var v string
	r := bufio.NewReader(f)
	for {
		raw, err := r.ReadBytes('\n')
		var head struct {
			Version string `json:"version"`
		}
		if json.Unmarshal(raw, &head) == nil && head.Version != "" {
			v = head.Version
		}
		if err != nil {
			return v
		}
	}
}
