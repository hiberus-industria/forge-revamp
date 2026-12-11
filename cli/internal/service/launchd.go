package service

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// launchdLabel es la etiqueta del LaunchAgent.
const launchdLabel = "com.hiberus.forge"

func (e Env) plistPath() string {
	return filepath.Join(e.UserHome, "Library", "LaunchAgents", launchdLabel+".plist")
}

func (e Env) launchdTarget() string { return "gui/" + strconv.Itoa(e.UID) }

// plist es el LaunchAgent: arranca al iniciar sesión (RunAtLoad) y launchd lo
// relanza siempre que termine (KeepAlive), como mucho cada 10 s. La salida de
// error solo recoge lo que el daemon no pudo llevar a su log (un pánico).
func plist(e Env) string {
	esc := func(s string) string {
		var b bytes.Buffer
		_ = xml.EscapeText(&b, []byte(s))
		return b.String()
	}
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Lo gestiona Forge (forge setup / forge uninstall). -->
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>` + launchdLabel + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>` + esc(e.Exe) + `</string>
		<string>daemon</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>ThrottleInterval</key>
	<integer>10</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>/dev/null</string>
	<key>StandardErrorPath</key>
	<string>` + esc(filepath.Join(e.Forge.Logs(), "daemon-stderr.log")) + `</string>
</dict>
</plist>
`
}

func installLaunchd(ctx context.Context, e Env) error {
	if err := textfile.WriteAtomic(e.plistPath(), []byte(plist(e)), 0o644); err != nil {
		return err
	}
	// bootout falla si no estaba cargado: da igual. Así bootstrap carga la
	// definición nueva (otra ruta del binario tras reinstalar).
	_ = e.Run(ctx, "launchctl", "bootout", e.launchdTarget()+"/"+launchdLabel)
	if err := bootstrapLaunchd(ctx, e); err != nil {
		return fmt.Errorf("load LaunchAgent: %w", err)
	}
	return nil
}

// bootstrapAttempts y bootstrapWait acotan la espera tras un bootout.
var (
	bootstrapAttempts = 10
	bootstrapWait     = 500 * time.Millisecond
)

// bootstrapLaunchd carga el agente. bootout vuelve antes de que launchd lo
// termine de descargar y un bootstrap inmediato falla con «5: Input/output
// error»: se reintenta unos segundos.
func bootstrapLaunchd(ctx context.Context, e Env) error {
	var err error
	for i := 0; i < bootstrapAttempts; i++ {
		if err = e.Run(ctx, "launchctl", "bootstrap", e.launchdTarget(), e.plistPath()); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(bootstrapWait):
		}
	}
	return err
}

// startLaunchd arranca el agente: kickstart si está cargado y, si no (p. ej.
// tras un bootout), bootstrap.
func startLaunchd(ctx context.Context, e Env) error {
	if err := e.Run(ctx, "launchctl", "kickstart", e.launchdTarget()+"/"+launchdLabel); err == nil {
		return nil
	}
	return bootstrapLaunchd(ctx, e)
}

func uninstallLaunchd(ctx context.Context, e Env) error {
	_ = e.Run(ctx, "launchctl", "bootout", e.launchdTarget()+"/"+launchdLabel)
	if err := os.Remove(e.plistPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove LaunchAgent: %w", err)
	}
	return nil
}

func checkLaunchd(e Env) (Status, error) {
	st := Status{Mechanism: "LaunchAgent"}
	b, err := os.ReadFile(e.plistPath())
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, fmt.Errorf("read LaunchAgent: %w", err)
	}
	st.Installed = true
	if string(b) != plist(e) {
		st.Problems = append(st.Problems, "el LaunchAgent no apunta a este binario o se ha editado")
	}
	return st, nil
}
