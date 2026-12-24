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

// resyncKind comprueba que --tool se puede releer, por los recolectores o por los
// traductores, según lo que ejecute el daemon.
func resyncKind(tool string) (string, error) {
	if !translating() {
		c, err := findCollector(collectors(), tool)
		if err != nil {
			return "", err
		}
		return c.Kind(), nil
	}
	var known []string
	for _, t := range translate.Tools() {
		known = append(known, t.Kinds...)
	}
	if !slices.Contains(known, tool) {
		return "", fmt.Errorf("no hay traductor %q (disponibles: %s)", tool, strings.Join(known, ", "))
	}
	return tool, nil
}

func newResyncCmd() *cobra.Command {
	var tool, since string
	cmd := &cobra.Command{
		Use:   "resync --tool X --since AAAA-MM-DD",
		Short: "Vuelve a leer un harness desde una fecha (lo hace el daemon en su próxima pasada)",
		Long: "Reinicia el cursor de un recolector y vuelve a leer desde la fecha mientras el harness " +
			"conserve los datos (D56). Lo ya enviado no se duplica. Un recolector en pausa no lo necesita: " +
			"su cursor no avanzó.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) (err error) {
			kind, err := resyncKind(tool)
			if err != nil {
				return err
			}
			from, err := translate.ParseSince(since)
			if err != nil {
				return fmt.Errorf("--since %q no es una fecha AAAA-MM-DD válida", since)
			}
			if from.After(time.Now()) {
				return errors.New("--since no puede ser una fecha futura")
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
			st, err := collect.LoadState(cmd.Context(), db, kind, time.Now())
			if err != nil {
				return err
			}
			if err := translate.RequestResync(cmd.Context(), db, translate.Resync{Kind: kind, Since: from}, time.Now()); err != nil {
				return err
			}
			out := cmd.OutOrStdout()
			_, _ = fmt.Fprintf(out, "Relectura de %s desde el %s anotada: el daemon la hará en su próxima pasada.\n",
				kind, from.In(translate.Madrid).Format("02/01/2006"))
			if st.Paused() {
				_, _ = fmt.Fprintln(out, "El recolector está en pausa: se hará cuando vuelva a entender la fuente.")
			}
			return nil
		},
	}
	cmd.Flags().StringVar(&tool, "tool", "", "recolector (tool.kind), p. ej. claude_code")
	cmd.Flags().StringVar(&since, "since", "", "fecha desde la que releer (AAAA-MM-DD)")
	_ = cmd.MarkFlagRequired("tool")
	_ = cmd.MarkFlagRequired("since")
	return cmd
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
