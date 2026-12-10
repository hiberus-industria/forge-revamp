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
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// Ingester es la parte de la API que usa el emisor.
type Ingester interface {
	Ingest(ctx context.Context, events []json.RawMessage) (api.IngestResult, error)
}

// Motivos de bloqueo del envío (08 § Daemon). La cola se conserva.
const (
	BlockedSessionExpired = "session_expired" // 401 sin refresco posible: forge login
	BlockedForbidden      = "forbidden"       // 403: dispositivo revocado o sin rol de Forge
)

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

// Sender vacía la cola hacia la API. El estado de backoff vive en memoria: al
// reiniciar el daemon se reintenta enseguida.
type Sender struct {
	q        *Queue
	db       *sql.DB
	api      Ingester
	now      func() time.Time
	failures int
	retryAt  time.Time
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
	if s.now().Before(s.retryAt) {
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
		payloads := make([]json.RawMessage, len(batch))
		for i, it := range batch {
			payloads[i] = it.Payload
		}
		out, err := s.api.Ingest(ctx, payloads)
		if err != nil {
			return res, s.fail(ctx, batch, err)
		}
		dead := make([]DeadLetter, len(out.Rejected))
		for i, r := range out.Rejected {
			dead[i] = DeadLetter{Index: r.Index, Reason: r.Reason, Detail: r.Detail}
		}
		if err := s.q.Settle(ctx, batch, dead); err != nil {
			return res, err
		}
		s.failures, s.retryAt = 0, time.Time{}
		res.Batches++
		res.Accepted += out.Accepted
		res.Duplicated += out.Duplicated
		res.Superseded += out.Superseded
		res.Rejected += len(out.Rejected)
	}
}

// fail decide qué hacer con un lote que no se ha podido enviar.
func (s *Sender) fail(ctx context.Context, batch []Item, cause error) error {
	var he *api.HTTPError
	switch {
	case errors.Is(cause, api.ErrSessionExpired), errors.Is(cause, api.ErrUnauthorized):
		// Sin sesión renovable (invalid_grant) o 401: el lote sigue en la cola.
		return errors.Join(cause, s.block(ctx, BlockedSessionExpired, cause))
	case errors.Is(cause, api.ErrForbidden):
		return errors.Join(cause, s.block(ctx, BlockedForbidden, cause))
	case errors.As(cause, &he) && he.Status == http.StatusTooManyRequests:
		s.retryAt = s.now().Add(he.RetryAfter)
		return cause
	case errors.As(cause, &he) && he.Status >= 400 && he.Status < 500:
		// El servidor rechaza el lote entero (400, 413, 415…): reintentarlo no
		// cambia nada y bloquearía la cola. Se aparta con su motivo.
		dead := make([]DeadLetter, len(batch))
		for i := range batch {
			dead[i] = DeadLetter{Index: i, Reason: fmt.Sprintf("http_%d", he.Status), Detail: he.Problem.Detail}
		}
		return errors.Join(cause, s.q.Settle(ctx, batch, dead))
	default:
		// Sin red, timeout o 5xx: se reintenta con backoff exponencial.
		s.failures++
		d := backoffBase << min(s.failures-1, 10)
		s.retryAt = s.now().Add(min(d, backoffMax))
		return cause
	}
}

func (s *Sender) block(ctx context.Context, reason string, cause error) error {
	return Block(ctx, s.db, reason, cause, s.now())
}

// Block para el envío con un motivo (también lo usa el heartbeat ante 401/403).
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
