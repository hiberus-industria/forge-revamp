package copilot

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// La variable se pone para el usuario, y en cada sistema es distinto: en Windows, en su
// entorno; en macOS, un LaunchAgent que la pone al iniciar sesión; en Linux y WSL, un
// bloque en los ficheros de arranque del shell. Un shell abierto no se entera.

// agentLabel es el LaunchAgent de macOS. No es un servicio: pone la variable y acaba.
const agentLabel = "com.hiberus.forge.copilot-env"

// windowsPlace es como se le dice a la persona dónde está la variable en Windows.
const windowsPlace = `HKCU\Environment\` + harnesscfg.CopilotFileVar

var errNoUserEnv = errors.New("user environment not available")

func agentPath(e harnesscfg.Env) string {
	return filepath.Join(e.UserHome, "Library", "LaunchAgents", agentLabel+".plist")
}

// variablePlaces son los ficheros (o el valor del registro) donde va la variable.
func variablePlaces(e harnesscfg.Env) []string {
	switch e.GOOS {
	case "windows":
		return []string{windowsPlace}
	case "darwin":
		return []string{agentPath(e)}
	}
	var out []string
	for _, f := range textfile.ShellFiles(e.UserHome, e.ConfigDir()) {
		out = append(out, f.Path)
	}
	return out
}

// missingVariable es el primer sitio donde falta la variable, o "".
func missingVariable(ctx context.Context, e harnesscfg.Env) (string, error) {
	switch e.GOOS {
	case "windows":
		if e.UserEnv == nil {
			return "", errNoUserEnv
		}
		if v, _, err := e.UserEnv.Get(harnesscfg.CopilotFileVar); err != nil || v != file(e) {
			return windowsPlace, err
		}
		return "", nil
	case "darwin":
		f, err := textfile.Load(agentPath(e), 0)
		if err != nil || string(f.Data) != agent(e) || sessionVariable(ctx, e) != file(e) {
			return agentPath(e), err
		}
		return "", nil
	}
	for _, s := range textfile.ShellFiles(e.UserHome, e.ConfigDir()) {
		f, err := textfile.Load(s.Path, 0)
		if err != nil {
			return "", err
		}
		start, end, err := textfile.CopilotMarkers.Find(f.Data)
		if err != nil {
			return "", manualBlock(e, s, err)
		}
		if start < 0 || string(f.Data[start:end]) != block(e, s) {
			return s.Path, nil
		}
	}
	return "", nil
}

func setVariable(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	where, err := missingVariable(ctx, e)
	if err != nil || where == "" {
		return harnesscfg.Change{}, err
	}
	c := harnesscfg.Change{Files: []string{where}, Telemetry: true}
	switch e.GOOS {
	case "windows":
		if err := e.UserEnv.Set(harnesscfg.CopilotFileVar, file(e)); err != nil {
			return harnesscfg.Change{}, err
		}
		return c, nil
	case "darwin":
		if err := textfile.WriteAtomic(agentPath(e), []byte(agent(e)), 0o644); err != nil {
			return harnesscfg.Change{}, err
		}
		// Ya, sin esperar a la próxima sesión: vale para lo que se abra desde ahora.
		_, err := launchctl(ctx, e, "setenv", harnesscfg.CopilotFileVar, file(e))
		return c, err
	}
	c = harnesscfg.Change{}
	for _, s := range textfile.ShellFiles(e.UserHome, e.ConfigDir()) {
		changed, err := textfile.Edit(s.Path, 0o644, textfile.Shell, func(data, _ []byte) (next, clean []byte, err error) {
			next, err = textfile.CopilotMarkers.WithBlock(data, block(e, s))
			if err != nil {
				err = manualBlock(e, s, err)
			}
			return next, textfile.WithoutBlocks(data), err
		})
		if err != nil {
			return c, err
		}
		if changed {
			c.Files, c.Telemetry = append(c.Files, s.Path), true
		}
	}
	return c, nil
}

func unsetVariable(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	switch e.GOOS {
	case "windows":
		if e.UserEnv == nil {
			return harnesscfg.Change{}, errNoUserEnv
		}
		v, ok, err := e.UserEnv.Get(harnesscfg.CopilotFileVar)
		if err != nil || !ok || !e.OwnFile(v) {
			return harnesscfg.Change{}, err
		}
		if err := e.UserEnv.Unset(harnesscfg.CopilotFileVar); err != nil {
			return harnesscfg.Change{}, err
		}
		return harnesscfg.Change{Files: []string{windowsPlace}, Telemetry: true}, nil
	case "darwin":
		var c harnesscfg.Change
		switch err := os.Remove(agentPath(e)); {
		case err == nil:
			c = harnesscfg.Change{Files: []string{agentPath(e)}, Telemetry: true}
		case !errors.Is(err, fs.ErrNotExist):
			return c, fmt.Errorf("remove LaunchAgent: %w", err)
		}
		if !e.OwnFile(sessionVariable(ctx, e)) {
			return c, nil
		}
		_, err := launchctl(ctx, e, "unsetenv", harnesscfg.CopilotFileVar)
		return c, err
	}
	var c harnesscfg.Change
	var errs []error
	for _, s := range textfile.ShellFiles(e.UserHome, e.ConfigDir()) {
		changed, err := textfile.Undo(s.Path, textfile.Shell, func(data, _ []byte) ([]byte, error) {
			next, err := textfile.CopilotMarkers.WithoutBlock(data)
			if err != nil {
				err = manualBlock(e, s, err)
			}
			return next, err
		})
		errs = append(errs, err)
		if changed {
			c.Files, c.Telemetry = append(c.Files, s.Path), true
		}
	}
	return c, errors.Join(errs...)
}

// block es el bloque de un fichero de arranque. Se protege solo: si al arrancar el shell la
// persona ya envía la telemetría a otro sitio, según el mismo criterio que destination, no
// hace nada.
func block(e harnesscfg.Env, s textfile.ShellFile) string {
	const fileVar, typeVar, endpointVar = harnesscfg.CopilotFileVar, harnesscfg.CopilotTypeVar, harnesscfg.EndpointVar
	code := `if [ -z "${` + fileVar + `:-}${` + endpointVar + `:-}" ]; then
  case "${` + enabledVar + `:-}|${` + typeVar + `:-file}" in
    [Tt][Rr][Uu][Ee]"|"*) ;;
    *"|file") export ` + fileVar + `=` + textfile.ShellQuote(file(e)) + ` ;;
  esac
fi
`
	if s.Fish {
		code = `if test -z "$` + fileVar + `$` + endpointVar + `"; and contains -- "$` + typeVar + `" "" file; and not string match -qi true -- "$` + enabledVar + `"
    set -gx ` + fileVar + ` ` + textfile.FishQuote(file(e)) + `
end
`
	}
	return textfile.CopilotMarkers.Start + "\n" +
		"# Lo gestiona Forge: dónde deja Copilot CLI su telemetría.\n" +
		code +
		textfile.CopilotMarkers.End + "\n"
}

func manualBlock(e harnesscfg.Env, s textfile.ShellFile, err error) error {
	const what = " el bloque «"
	name := textfile.CopilotMarkers.Start + "»"
	return &harnesscfg.ManualError{Path: s.Path, Fix: "Quita" + what + name + " de " + s.Path, Write: block(e, s), Undo: "quita" + what + name, Err: err}
}

// agent es el LaunchAgent.
func agent(e harnesscfg.Env) string {
	var path bytes.Buffer
	_ = xml.EscapeText(&path, []byte(file(e)))
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Lo gestiona Forge: dónde deja Copilot CLI su telemetría. -->
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>` + agentLabel + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/launchctl</string>
		<string>setenv</string>
		<string>` + harnesscfg.CopilotFileVar + `</string>
		<string>` + path.String() + `</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
</dict>
</plist>
`
}

// sessionVariable es la variable en la sesión en marcha de macOS.
func sessionVariable(ctx context.Context, e harnesscfg.Env) string {
	out, _ := launchctl(ctx, e, "getenv", harnesscfg.CopilotFileVar) // falla si no está puesta
	return strings.TrimSpace(string(out))
}

func launchctl(ctx context.Context, e harnesscfg.Env, args ...string) ([]byte, error) {
	if e.Run == nil {
		return nil, errors.New("launchctl not available")
	}
	out, err := e.Run(ctx, "launchctl", args...)
	if err != nil {
		return nil, fmt.Errorf("launchctl %s: %w", args[0], err)
	}
	return out, nil
}
