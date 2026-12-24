#!/usr/bin/env python3
"""¿Qué queda en marcha al cerrar la interfaz de Codex, y basta `codex app-server daemon restart` para que lea su
configuración nueva? Es lo que Forge pide a la persona al activar la telemetría (12-telemetry.md § El puerto no se cierra
nunca). Codex real, con su interfaz en un terminal, sin cuenta: contra el modelo simulado.

  python3 tools/otlp-viability/codex_background.py          # Linux y macOS
  pip install pywinpty; python tools/otlp-viability/codex_background.py      # Windows, sin permisos de administrador

Un Codex con permisos de administrador no arranca su proceso de fondo en Windows: en la CI, con not-elevated.ps1.

Dos casos: la telemetría se activa con la interfaz abierta (open) y con ella ya cerrada (closed). El resultado se copia a
docs/research/harness-probes.md. Termina con 1 si reiniciar el proceso de fondo no basta: entonces el aviso de Forge no vale.
"""
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time

import suite as s

WINDOWS = s.OS == "Windows"
RECEIVED = []


class Sink(http.server.BaseHTTPRequestHandler):
    """Apunta las llamadas con tokens que envía Codex."""

    def log_message(self, *a):
        pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length", 0)))
        RECEIVED.extend(re.findall(rb'"output_token_count"', raw))
        self.send_response(200)
        self.send_header("content-length", "2")
        self.end_headers()
        self.wfile.write(b"{}")


class Terminal:
    """La interfaz de Codex, en un terminal."""

    def __init__(self, env, cwd):
        exe = shutil.which("codex")
        if WINDOWS:
            from winpty import PtyProcess
            self.p = PtyProcess.spawn(subprocess.list2cmdline(["cmd", "/c", exe]), cwd=cwd, env=env, dimensions=(40, 120))
            self.write, self.read = self.p.write, lambda: self.p.read(65536)
        else:
            import pty
            self.pid, self.fd = pty.fork()
            if self.pid == 0:
                os.chdir(cwd)
                os.execve(exe, [exe], env)
            self.write, self.read = lambda t: os.write(self.fd, t.encode()), lambda: os.read(self.fd, 65536).decode("utf-8", "replace")
        self.screen = ""
        threading.Thread(target=self.drain, daemon=True).start()
        time.sleep(8)

    def drain(self):
        try:
            while True:
                text = self.read()
                self.screen = (self.screen + text)[-20000:]
                if "\x1b[6n" in text:  # pregunta dónde está el cursor
                    self.write("\x1b[1;1R")
        except (OSError, EOFError):
            pass

    def ask(self, text):
        calls = len(s.served(KEY))
        for _ in range(3):  # recién abierta puede no leer aún lo que se escribe
            self.write(text)
            time.sleep(1)
            self.write("\r")
            for _ in range(40):
                if len(s.served(KEY)) > calls:
                    time.sleep(8)  # lo que tarda en enviar sus señales
                    return
                time.sleep(.5)
        raise SystemExit("la interfaz no llega al modelo: " + re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", self.screen)[-600:])

    def close(self):
        for _ in range(3):
            try:
                self.write("\x03")
            except (OSError, EOFError):
                break
            time.sleep(1)
        if WINDOWS:
            self.p.close(force=True)
            return
        for _ in range(20):
            if os.waitpid(self.pid, os.WNOHANG)[0]:
                return
            time.sleep(.5)
        os.kill(self.pid, 9)
        os.waitpid(self.pid, 0)


def background():
    """Los procesos de Codex en marcha."""
    if WINDOWS:
        cmd = ["powershell", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object CommandLine -match 'codex.*app-server' | Where-Object Name -notmatch 'powershell' | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"]
    else:
        cmd = ["ps", "-axo", "pid=,args="]
    out = subprocess.run(cmd, capture_output=True, text=True).stdout
    return [l.strip()[-110:] for l in out.splitlines() if "app-server" in l and KEY in l]


def case(name, sink):
    global KEY
    KEY = "codex-background-" + name
    home = os.path.join(s.ROOT, KEY)
    work = os.path.join(home, "w")
    os.makedirs(work)
    config = home + "/config.toml"
    with open(config, "w") as f:
        f.write(f'model = "mock"\nmodel_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "{s.MODEL}/v1"\nenv_key = "PROBE_KEY"\nwire_api = "responses"\n'
                f'[analytics]\nenabled = false\n[projects.{json.dumps(os.path.realpath(work))}]\ntrust_level = "trusted"\n')
    env = {**s.clean_env(), "CODEX_HOME": home, "PROBE_KEY": KEY, "TERM": "xterm-256color"}

    def activate():
        with open(config, "a") as f:
            f.write("[otel]\n" + "".join(f'{k} = {{ otlp-http = {{ endpoint = "http://127.0.0.1:{sink}/v1/{p}", protocol = "json" }} }}\n' for k, p in (("exporter", "logs"), ("trace_exporter", "traces"))))

    def arrives(terminal, n):
        was = len(RECEIVED)
        terminal.ask(f"Responde solo: {n}")
        return len(RECEIVED) > was

    steps = {}
    first = Terminal(env, work)
    first.ask("Responde solo: 1")
    if name == "open":
        activate()
        steps["en la ventana que estaba abierta"] = arrives(first, 2)
    first.close()
    if name == "closed":
        activate()
    steps["procesos de fondo al cerrarla"] = background()
    again = Terminal(env, work)
    steps["al cerrar y abrir"] = arrives(again, 3)
    again.close()
    r = s.run(["codex", "app-server", "daemon", "restart"], env, work)
    steps["codex app-server daemon restart"] = f"sale con {r.returncode}" + (f": {(r.stderr or r.stdout).strip()[:200]}" if r.returncode else "")
    last = Terminal(env, work)
    steps["tras la orden"] = arrives(last, 4)
    last.close()
    s.run(["codex", "app-server", "daemon", "stop"], env, work)
    print(f"{s.OS} {name}: {json.dumps(steps, ensure_ascii=False, indent=2)}", flush=True)
    return steps["tras la orden"]


def main():
    sink = s.free_port()
    threading.Thread(target=http.server.ThreadingHTTPServer(("127.0.0.1", sink), Sink).serve_forever, daemon=True).start()
    model = subprocess.Popen([sys.executable, os.path.join(s.HERE, "model.py"), s.MODEL.rsplit(":", 1)[1], s.CALLS])
    try:
        time.sleep(2)
        results = [case(name, sink) for name in ("open", "closed")]
    finally:
        model.kill()
        shutil.rmtree(s.ROOT, ignore_errors=True)
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
