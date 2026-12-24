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
	"github.com/hiberus-industria/forge/cli/internal/home"
)

// launchdLabel es la etiqueta del LaunchAgent del daemon, y la del receptor.
const (
	launchdLabel         = "com.hiberus.forge"
	launchdReceiverLabel = "com.hiberus.forge.receiver"
)

func (e Env) plistPath() string { return e.agentPath(launchdLabel) }

func (e Env) agentPath(label string) string {
	return filepath.Join(e.UserHome, "Library", "LaunchAgents", label+".plist")
}

func (e Env) launchdTarget() string { return "gui/" + strconv.Itoa(e.UID) }

const plistHeader = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Lo gestiona Forge (forge setup / forge uninstall). -->
<plist version="1.0">
<dict>
`

func xmlText(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// plist es el LaunchAgent del daemon: arranca al iniciar sesión (RunAtLoad) y launchd lo
// relanza siempre que termine (KeepAlive), como mucho cada 10 s. La salida de
// error solo recoge lo que el daemon no pudo llevar a su log (un pánico).
func plist(e Env) string {
	return plistHeader + `	<key>Label</key>
	<string>` + launchdLabel + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>` + xmlText(e.Exe) + `</string>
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
	<string>` + xmlText(filepath.Join(e.Forge.Logs(), "daemon-stderr.log")) + `</string>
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
	if err := bootstrapLaunchd(ctx, e, e.plistPath()); err != nil {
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
func bootstrapLaunchd(ctx context.Context, e Env, path string) error {
	var err error
	for i := 0; i < bootstrapAttempts; i++ {
		if err = e.Run(ctx, "launchctl", "bootstrap", e.launchdTarget(), path); err == nil {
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
	return bootstrapLaunchd(ctx, e, e.plistPath())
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

// receiverPlist es el LaunchAgent del receptor: launchd abre el puerto, lo conserva
// aunque el receptor caiga y se lo pasa como descriptor 0 (inetdCompatibility).
// ThrottleInterval va a 1 s porque una herramienta que se cierra no espera los 10 de
// por defecto; medido en macOS 15, así launchd lo relanza al instante y sin freno. Sin
// ProcessType Background, que frena el disco.
func receiverPlist(e Env, label string, port int) string {
	env := ""
	if e.ReceiverName != "" {
		env = `	<key>EnvironmentVariables</key>
	<dict>
		<key>` + home.DevEnv + `</key>
		<string>` + xmlText(e.Forge.Root()) + `</string>
	</dict>
`
	}
	return plistHeader + `	<key>Label</key>
	<string>` + label + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>` + xmlText(e.Exe) + `</string>
		<string>receiver</string>
		<string>--socket</string>
		<string>launchd</string>
	</array>
` + env + `	<key>Sockets</key>
	<dict>
		<key>Listener</key>
		<dict>
			<key>SockNodeName</key>
			<string>127.0.0.1</string>
			<key>SockFamily</key>
			<string>IPv4</string>
` + launchdPort(port) + `		</dict>
	</dict>
	<key>inetdCompatibility</key>
	<dict>
		<key>Wait</key>
		<true/>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>ThrottleInterval</key>
	<integer>1</integer>
</dict>
</plist>
`
}

func launchdPort(port int) string {
	return "\t\t\t<key>SockServiceName</key>\n\t\t\t<string>" + strconv.Itoa(port) + "</string>\n"
}

func launchdHolder(e Env, port int) portHolder {
	label := launchdReceiverLabel
	if e.ReceiverName != "" {
		label = e.ReceiverName
	}
	path := e.agentPath(label)
	return portHolder{
		mechanism: "LaunchAgent",
		defs:      []definition{{path, receiverPlist(e, label, port)}},
		portText:  launchdPort(port),
		// Con el fichero en su carpeta, launchd lo carga en cada sesión.
		enabled: func(context.Context) bool { return true },
		enable:  func(context.Context) error { return nil },
		start: func(ctx context.Context) error {
			if err := bootstrapLaunchd(ctx, e, path); err != nil {
				return fmt.Errorf("load receiver LaunchAgent: %w", err)
			}
			return nil
		},
		stop: func(ctx context.Context) { _ = e.Run(ctx, "launchctl", "bootout", e.launchdTarget()+"/"+label) },
	}
}
