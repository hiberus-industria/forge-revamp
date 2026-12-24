// Translate hace una pasada del traductor de Copilot sobre un ~/forge de prueba, con el
// lector de su fichero, y escribe en JSON los usos que lleva traducidos, uno por línea y
// antes de filtrar por canal. Lo usa la batería de tools/otlp-viability, donde Copilot va
// con una clave propia, que Forge no registra (D58).
//
//	translate <carpeta> <adelanto> <reposo>
//
// El adelanto pone el reloj por delante: con más de 24 h, salen también las llamadas que
// esperan su carpeta. El reposo es lo que espera sin nada nuevo para vaciar el fichero.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		slog.Error("translate", "error", err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) (err error) {
	if len(args) != 3 {
		return errors.New("usage: translate <folder> <ahead> <idle>")
	}
	ahead, aerr := time.ParseDuration(args[1])
	idle, ierr := time.ParseDuration(args[2])
	if err := errors.Join(aerr, ierr); err != nil {
		return fmt.Errorf("parse times: %w", err)
	}
	ctx := context.Background()
	h := home.At(args[0])
	if err := h.Ensure(); err != nil {
		return err
	}
	db, err := statedb.Open(ctx, h.StateDB())
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	user, err := os.UserHomeDir()
	if err != nil {
		return fmt.Errorf("resolve user home: %w", err)
	}
	t := translate.Copilot(idle)
	r := translate.NewRunner(translate.Config{
		DB: db, Dir: h.Telemetry(), Tools: []translate.Tool{t}, Log: slog.Default(),
		Env: collect.Env{UserHome: user, Git: gitctx.NewResolver(user, nil)},
	})
	r.SetClock(func() time.Time { return time.Now().Add(ahead) })
	var all []api.Channel
	for _, kind := range t.Kinds {
		all = append(all, api.Channel{ToolKind: kind, Provider: channels.AnyProvider})
	}
	if _, err := r.Pass(ctx, t, channels.NewFilter(all), false); err != nil {
		return err
	}
	rows, err := db.QueryContext(ctx, "SELECT payload FROM outbox ORDER BY seq")
	if err != nil {
		return fmt.Errorf("read translated usage: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var payload []byte
		if err := rows.Scan(&payload); err != nil {
			return fmt.Errorf("scan translated usage: %w", err)
		}
		if _, err := fmt.Fprintf(out, "%s\n", payload); err != nil {
			return fmt.Errorf("print usage: %w", err)
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate translated usage: %w", err)
	}
	return nil
}
