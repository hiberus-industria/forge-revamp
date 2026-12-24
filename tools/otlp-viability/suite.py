#!/usr/bin/env python3
"""¿Llega por OpenTelemetry cada llamada de cada harness, también con Forge caído?

Lanza los harnesses reales, con configuración aislada y sin cuentas, contra un modelo simulado
(model.py) y un receptor en Go (rx/). Compara los tokens que sirvió el modelo con los que llegaron.

  python3 tools/otlp-viability/suite.py                 # todo lo instalado
  python3 tools/otlp-viability/suite.py claude kill     # un harness y un caso
  FORGE_RECEIVER=1 python3 tools/otlp-viability/suite.py   # con el receptor de Forge en lugar del de prueba

Con FORGE_RECEIVER, el binario es FORGE_BIN o, si no está, uno compilado de cli/. El guardián de Forge es
forge-daemon.exe en Windows y `forge guard` en WSL sin systemd.

Casos en los que no se puede perder nada:
  kill    el receptor muere antes de cada mensaje
  crash   muere al acabar el mensaje, mientras la sesión se cierra: el peor momento
  long    mensajes largos (12 s) con el receptor muriendo cada 1,5 s, y la sesión se cierra al acabar
Más allá de lo que se exige (el receptor vuelve en menos de 2 s): 45 s sin atender, con la sesión abierta
(slow) o cerrada mientras tanto (exit). Control: plain, puerto cerrado 15 s; se espera pérdida.
hook, solo con el guardián de Forge: no hay nada en marcha y lo arranca un hook `SessionStart` de Claude Code.
El puerto lo guarda el sistema: launchd (macOS), systemd (Linux) o un proceso guardián (Windows, y WSL sin
systemd con FORGE_HELD=guard). Copilot CLI escribe a un fichero, que lee y traduce Forge: file (mensajes sueltos), truncate (Forge lo vacía con
dos sesiones trabajando) y quiet (con una abierta en la que nadie escribe, que sigue mandando sus métricas cada minuto). Para eso compila
cli/tools/translate o usa el de FORGE_TRANSLATE.
"""
import json
import os
import plistlib
import random
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
OS = {"darwin": "macOS", "win32": "Windows"}.get(sys.platform, "Linux")
HELD = os.environ.get("FORGE_HELD") or {"macOS": "launchd", "Linux": "systemd", "Windows": "guard"}[OS]
USE_FORGE = bool(os.environ.get("FORGE_RECEIVER"))
DOWN, WAIT, TOKEN = 45, 7, "forge-probe-token"
ROOT = os.path.realpath(tempfile.mkdtemp(prefix="forge-viability-"))
CALLS, RX = os.path.join(ROOT, "calls.jsonl"), os.path.join(ROOT, "rx.exe")
EXE = ".exe" if OS == "Windows" else ""
FORGE = os.environ.get("FORGE_BIN") or os.path.join(ROOT, "forge" + EXE)
TRANSLATE = os.environ.get("FORGE_TRANSLATE") or os.path.join(ROOT, "translate" + EXE)
OC_LOCK = threading.Lock()  # opencode: un solo servicio a la vez
UNIT_LOCK = threading.Lock()  # systemd: la recarga de un caso hace fallar el arranque de otro
PORTS = set()  # ya repartidos: entre elegir uno y abrirlo, otro caso puede sacar el mismo


def free_port():
    while True:  # fuera del rango de puertos de salida: si no, otra conexión puede quedárselo antes de usarlo
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port := random.randrange(20000, 30000)))
            except OSError:
                continue
            if port not in PORTS:
                PORTS.add(port)
                return port


MODEL = f"http://127.0.0.1:{free_port()}"


def run(cmd, env=None, cwd=None, timeout=90, **kw):
    exe = shutil.which(cmd[0]) or cmd[0]  # en Windows, npm instala .cmd
    return subprocess.run([exe, *cmd[1:]], cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, stdin=subprocess.DEVNULL, **kw)


class Receiver:
    env = {}  # del receptor

    def __init__(self, name, mode):
        self.name, self.mode, self.port = name, mode, free_port()
        self.out, self.proc, self.unit = os.path.join(ROOT, name + ".rx.jsonl"), None, f"forge-viability-{os.getpid()}-{name}"
        self.url = f"http://127.0.0.1:{self.port}"
        getattr(self, "_" + mode)()

    def cmd(self, mode):
        return [RX, mode, self.out] + ([str(self.port)] if mode in ("own", "guard") else [])

    def _own(self):
        self.proc = subprocess.Popen(self.cmd("own"), env={**os.environ, **self.env})

    def _guard(self):
        self.proc = subprocess.Popen(self.cmd("guard"))

    def _launchd(self):
        self.plist = os.path.join(ROOT, self.unit + ".plist")
        with open(self.plist, "wb") as f:
            plistlib.dump({"Label": self.unit, "ProgramArguments": self.cmd("launchd"), "EnvironmentVariables": self.env, "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 1,
                           "inetdCompatibility": {"Wait": True}, "Sockets": {"L": {"SockNodeName": "127.0.0.1", "SockServiceName": str(self.port), "SockFamily": "IPv4"}}}, f)
        subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", self.plist], check=True)

    def _systemd(self):
        d = os.path.expanduser("~/.config/systemd/user")
        os.makedirs(d, exist_ok=True)
        with open(f"{d}/{self.unit}.socket", "w") as f:
            f.write(f"[Socket]\nListenStream=127.0.0.1:{self.port}\nTriggerLimitIntervalSec=0\n")
        with open(f"{d}/{self.unit}.service", "w") as f:
            f.write(f"[Unit]\nStartLimitIntervalSec=0\n[Service]\nExecStart={' '.join(self.cmd('systemd'))}\nRestart=on-failure\nRestartSec=200ms\n" + "".join(f"Environment={k}={v}\n" for k, v in self.env.items()))
        with UNIT_LOCK:
            subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
            r = subprocess.run(["systemctl", "--user", "start", self.unit + ".socket"], capture_output=True, text=True)
        if r.returncode:
            state = subprocess.run(["systemctl", "--user", "status", "--no-pager", self.unit + ".socket"], capture_output=True, text=True)
            raise RuntimeError(f"no arranca {self.unit}.socket: {r.stderr.strip()} {state.stdout.strip()[-400:]}")

    def pid_file(self):
        return self.out + ".pid"

    def pid(self):
        with open(self.pid_file()) as f:
            return int(f.read())

    def delay(self, seconds):  # el receptor siguiente tarda en atender
        with open(self.out + ".delay", "w") as f:
            f.write(str(seconds))

    def kill(self):
        try:
            pid = self.pid()
            os.remove(self.pid_file())  # antes de matarlo: después ya puede ser el del receptor siguiente
            os.kill(pid, getattr(signal, "SIGKILL", signal.SIGTERM))  # en Windows, TerminateProcess
        except (OSError, ValueError):
            return False
        if self.mode == "own":
            self.proc.wait()
        return True

    def close(self):
        open(self.out + ".stop", "w").close()
        if self.mode == "launchd":
            subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}/{self.unit}"], capture_output=True)
        elif self.mode == "systemd":
            subprocess.run(["systemctl", "--user", "stop", self.unit + ".socket", self.unit + ".service"], capture_output=True)
            for k in ("socket", "service"):
                os.remove(os.path.expanduser(f"~/.config/systemd/user/{self.unit}.{k}"))
        else:
            for _ in range(40):  # puede pillar al receptor arrancando, aún sin pid
                self.kill()
                try:
                    return self.proc.wait(timeout=.5)
                except subprocess.TimeoutExpired:
                    pass
            raise RuntimeError(f"el guardián no termina; pid del receptor: {os.path.exists(self.out + '.pid')}")

    def records(self):
        val = lambda v: next(iter(v.values()), None)
        lines = [json.loads(l) for l in open(self.out, encoding="utf-8")] if os.path.exists(self.out) else []
        for d in lines:
            b = d["body"]
            for x in [x for r in b.get("resourceLogs", []) for s in r["scopeLogs"] for x in s["logRecords"]] + [x for r in b.get("resourceSpans", []) for s in r["scopeSpans"] for x in s["spans"]]:
                yield d["token"], x.get("name"), {a["key"]: val(a["value"]) for a in x.get("attributes", [])}


class ForgeReceiver(Receiver):
    """El receptor de Forge, con el puerto en las mismas manos y su propio ~/forge en cada caso."""

    def __init__(self, name, mode):
        self.home = os.path.join(ROOT, name + ".forge")
        self.env = {"FORGE_HOME": self.home}
        os.makedirs(self.home + "/state", mode=0o700)
        super().__init__(name, mode)

    def cmd(self, mode):
        if mode in ("launchd", "systemd"):
            return [FORGE, "receiver", "--socket", mode]
        with open(self.home + "/config.toml", "w") as f:  # el puerto que abre él, o su guardián
            f.write(f'server_url = "http://127.0.0.1:1"\n[telemetry]\nport = {self.port}\n')
        if mode == "own":
            return [FORGE, "receiver"]
        return [os.path.join(os.path.dirname(FORGE), "forge-daemon.exe")] if OS == "Windows" else [FORGE, "guard"]

    def _guard(self):
        # El guardián lanza también el daemon, que mira en el home: uno vacío, no el de quien lanza la batería.
        os.makedirs(self.home + "/user")
        self.env = {**self.env, "HOME": self.home + "/user", "USERPROFILE": self.home + "/user"}
        self.proc = subprocess.Popen(self.cmd("guard"), env={**clean_env(), **self.env})
        # Con todos los casos a la vez, en Windows tarda segundos en arrancar, y sin él no hay nada que probar.
        for _ in range(600):
            try:
                return urllib.request.urlopen(self.url + "/healthz", timeout=2).close()
            except OSError:
                time.sleep(.1)
        raise RuntimeError("el guardián no atiende")

    def close(self):
        if self.mode != "guard":
            return super().close()
        with open(self.home + "/state/stop", "w") as f:  # la señal de forge uninstall
            f.write(uuid.uuid4().hex)
        if self.proc:
            self.proc.wait(timeout=45)

    def pid_file(self):
        return self.home + "/state/receiver.json"

    def pid(self):
        with open(self.pid_file()) as f:
            return json.load(f)["pid"]

    def delay(self, seconds):
        # Con el bloqueo del receptor en otras manos, el siguiente no arranca: falla y lo relanzan, una y otra vez.
        # Se pide antes de matar al que lo tiene, para cogerlo en cuanto lo suelte.
        def lock(f):
            if OS != "Windows":
                import fcntl
                return fcntl.flock(f, fcntl.LOCK_EX)
            import msvcrt
            while True:  # el mismo byte que bloquea Forge; LK_LOCK solo lo intenta una vez por segundo
                try:
                    f.seek(0)
                    return msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                except OSError:
                    time.sleep(.001)

        def hold():
            with open(self.home + "/state/receiver.lock", "a") as f:
                lock(f)
                time.sleep(seconds)

        threading.Thread(target=hold, daemon=True).start()
        time.sleep(.2)

    def records(self):
        """Los registros de uso del diario, que no guarda el token."""
        d = self.home + "/telemetry"
        for name in sorted(n for n in os.listdir(d) if n.endswith(".receiver.jsonl")) if os.path.isdir(d) else []:
            for l in open(os.path.join(d, name), encoding="utf-8"):
                x = json.loads(l)
                if x["kind"] == "call":
                    yield None, x["name"], x["attrs"]


class Claude:
    def __init__(self, name, rx, hook=None):
        home = os.path.join(ROOT, name)
        os.makedirs(home + "/cfg", exist_ok=True)
        with open(home + "/cfg/settings.json", "w") as f:
            json.dump({**({"hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": hook}]}]}} if hook else {}), "env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_METRICS_EXPORTER": "none", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
                               "OTEL_EXPORTER_OTLP_ENDPOINT": rx.url, "OTEL_EXPORTER_OTLP_HEADERS": f"x-forge-token={TOKEN}"}}, f)
        env = {**clean_env(), "ANTHROPIC_BASE_URL": MODEL, "ANTHROPIC_API_KEY": name, "CLAUDE_CONFIG_DIR": home + "/cfg", "DISABLE_AUTOUPDATER": "1", **(rx.env if hook else {})}
        self.p = subprocess.Popen([shutil.which("claude"), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "haiku"],
                                  cwd=home, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8")

    def turn(self, n):
        self.p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": f"Responde solo: {n}"}}) + "\n")
        self.p.stdin.flush()
        for l in self.p.stdout:
            if json.loads(l).get("type") == "result":
                return

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=30)

    @staticmethod
    def usage(name, a):
        parts = ("input_tokens", "cache_read_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens")
        return (sum(int(a[k]) for k in parts), a["output_tokens"]) if "api_request" in (name, a.get("event.name")) else None


class Opencode:
    def __init__(self, name, rx):
        self.home = os.path.join(ROOT, name)
        self.env = {**clean_env(), **{f"XDG_{k}_HOME": os.path.join(self.home, k.lower()) for k in ("CONFIG", "STATE", "DATA", "CACHE")}, "OPENCODE_DISABLE_AUTOUPDATE": "1"}
        os.makedirs(self.home + "/config/opencode", exist_ok=True)
        with open(self.home + "/config/opencode/opencode.json", "w") as f:
            json.dump({"provider": {"mock": {"npm": "@ai-sdk/openai-compatible", "name": "mock", "options": {"baseURL": MODEL + "/v1", "apiKey": name},
                                             "models": {"m": {"name": "m", "limit": {"context": 100000, "output": 1000}, "cost": {"input": 1, "output": 1}}}}}}, f)
        self.oc("service", "set", "env", "OTEL_EXPORTER_OTLP_ENDPOINT", rx.url)
        self.oc("service", "set", "env", "OTEL_EXPORTER_OTLP_HEADERS", f"x-forge-token={TOKEN}")
        self.oc("service", "start")

    def oc(self, *a):
        return run(["opencode", *a], self.env, self.home)

    def turn(self, n):
        r = self.oc("run", "-m", "mock/m", "--title", f"t{n}", f"Responde solo: {n}")
        if r.returncode:
            print("   opencode:", (r.stderr or r.stdout)[-300:])

    def close(self):
        # En Windows, parar el servicio lo mata sin que envíe lo pendiente, y envía cada 5 s. La batería prueba el
        # puerto: se le deja terminar.
        time.sleep(10)
        self.oc("service", "stop")

    @staticmethod
    def usage(name, a):
        return (a["gen_ai.usage.input_tokens"], a["gen_ai.usage.output_tokens"]) if name == "SessionStep.attempt" and "gen_ai.usage.output_tokens" in a else None


class Codex:
    def __init__(self, name, rx):
        self.home = os.path.join(ROOT, name)
        os.makedirs(self.home + "/w", exist_ok=True)
        self.env = {**clean_env(), "CODEX_HOME": self.home, "PROBE_KEY": name}
        with open(self.home + "/config.toml", "w") as f:
            f.write(f'model = "mock"\nmodel_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "{MODEL}/v1"\nenv_key = "PROBE_KEY"\nwire_api = "responses"\n'
                    f'[analytics]\nenabled = false\n[otel]\nlog_user_prompt = false\nmetrics_exporter = "none"\n'
                    + "".join(f'{k} = {{ otlp-http = {{ endpoint = "{rx.url}/v1/{path}", protocol = "json", headers = {{ x-forge-token = "{TOKEN}" }} }} }}\n' for k, path in (("exporter", "logs"), ("trace_exporter", "traces"))))

    def turn(self, n):
        r = run(["codex", "exec", "--skip-git-repo-check", f"Responde solo: {n}"], self.env, self.home + "/w")
        if r.returncode:
            print("   codex:", (r.stderr or r.stdout)[-400:])

    def close(self):
        pass

    @staticmethod
    def usage(name, a):
        return (a["input_token_count"], a["output_token_count"]) if "response.completed" in (name, a.get("event.kind")) and "output_token_count" in a else None


def clean_env():
    drop = ("OTEL_", "CLAUDE", "ANTHROPIC", "COPILOT_", "CODEX_", "OPENAI_", "XDG_CONFIG", "XDG_DATA", "XDG_STATE", "XDG_CACHE")
    return {k: v for k, v in os.environ.items() if not k.startswith(drop)}


def served(name):
    calls = [json.loads(l) for l in open(CALLS, encoding="utf-8")] if os.path.exists(CALLS) else []
    return [(c["total"], c["out"]) for c in calls if c["key"] == name and "total" in c]


def report(name, got, extra, expect_loss=False):
    want = served(name)
    ok = len(want) > 0 and sorted(want) == sorted(set(got))
    row = {"os": OS, "case": name, "ok": ok, "served": len(want), "received": len(set(got) & set(want)), "repeated": len(got) - len(set(got)), "expect_loss": expect_loss, **extra}
    print(("✅" if ok else "⚠️ pérdida esperada" if expect_loss else "❌"), json.dumps(row, ensure_ascii=False), flush=True)
    return row


def network_case(tool, case):
    name, cls = f"{tool}-{case}", {"claude": Claude, "opencode": Opencode, "codex": Codex}[tool]
    rx, kills = (ForgeReceiver if USE_FORGE else Receiver)(name, "own" if case == "plain" else HELD), []
    time.sleep(1)
    try:
        h = cls(name, rx)
        h.turn(1)
        if case == "crash":
            for n in (2, 3, 4):
                kills.append(rx.kill())
                h.close()
                time.sleep(2)
                h = cls(name, rx)
                h.turn(n)
            kills.append(rx.kill())
        else:
            time.sleep(WAIT)
        if case == "plain":
            kills.append(rx.kill())
            h.turn(2)
            time.sleep(15)
            rx._own()
            time.sleep(WAIT)
            h.turn(3)
        elif case == "long":
            for n in (2, 3):
                t = threading.Thread(target=h.turn, args=(f"{n} LARGO",))
                t.start()
                while t.is_alive():
                    t.join(1.5)
                    kills.append(rx.kill())
            kills = [all(kills), len(kills)]
        elif case == "kill":
            for n in (2, 3, 4):
                kills.append(rx.kill())
                h.turn(n)
                time.sleep(WAIT)
        elif case != "crash":
            rx.delay(DOWN)
            kills.append(rx.kill())
            h.turn(2)
            if case == "slow":
                time.sleep(DOWN + WAIT)
        h.close()
        time.sleep(DOWN + 5 if case == "exit" else 2)
    finally:
        rx.close()
    got, tokens = [], set()
    for token, n, a in rx.records():
        u = cls.usage(n, a)
        if u:
            got.append((int(u[0]), int(u[1])))
            tokens.add(token)
    return report(name, got, {"kills": kills, **({} if USE_FORGE else {"token": tokens == {True}})}, expect_loss=case == "plain")


class HookedReceiver(ForgeReceiver):
    """Nada en marcha: el guardián llega con `forge daemon --ensure`, que lanza la propia herramienta."""

    def _guard(self):
        self.cmd("guard")  # config.toml
        os.makedirs(self.home + "/user")
        # El hook hereda el entorno de la herramienta. En un home vacío no hay unidades de systemd: toca el guardián.
        self.env = {**self.env, "HOME": self.home + "/user", "USERPROFILE": self.home + "/user", "XDG_CONFIG_HOME": self.home + "/user/.config"}
        self.hook = f"{FORGE} daemon --ensure".replace("\\", "/")

    def close(self):
        super().close()
        time.sleep(5)  # no es hijo de la batería: mira la señal cada 2 s


def hook_case():
    name = "claude-hook"
    rx = HookedReceiver(name, "guard")
    try:
        h = Claude(name, rx, rx.hook)
        for n in (1, 2):
            h.turn(n)
        h.close()
        time.sleep(2)
    finally:
        rx.close()
    got = [(int(u[0]), int(u[1])) for _, n, a in rx.records() if (u := Claude.usage(n, a))]
    return report(name, got, {"guard": os.path.exists(rx.home + "/state/supervisor.lock")})


def build_translate():
    if not os.environ.get("FORGE_TRANSLATE"):
        subprocess.run(["go", "build", "-o", TRANSLATE, "./tools/translate"], cwd=os.path.join(HERE, "../../cli"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)


def translate(home, ahead="0s", idle="5m"):
    """Una pasada de Forge sobre su fichero de Copilot CLI, que vacía tras `idle` sin nada nuevo. Devuelve los usos que lleva traducidos, antes de filtrar por canal: aquí van con una clave propia."""
    r = run([TRANSLATE, home, ahead, idle])
    if r.returncode or r.stderr:
        raise RuntimeError(f"translate: {r.stderr[-300:]}")
    return [json.loads(l) for l in r.stdout.splitlines()]


class CopilotSession:
    """Una sesión de Copilot CLI abierta (`--acp`), que vale igual en todos los sistemas: la interactiva necesita un terminal."""

    def __init__(self, env, home):
        self.n = 0
        self.p = subprocess.Popen([shutil.which("copilot"), "--acp", "--allow-all-tools", "--no-auto-update"], env=env, cwd=home, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
        self.call("initialize", protocolVersion=1, clientCapabilities={})
        self.id = self.call("session/new", cwd=home, mcpServers=[])["sessionId"]

    def call(self, method, **params):
        self.n += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        for l in self.p.stdout:
            d = json.loads(l)
            if d.get("id") == self.n and "method" not in d:
                return d["result"]
        raise RuntimeError(f"copilot --acp se ha cerrado en {method}")

    def turn(self, n):
        self.call("session/prompt", sessionId=self.id, prompt=[{"type": "text", "text": f"Responde solo: {n}"}])

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=30)


def copilot_quiet(env, home, out):
    """Un mensaje, la sesión quieta hasta que Forge vacía el fichero, y otro mensaje. Con 70 s de reposo, entre medias llegan métricas, una vez por minuto. Devuelve cuántas."""
    session = CopilotSession(env, home)
    try:
        session.turn(1)
        metrics, end = 0, time.time() + 150
        while not metrics or os.path.getsize(out):
            if time.time() > end:
                raise RuntimeError(f"el fichero no se vacía con la sesión abierta y quieta ({metrics} métricas)")
            time.sleep(1)
            if not os.path.exists(out):
                continue
            with open(out, encoding="utf-8") as f:
                metrics = max(metrics, sum('"type":"metric"' in l for l in f))
            translate(home + "/forge", idle="70s")
        session.turn(2)
        session.close()
    finally:
        session.p.kill()
    return metrics


def copilot_case(case):
    name = f"copilot-{case}"
    home = os.path.join(ROOT, name)
    os.makedirs(home + "/cfg")
    os.makedirs(home + "/forge/telemetry")
    out = os.path.join(home, "forge", "telemetry", "copilot-cli.jsonl")
    env = {**clean_env(), "COPILOT_HOME": home + "/cfg", "COPILOT_OTEL_FILE_EXPORTER_PATH": out, "COPILOT_PROVIDER_BASE_URL": MODEL + "/v1", "COPILOT_PROVIDER_API_KEY": name,
           "COPILOT_MODEL": "gpt-5.4", "COPILOT_OFFLINE": "true"}
    turn = lambda n: run(["copilot", "-p", f"Responde solo: {n}", "--allow-all-tools", "-s", "--no-auto-update"], env, home)
    errs, emptied, extra = [], 0, {}
    if case == "quiet":
        emptied, extra["metrics"] = 1, copilot_quiet(env, home, out)
    go = lambda text: errs.append((r := turn(text)).returncode and (r.stderr or r.stdout)[-300:])
    # file: cuatro mensajes sueltos. truncate: dos sesiones largas a la vez, y Forge lee y vacía el fichero cada segundo, sin esperar. La espera la prueba quiet.
    ts = [threading.Thread(target=go, args=(n if case == "file" else f"{n} LENTO",)) for n in range(1, {"file": 5, "truncate": 3, "quiet": 1}[case])]
    for t in ts:
        t.start()
        if case == "file":
            t.join()
    while any(t.is_alive() for t in ts):
        time.sleep(1)
        if not os.path.exists(out) or not os.path.getsize(out):
            continue
        translate(home + "/forge", idle="0s")
        emptied += not os.path.getsize(out) and all(t.is_alive() for t in ts)
    [t.join() for t in ts]
    translate(home + "/forge")
    uses = translate(home + "/forge", "25h")  # sin hooks, las llamadas esperan su carpeta 24 h
    got = [(sum(u["tokens"][k] for k in ("input", "cacheRead", "cacheWrite5m")), u["tokens"]["output"]) for u in uses]
    if case == "truncate" and emptied < 2:
        raise RuntimeError(f"solo se ha vaciado {emptied} veces con las dos sesiones abiertas")
    return report(name, got, {"emptied": emptied, **extra, "errors": sorted({str(e) for e in errs if e})[:3]})


NET_CASES = ("plain", "kill", "crash", "long", "slow", "exit")
CASES = {**{t: NET_CASES for t in ("claude", "codex", "opencode")}, "copilot": ("file", "truncate", "quiet")}
if USE_FORGE and HELD == "guard":
    CASES["claude"] = (*NET_CASES, "hook")


def one(tool, case, rows):
    try:
        if tool == "copilot":
            rows.append(copilot_case(case))
        elif case == "hook":
            rows.append(hook_case())
        elif tool == "opencode":
            with OC_LOCK:
                rows.append(network_case(tool, case))
        else:
            rows.append(network_case(tool, case))
    except Exception as e:  # un caso roto no para los demás
        rows.append(report(f"{tool}-{case}", [], {"error": repr(e)[:300]}))


def main(argv):
    if not USE_FORGE:
        subprocess.run(["go", "build", "-o", RX, "."], cwd=os.path.join(HERE, "rx"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)
    elif not os.environ.get("FORGE_BIN"):
        for name in ("forge", *(["forge-daemon"] if OS == "Windows" else [])):
            subprocess.run(["go", "build", "-o", os.path.join(ROOT, name + EXE), "./cmd/" + name], cwd=os.path.join(HERE, "../../cli"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)
    if shutil.which("copilot") and (not argv or argv[0] == "copilot"):
        build_translate()
    model = subprocess.Popen([sys.executable, os.path.join(HERE, "model.py"), MODEL.rsplit(":", 1)[1], CALLS])
    todo = [(t, c) for t, cs in CASES.items() for c in cs if shutil.which(t) and (not argv or argv[0] == t) and (len(argv) < 2 or c in argv[1:])]
    print(OS, "receptor de Forge" if USE_FORGE else "receptor de prueba", {t: (run([t, "--version"]).stdout.strip().splitlines() or ["?"])[0] for t in sorted({t for t, _ in todo})}, flush=True)
    rows = []
    try:
        alone = [x for x in todo if x[1] == "hook"]
        ts = [threading.Thread(target=one, args=(t, c, rows)) for t, c in todo if (t, c) not in alone]
        [t.start() for t in ts]
        [t.join() for t in ts]
        # Al final y solo: la sesión dura lo que tarda en arrancar el guardián con el equipo libre.
        for t, c in alone:
            one(t, c, rows)
    finally:
        model.terminate()
    bad = [r["case"] for r in rows if not r["ok"] and not r["expect_loss"]]
    print(f"\n{OS}: {len(rows) - len(bad)} de {len(rows)} casos como se esperaba" + (f"; fallan: {', '.join(sorted(bad))}" if bad else ""))
    shutil.rmtree(ROOT, ignore_errors=True)
    return 1 if bad or not rows else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
