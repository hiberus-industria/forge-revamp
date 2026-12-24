package tools

import (
	"encoding/json"
	"os"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
)

// Lo que escribían en las herramientas los CLI anteriores a la telemetría por el puerto
// (cli-v0.6.0): la statusline de Claude Code y el exportador a fichero de VS Code. Un equipo
// que se actualiza parte de aquí.

func (m *machine) previousClaude() error {
	const key = "statusLine"
	p := m.path(claudeFile)
	_, err := textfile.Edit(p, 0o600, jsonc.Format, func(data, _ []byte) (next, clean []byte, err error) {
		d, err := jsonc.Parse(data)
		if err != nil || !d.Strict() {
			return nil, nil, &harnesscfg.ManualError{Path: p, Err: err}
		}
		mine, _ := d.Get(key)
		raw, err := json.Marshal(map[string]any{key: mine})
		m.must(err)
		m.must(os.MkdirAll(m.path("forge/state"), 0o700))
		m.must(os.WriteFile(claudecode.PreviousPath(m.env.ForgeHome), raw, 0o600))
		if _, ok := mine.(map[string]any); !ok {
			err = d.Set(map[string]string{"type": "command", "command": claudecode.Command}, key)
		} else if err = d.Set("command", key, "type"); err == nil {
			err = d.Set(claudecode.Command, key, "command")
		}
		return d.Bytes(), data, err
	})
	return err
}

func (m *machine) previousVSCode() error {
	p := m.path(codeFile)
	_, err := textfile.Edit(p, 0o644, jsonc.Format, func(data, _ []byte) (next, clean []byte, err error) {
		d, err := jsonc.Parse(data)
		if err != nil {
			return nil, nil, &harnesscfg.ManualError{Path: p, Err: err}
		}
		d.Indent("    ")
		for _, s := range []struct {
			key   string
			value any
		}{
			{vscode.KeyEnabled, true}, {vscode.KeyExporterType, "file"},
			{vscode.KeyOutfile, vscode.OutFile("linux", m.env.ForgeHome)}, {vscode.KeyCaptureContent, false},
		} {
			m.must(d.Set(s.value, s.key))
		}
		return d.Bytes(), data, nil
	})
	return err
}

func (m *machine) previousServerEnv() {
	m.t.Helper()
	exe := textfile.ShellQuote(m.env.ForgeExe)
	block := textfile.ShellMarkers.Start + "\n" +
		"export COPILOT_OTEL_ENABLED=true\n" +
		"export COPILOT_OTEL_FILE_EXPORTER_PATH=" + textfile.ShellQuote(vscode.OutFile("linux", m.env.ForgeHome)) + "\n" +
		"[ -x " + exe + " ] && (" + exe + " daemon --ensure >/dev/null 2>&1 &)\n" +
		textfile.ShellMarkers.End + "\n"
	_, err := textfile.Edit(m.path(serverEnv), 0o644, textfile.Shell, func(data, _ []byte) (next, clean []byte, err error) {
		next, err = textfile.ShellMarkers.WithBlock(data, block)
		return next, data, err
	})
	m.must(err)
}
