package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// Ingester es la parte de la API que usa el emisor.
type Ingester interface {
	Ingest(ctx context.Context, events []json.RawMessage) (api.IngestResult, error)
}

// Motivos de bloqueo del envío: los tres únicos (D216). La cola se conserva.
const (
	BlockedSessionExpired = "session_expired" // invalid_grant o sin credenciales: forge login
	BlockedDeviceRevoked  = "forbidden"       // dispositivo no autorizado: forge login da de alta otro
	BlockedNoAccess       = "no_access"       // cuenta sin rol de Forge: pedirlo y, después, forge login
)

// NoAccessText dice qué pasa y qué hacer con una cuenta sin acceso; después de
// tener el rol hace falta forge login. Lo usan el login, status, setup y doctor.
const NoAccessText = "Tu cuenta no tiene acceso a Forge: pide el rol forge-user a quien gestiona Forge"

// BlockReason dice si un fallo de la API para el envío y por qué; vacío si se
// reintenta (red, 5xx, 401 tras renovar el token, 403 sin type conocido…).
func BlockReason(err error) string {
	switch {
	case errors.Is(err, api.ErrSessionExpired):
		return BlockedSessionExpired
	case errors.Is(err, api.ErrDeviceNotAllowed):
		return BlockedDeviceRevoked
	case errors.Is(err, api.ErrNoAccess):
		return BlockedNoAccess
	}
	return ""
}

// Errores esperados del envío (D128).
var (
	// ErrBlocked: el envío está parado hasta un nuevo login.
	ErrBlocked = errors.New("sending is blocked")
	// ErrBackoff: aún no toca reintentar tras un fallo.
	ErrBackoff = errors.New("sending is backing off")
)

// Blocked es el bloqueo guardado en settings.
type Blocked struct {
	Reason string    `json:"reason"`
	Detail string    `json:"detail,omitempty"`
	Since  time.Time `json:"since"`
}

const blockedKey = "send_blocked"

// Backoff exponencial: 30 s, 1 min, 2 min… hasta 15 min.
const (
	backoffBase = 30 * time.Second
	backoffMax  = 15 * time.Minute
)

// Backoff decide cuándo toca reintentar tras un fallo. Vive en memoria: al
// reiniciar el daemon se reintenta enseguida.
type Backoff struct {
	failures int
	retryAt  time.Time
}

// Ready dice si ya toca intentarlo.
func (b *Backoff) Ready(now time.Time) bool { return !now.Before(b.retryAt) }

// Reset lo deja como nuevo, tras un intento que fue bien.
func (b *Backoff) Reset() { *b = Backoff{} }

// Fail programa el siguiente intento: Retry-After en un 429 y, si no, el
// doble de espera que la vez anterior.
func (b *Backoff) Fail(now time.Time, cause error) {
	var he *api.HTTPError
	if errors.As(cause, &he) && he.Status == http.StatusTooManyRequests {
		b.retryAt = now.Add(he.RetryAfter)
		return
	}
	b.failures++
	d := backoffBase << min(b.failures-1, 10)
	b.retryAt = now.Add(min(d, backoffMax))
}

// Sender vacía la cola hacia la API.
type Sender struct {
	q       *Queue
	db      *sql.DB
	api     Ingester
	now     func() time.Time
	backoff Backoff
}

// NewSender crea un emisor.
func NewSender(db *sql.DB, q *Queue, ing Ingester) *Sender {
	return &Sender{q: q, db: db, api: ing, now: time.Now}
}

// FlushResult resume un vaciado.
type FlushResult struct {
	Batches    int
	Accepted   int
	Duplicated int
	Superseded int
	Rejected   int
}

// Flush envía lotes hasta vaciar la cola o fallar. Devuelve ErrBlocked si el
// envío está parado, ErrBackoff si aún no toca reintentar, o el error del
// envío (sin red, 5xx…) tras programar el siguiente intento.
func (s *Sender) Flush(ctx context.Context) (FlushResult, error) {
	var res FlushResult
	if b, err := s.Blocked(ctx); err != nil {
		return res, err
	} else if b != nil {
		return res, fmt.Errorf("%w: %s", ErrBlocked, b.Reason)
	}
	if !s.backoff.Ready(s.now()) {
		return res, ErrBackoff
	}
	for {
		batch, err := s.q.Peek(ctx, MaxBatch)
		if err != nil {
			return res, err
		}
		if len(batch) == 0 {
			return res, nil
		}
		deviceID, err := device.ID(ctx, s.db)
		if err != nil {
			return res, err
		}
		payloads, err := stamp(batch, deviceID)
		if err != nil {
			return res, err
		}
		out, err := s.api.Ingest(ctx, payloads)
		if err != nil {
			replaced, err := s.fail(ctx, batch, deviceID, err)
			if replaced {
				continue // el mismo lote, con el dispositivo nuevo
			}
			return res, err
		}
		dead := make([]DeadLetter, len(out.Rejected))
		for i, r := range out.Rejected {
			dead[i] = DeadLetter{Index: r.Index, Reason: r.Reason, Detail: r.Detail}
		}
		if err := s.q.Settle(ctx, batch, dead); err != nil {
			return res, err
		}
		s.backoff.Reset()
		res.Batches++
		res.Accepted += out.Accepted
		res.Duplicated += out.Duplicated
		res.Superseded += out.Superseded
		res.Rejected += len(out.Rejected)
	}
}

// stamp prepara el lote con el deviceId vigente, sea cual sea el que hubiera al
// encolar: forge login puede dar de alta otro con usos pendientes (D123).
func stamp(batch []Item, deviceID string) ([]json.RawMessage, error) {
	id, err := json.Marshal(deviceID)
	if err != nil {
		return nil, fmt.Errorf("encode device id: %w", err)
	}
	out := make([]json.RawMessage, len(batch))
	for i, it := range batch {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(it.Payload, &fields); err != nil {
			return nil, fmt.Errorf("decode queued event %s: %w", it.EventID, err)
		}
		fields["deviceId"] = id
		if out[i], err = json.Marshal(fields); err != nil {
			return nil, fmt.Errorf("encode queued event %s: %w", it.EventID, err)
		}
	}
	return out, nil
}

// fail decide qué hacer con un lote que no se ha podido enviar (08 § Daemon).
// replaced dice que el dispositivo rechazado ya no es el registrado: se puede
// repetir enseguida.
func (s *Sender) fail(ctx context.Context, batch []Item, deviceID string, cause error) (replaced bool, err error) {
	if BlockReason(cause) != "" {
		stopped, err := Stop(ctx, s.db, deviceID, cause, s.now())
		return !stopped && err == nil, errors.Join(cause, err)
	}
	var he *api.HTTPError
	if errors.As(cause, &he) && rejectsBatch(he.Status) {
		// Reintentar el lote entero no cambia nada y bloquearía la cola. Se
		// aparta con su motivo.
		dead := make([]DeadLetter, len(batch))
		for i := range batch {
			dead[i] = DeadLetter{Index: i, Reason: fmt.Sprintf("http_%d", he.Status), Detail: he.Problem.Detail}
		}
		return false, errors.Join(cause, s.q.Settle(ctx, batch, dead))
	}
	s.backoff.Fail(s.now(), cause)
	return false, cause
}

// rejectsBatch dice si el estado es un rechazo de Forge al lote entero (400,
// 413, 415…). 404, 408 y 403 los puede dar el proxy durante un despliegue; 401
// y 429 pasan solos.
func rejectsBatch(status int) bool {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound,
		http.StatusRequestTimeout, http.StatusTooManyRequests:
		return false
	}
	return status >= 400 && status < 500
}

// Stop para el envío por un fallo de los que lo paran (BlockReason), del envío o
// del heartbeat. No lo para si el servidor rechazó un dispositivo que ya no es
// el registrado: forge login acaba de dar de alta otro y de reanudar el envío.
func Stop(ctx context.Context, db *sql.DB, deviceID string, cause error, now time.Time) (stopped bool, err error) {
	reason := BlockReason(cause)
	if reason == BlockedDeviceRevoked {
		current, err := device.ID(ctx, db)
		if err != nil {
			return false, err
		}
		if current != deviceID {
			return false, nil
		}
	}
	return true, Block(ctx, db, reason, cause, now)
}

// Block guarda el envío como parado con un motivo.
func Block(ctx context.Context, db *sql.DB, reason string, cause error, now time.Time) error {
	b := Blocked{Reason: reason, Detail: cause.Error(), Since: now.UTC()}
	raw, err := json.Marshal(b)
	if err != nil {
		return fmt.Errorf("encode blocked state: %w", err)
	}
	return statedb.Set(ctx, db, blockedKey, string(raw))
}

// Blocked devuelve el bloqueo vigente, o nil si se puede enviar.
func (s *Sender) Blocked(ctx context.Context) (*Blocked, error) { return ReadBlocked(ctx, s.db) }

// ReadBlocked lee el bloqueo de settings (lo usan status, doctor y statusline).
func ReadBlocked(ctx context.Context, db *sql.DB) (*Blocked, error) {
	raw, err := statedb.Get(ctx, db, blockedKey)
	if errors.Is(err, statedb.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var b Blocked
	if err := json.Unmarshal([]byte(raw), &b); err != nil {
		return nil, fmt.Errorf("decode blocked state: %w", err)
	}
	return &b, nil
}

// Unblock reanuda el envío (lo llama forge login, P1.3b2).
func Unblock(ctx context.Context, db *sql.DB) error { return statedb.Delete(ctx, db, blockedKey) }
