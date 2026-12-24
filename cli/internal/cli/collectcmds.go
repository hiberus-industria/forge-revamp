package cli

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// findCollector busca el recolector de --tool con un error que lista los
// disponibles.
func findCollector(reg collect.Registry, tool string) (collect.Collector, error) {
	if c, ok := reg.Find(tool); ok {
		return c, nil
	}
	known := strings.Join(reg.Kinds(), ", ")
	if known == "" {
		known = "ninguno en esta versión"
	}
	return nil, fmt.Errorf("no hay recolector %q (disponibles: %s)", tool, known)
}

// resyncKinds son las herramientas cuyo diario se puede volver a traducir.
func resyncKinds() []string {
	var out []string
	for _, t := range translate.Tools(nil) {
		out = append(out, t.Kinds...)
	}
	return out
}

func newResyncCmd() *cobra.Command {
	var tool, since string
	kinds := strings.Join(resyncKinds(), ", ")
	cmd := &cobra.Command{
		Use:   "resync --tool X --since AAAA-MM-DD",
		Short: "Vuelve a traducir lo que envió una herramienta desde una fecha (lo hace el daemon en su próxima pasada)",
		Long: "Lee otra vez el diario de este equipo desde el inicio de ese día (Europe/Madrid), que guarda 30 días, " +
			"con las reglas de esta versión de Forge (D56). Lo ya enviado no se duplica: solo se corrige.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) (err error) {
			if !slices.Contains(resyncKinds(), tool) {
				return fmt.Errorf("--tool %q no es una herramienta de Forge (disponibles: %s)", tool, kinds)
			}
			now := time.Now()
			from, err := resyncSince(since, now)
			if err != nil {
				return err
			}
			l, err := openLocal()
			if err != nil {
				return err
			}
			db, err := statedb.Open(cmd.Context(), l.home.StateDB())
			if err != nil {
				return err
			}
			defer func() { err = errors.Join(err, db.Close()) }()
			if err := translate.RequestResync(cmd.Context(), db, translate.Resync{Kind: tool, Since: from}, now); err != nil {
				return err
			}
			_, _ = fmt.Fprintf(cmd.OutOrStdout(), "Relectura de %s desde el %s anotada: el daemon la hará en su próxima pasada.\n",
				harnesscfg.DisplayName(tool), from.In(translate.Madrid).Format("02/01/2006"))
			return nil
		},
	}
	cmd.Flags().StringVar(&tool, "tool", "", "herramienta: "+kinds)
	cmd.Flags().StringVar(&since, "since", "", "fecha desde la que releer (AAAA-MM-DD), como mucho hace 30 días")
	_ = cmd.MarkFlagRequired("tool")
	_ = cmd.MarkFlagRequired("since")
	return cmd
}

// resyncSince es el inicio de ese día, si el diario llega hasta él.
func resyncSince(since string, now time.Time) (time.Time, error) {
	from, err := translate.ParseSince(since)
	if err != nil {
		return time.Time{}, fmt.Errorf("--since %q no es una fecha AAAA-MM-DD válida", since)
	}
	if from.After(now) {
		return time.Time{}, errors.New("--since no puede ser una fecha futura")
	}
	today, err := translate.ParseSince(now.In(translate.Madrid).Format(time.DateOnly))
	if err != nil {
		return time.Time{}, err
	}
	if oldest := today.In(translate.Madrid).AddDate(0, 0, -journal.Keep); from.Before(oldest) {
		return time.Time{}, fmt.Errorf("el diario guarda %d días: --since puede ser, como pronto, %s", journal.Keep, oldest.Format(time.DateOnly))
	}
	return from, nil
}

func newDebugCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "debug",
		Short: "Diagnóstico local de las fuentes de los harnesses (no envía nada)",
		Args:  cobra.NoArgs,
	}
	cmd.AddCommand(newDebugSchemaCmd(), newDebugFixturesCmd())
	return cmd
}

func newDebugSchemaCmd() *cobra.Command {
	var tool string
	cmd := &cobra.Command{
		Use:   "schema --tool X",
		Short: "Vuelca solo la estructura de la fuente (sin ningún valor) en ~/forge/diagnostics",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			c, err := findCollector(collectors(), tool)
			if err != nil {
				return err
			}
			d, ok := c.(collect.SchemaDumper)
			if !ok {
				return fmt.Errorf("el recolector %s no sabe volcar su estructura", c.Kind())
			}
			l, err := openLocal()
			if err != nil {
				return err
			}
			env := l.collectEnv()
			det := c.Detect(env)
			if !det.Installed {
				return fmt.Errorf("%s no está instalado en este equipo", c.Kind())
			}
			sources, err := d.Schema(cmd.Context(), env)
			if err != nil {
				return err
			}
			path, err := schema.Write(l.home.Diagnostics(), schema.Report{
				Tool: c.Kind(), HarnessVersion: det.Version, GeneratedAt: time.Now().UTC(), Sources: sources,
			})
			if err != nil {
				return err
			}
			_, _ = fmt.Fprintf(cmd.OutOrStdout(), "Estructura de %s guardada en %s\nSolo contiene nombres de campos, tipos y recuentos. Revísala antes de adjuntarla a la incidencia.\n", c.Kind(), path)
			return nil
		},
	}
	cmd.Flags().StringVar(&tool, "tool", "", "recolector (tool.kind)")
	_ = cmd.MarkFlagRequired("tool")
	return cmd
}

func newDebugFixturesCmd() *cobra.Command {
	var tool string
	cmd := &cobra.Command{
		Use:   "fixtures --tool X",
		Short: "Extrae muestras anonimizadas (sin contenido) en ~/forge/diagnostics para los tests",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			c, err := findCollector(collectors(), tool)
			if err != nil {
				return err
			}
			x, ok := c.(collect.FixtureExtractor)
			if !ok {
				return fmt.Errorf("el recolector %s no sabe extraer fixtures", c.Kind())
			}
			l, err := openLocal()
			if err != nil {
				return err
			}
			env := l.collectEnv()
			if !c.Detect(env).Installed {
				return fmt.Errorf("%s no está instalado en este equipo", c.Kind())
			}
			dir := filepath.Join(l.home.Diagnostics(),
				fmt.Sprintf("fixtures-%s-%s", c.Kind(), time.Now().UTC().Format("20060102T150405Z")))
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return fmt.Errorf("create %s: %w", dir, err)
			}
			files, err := x.Fixtures(cmd.Context(), env, dir)
			if err != nil {
				return err
			}
			_, _ = fmt.Fprintf(cmd.OutOrStdout(), "%s anonimizados en %s\nRevísalos antes de compartirlos.\n",
				theme.Count(int64(len(files)), "fichero", "ficheros"), dir)
			return nil
		},
	}
	cmd.Flags().StringVar(&tool, "tool", "", "recolector (tool.kind)")
	_ = cmd.MarkFlagRequired("tool")
	return cmd
}
