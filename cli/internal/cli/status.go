package cli

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"slices"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/tui"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

func newStatusCmd(version string) *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Estado de la sesión, del daemon y del envío",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) (err error) {
			l, err := openLocal()
			if err != nil {
				return err
			}
			db, err := statedb.Open(cmd.Context(), l.home.StateDB())
			if err != nil {
				return err
			}
			defer func() { err = errors.Join(err, db.Close()) }()
			s, err := readStatus(cmd.Context(), l, db, version)
			if err != nil {
				return err
			}
			theme.Print(os.Stdout, tui.RenderStatus(theme.Detect(os.Stdout), s, time.Now()))
			return nil
		},
	}
}

// readStatus lee el estado local, sin red (08 § Comandos).
func readStatus(ctx context.Context, l local, db *sql.DB, version string) (tui.Status, error) {
	var s tui.Status
	if l.server != config.DefaultServerURL {
		s.Server = l.server
	}
	c, err := l.credentials().Load()
	switch {
	case err == nil:
		s.LoggedIn, s.Name, s.Email = true, c.Name, c.Email
		if c.For(l.server) != nil {
			s.Server, s.SessionServer = l.server, c.ServerURL
		}
	case errors.Is(err, credentials.ErrUnreadable):
		s.Unreadable = true
	case !errors.Is(err, credentials.ErrNotLoggedIn):
		return s, err
	}
	if s.DeviceID, err = optional(device.ID(ctx, db)); err != nil {
		return s, err
	}
	if s.Blocked, err = queue.ReadBlocked(ctx, db); err != nil {
		return s, err
	}
	stats, err := queue.New(db).Stats(ctx)
	if err != nil {
		return s, err
	}
	s.Pending, s.DeadLetter = stats.Pending, stats.DeadLetter
	if s.Running, err = service.Held(l.home.DaemonLock()); err != nil {
		return s, err
	}
	if s.LastPass, err = optionalTime(statedb.Get(ctx, db, daemon.LastPassKey)); err != nil {
		return s, err
	}
	if s.LastSent, err = optionalTime(statedb.Get(ctx, db, daemon.LastSentKey)); err != nil {
		return s, err
	}
	report, err := activation.LoadReport(ctx, db)
	if err != nil {
		return s, err
	}
	stage, err := activation.Load(ctx, db, version)
	if err != nil {
		return s, err
	}
	s.Activation = report.News(time.Now())
	if !stage.Pending { // ya no lo intenta: la persona dijo que no
		s.Activation.Port = ""
		s.Activation.Tools = slices.DeleteFunc(s.Activation.Tools, func(t activation.Tool) bool {
			return t.State == activation.Waiting || t.State == activation.Failed
		})
	}
	// El gasto y los días sin confirmar salen de la caché del daemon (sin red).
	if file, err := ctxcache.New(l.home.State()).Read(); err == nil {
		if e := file.General(); e != nil {
			s.Context, s.ContextAt = &e.Context, e.FetchedAt
		}
	}
	if !stage.Collecting { // los recolectores ya no leen: su estado no dice nada
		return s, nil
	}
	states, err := collect.ListStates(ctx, db)
	if err != nil {
		return s, err
	}
	for _, st := range states {
		if st.Detected {
			s.Collectors = append(s.Collectors, tui.Collector{Kind: st.Kind, Version: st.HarnessVersion, Status: st.Status, Since: st.StatusSince})
		}
	}
	return s, nil
}

// optional deja vacío un ajuste que falta o el id de un equipo sin registrar.
func optional(v string, err error) (string, error) {
	if errors.Is(err, statedb.ErrNotFound) || errors.Is(err, device.ErrNotRegistered) {
		return "", nil
	}
	return v, err
}

func optionalTime(v string, err error) (time.Time, error) {
	v, err = optional(v, err)
	if err != nil || v == "" {
		return time.Time{}, err
	}
	t, perr := time.Parse(time.RFC3339, v)
	if perr != nil {
		return time.Time{}, nil //nolint:nilerr // un ajuste corrupto no impide ver el estado
	}
	return t, nil
}
