#!/usr/bin/env python3
"""¿Llega por OpenTelemetry cada llamada de cada harness, también con Forge caído?

Lanza los harnesses reales, con configuración aislada y sin cuentas, contra un modelo simulado
(model.py) y un receptor en Go (rx/). Compara los tokens que sirvió el modelo con los que llegaron.

  python3 tools/otlp-viability/suite.py                 # todo lo instalado
  python3 tools/otlp-viability/suite.py claude kill     # un harness y un caso

Casos en los que no se puede perder nada:
  kill    el receptor muere antes de cada mensaje
  crash   muere al acabar el mensaje, mientras la sesión se cierra: el peor momento
  long    mensajes largos (12 s) con el receptor muriendo cada 1,5 s, y la sesión se cierra al acabar
Más allá de lo que se exige (el receptor vuelve en menos de 2 s): 45 s sin atender, con la sesión abierta
(slow) o cerrada mientras tanto (exit). Control: plain, puerto cerrado 15 s; se espera pérdida.
El puerto lo guarda el sistema: launchd (macOS), systemd (Linux) o un proceso guardián (Windows, y WSL sin
systemd con FORGE_HELD=guard). Copilot CLI escribe a un fichero: file (mensajes sueltos) y rotate (Forge aparta el fichero con la sesión abierta).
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

HERE = os.path.dirname(os.path.abspath(__file__))
OS = {"darwin": "macOS", "win32": "Windows"}.get(sys.platform, "Linux")
HELD = os.environ.get("FORGE_HELD") or {"macOS": "launchd", "Linux": "systemd", "Windows": "guard"}[OS]
DOWN, WAIT, TOKEN = 45, 7, "forge-probe-token"
ROOT = os.path.realpath(tempfile.mkdtemp(prefix="forge-viability-"))
CALLS, RX = os.path.join(ROOT, "calls.jsonl"), os.path.join(ROOT, "rx.exe")
OC_LOCK = threading.Lock()  # opencode: un solo servicio a la vez


def free_port():
    while True:  # fuera del rango de puertos de salida: si no, otra conexión puede quedárselo antes de usarlo
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port := random.randrange(20000, 30000)))
                return port
            except OSError:
                pass


MODEL = f"http://127.0.0.1:{free_port()}"


def run(cmd, env=None, cwd=None, timeout=90, **kw):
    exe = shutil.which(cmd[0]) or cmd[0]  # en Windows, npm instala .cmd
    return subprocess.run([exe, *cmd[1:]], cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, stdin=subprocess.DEVNULL, **kw)


class Receiver:
    def __init__(self, name, mode):
        self.name, self.mode, self.port = name, mode, free_port()
        self.out, self.proc, self.unit = os.path.join(ROOT, name + ".rx.jsonl"), None, f"forge-viability-{os.getpid()}-{name}"
        self.url = f"http://127.0.0.1:{self.port}"
        getattr(self, "_" + mode)()

    def _own(self):
        self.proc = subprocess.Popen([RX, "own", self.out, str(self.port)])

    def _guard(self):
        self.proc = subprocess.Popen([RX, "guard", self.out, str(self.port)])

    def _launchd(self):
        self.plist = os.path.join(ROOT, self.unit + ".plist")
        with open(self.plist, "wb") as f:
            plistlib.dump({"Label": self.unit, "ProgramArguments": [RX, "launchd", self.out], "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 1,
                           "inetdCompatibility": {"Wait": True}, "Sockets": {"L": {"SockNodeName": "127.0.0.1", "SockServiceName": str(self.port), "SockFamily": "IPv4"}}}, f)
        subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", self.plist], check=True)

    def _systemd(self):
        d = os.path.expanduser("~/.config/systemd/user")
        os.makedirs(d, exist_ok=True)
        with open(f"{d}/{self.unit}.socket", "w") as f:
            f.write(f"[Socket]\nListenStream=127.0.0.1:{self.port}\n")
        with open(f"{d}/{self.unit}.service", "w") as f:
            f.write(f"[Unit]\nStartLimitIntervalSec=0\n[Service]\nExecStart={RX} systemd {self.out}\n")
        subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
        subprocess.run(["systemctl", "--user", "start", self.unit + ".socket"], check=True)

    def kill(self):
        try:
            with open(self.out + ".pid") as f:
                pid = int(f.read())
            os.remove(self.out + ".pid")  # antes de matarlo: después ya puede ser el del receptor siguiente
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


class Claude:
    def __init__(self, name, rx):
        home = os.path.join(ROOT, name)
        os.makedirs(home + "/cfg", exist_ok=True)
        with open(home + "/cfg/settings.json", "w") as f:
            json.dump({"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_METRICS_EXPORTER": "none", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
                               "OTEL_EXPORTER_OTLP_ENDPOINT": rx.url, "OTEL_EXPORTER_OTLP_HEADERS": f"x-forge-token={TOKEN}"}}, f)
        env = {**clean_env(), "ANTHROPIC_BASE_URL": MODEL, "ANTHROPIC_API_KEY": name, "CLAUDE_CONFIG_DIR": home + "/cfg", "DISABLE_AUTOUPDATER": "1"}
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
        return (a["input_tokens"], a["output_tokens"]) if a.get("event.name") == "api_request" else None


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
        time.sleep(4)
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
                    f'exporter = {{ otlp-http = {{ endpoint = "{rx.url}/v1/logs", protocol = "json", headers = {{ x-forge-token = "{TOKEN}" }} }} }}\n')

    def turn(self, n):
        r = run(["codex", "exec", "--skip-git-repo-check", f"Responde solo: {n}"], self.env, self.home + "/w")
        if r.returncode:
            print("   codex:", (r.stderr or r.stdout)[-400:])

    def close(self):
        pass

    @staticmethod
    def usage(name, a):
        return (a["input_token_count"], a["output_token_count"]) if a.get("event.kind") == "response.completed" and "output_token_count" in a else None


def clean_env():
    drop = ("OTEL_", "CLAUDE", "ANTHROPIC", "COPILOT_", "CODEX_", "OPENAI_", "XDG_CONFIG", "XDG_DATA", "XDG_STATE", "XDG_CACHE")
    return {k: v for k, v in os.environ.items() if not k.startswith(drop)}


def served(name):
    calls = [json.loads(l) for l in open(CALLS, encoding="utf-8")] if os.path.exists(CALLS) else []
    return [(c["in"], c["out"]) for c in calls if c["key"] == name]


def report(name, got, extra, expect_loss=False):
    want = served(name)
    ok = len(want) > 0 and sorted(want) == sorted(set(got))
    row = {"os": OS, "case": name, "ok": ok, "served": len(want), "received": len(set(got) & set(want)), "repeated": len(got) - len(set(got)), "expect_loss": expect_loss, **extra}
    print(("✅" if ok else "⚠️ pérdida esperada" if expect_loss else "❌"), json.dumps(row, ensure_ascii=False), flush=True)
    return row


def network_case(tool, case):
    name, cls = f"{tool}-{case}", {"claude": Claude, "opencode": Opencode, "codex": Codex}[tool]
    rx, kills = Receiver(name, "own" if case == "plain" else HELD), []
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
            with open(rx.out + ".delay", "w") as f:
                f.write(str(DOWN))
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
    return report(name, got, {"kills": kills, "token": tokens == {True}}, expect_loss=case == "plain")


def copilot_case(case):
    name = f"copilot-{case}"
    home = os.path.join(ROOT, name)
    os.makedirs(home + "/cfg")
    out = os.path.join(home, "otel.jsonl")
    env = {**clean_env(), "COPILOT_HOME": home + "/cfg", "COPILOT_OTEL_FILE_EXPORTER_PATH": out, "COPILOT_PROVIDER_BASE_URL": MODEL + "/v1", "COPILOT_PROVIDER_API_KEY": name,
           "COPILOT_MODEL": "gpt-5.4", "COPILOT_OFFLINE": "true"}
    turn = lambda n: run(["copilot", "-p", f"Responde solo: {n}", "--allow-all-tools", "-s", "--no-auto-update"], env, home)
    parts = []

    def take():  # lo que haría Forge: apartar el fichero y leerlo
        if os.path.exists(out):
            os.rename(out, f"{out}.{len(parts)}")
            parts.append(f"{out}.{len(parts)}")

    errs = []
    go = lambda text: errs.append((r := turn(text)).returncode and (r.stderr or r.stdout)[-300:])
    # file: cuatro turnos sueltos. rotate: dos sesiones largas a la vez mientras Forge aparta el fichero cada segundo.
    ts = [threading.Thread(target=go, args=(n if case == "file" else f"{n} LENTO",)) for n in range(1, 5 if case == "file" else 3)]
    for t in ts:
        t.start()
        if case == "file":
            t.join()
    while any(t.is_alive() for t in ts):
        time.sleep(1)
        try:
            take()
        except OSError as e:  # Windows: el fichero puede estar en uso
            errs.append(type(e).__name__)
    [t.join() for t in ts]
    take()
    got, broken = [], 0
    for p in parts:
        for l in open(p, encoding="utf-8"):
            try:
                x = json.loads(l)
            except ValueError:
                broken += 1
                continue
            a = x.get("attributes") or {}
            if str(x.get("name", "")).startswith("chat") and "gen_ai.usage.output_tokens" in a:
                got.append((int(a["gen_ai.usage.input_tokens"]), int(a["gen_ai.usage.output_tokens"])))
    return report(name, got, {"files": len(parts), "broken_lines": broken, "errors": sorted({str(e) for e in errs if e})[:3]})


NET_CASES = ("plain", "kill", "crash", "long", "slow", "exit")
CASES = {**{t: NET_CASES for t in ("claude", "codex", "opencode")}, "copilot": ("file", "rotate")}


def one(tool, case, rows):
    try:
        if tool == "copilot":
            rows.append(copilot_case(case))
        elif tool == "opencode":
            with OC_LOCK:
                rows.append(network_case(tool, case))
        else:
            rows.append(network_case(tool, case))
    except Exception as e:  # un caso roto no para los demás
        rows.append(report(f"{tool}-{case}", [], {"error": repr(e)[:300]}))


def main(argv):
    subprocess.run(["go", "build", "-o", RX, "."], cwd=os.path.join(HERE, "rx"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)
    model = subprocess.Popen([sys.executable, os.path.join(HERE, "model.py"), MODEL.rsplit(":", 1)[1], CALLS])
    todo = [(t, c) for t, cs in CASES.items() for c in cs if shutil.which(t) and (not argv or argv[0] == t) and (len(argv) < 2 or c in argv[1:])]
    print(OS, {t: (run([t, "--version"]).stdout.strip().splitlines() or ["?"])[0] for t in sorted({t for t, _ in todo})}, flush=True)
    rows = []
    try:
        ts = [threading.Thread(target=one, args=(t, c, rows)) for t, c in todo]
        [t.start() for t in ts]
        [t.join() for t in ts]
    finally:
        model.terminate()
    bad = [r["case"] for r in rows if not r["ok"] and not r["expect_loss"]]
    print(f"\n{OS}: {len(rows) - len(bad)} de {len(rows)} casos como se esperaba" + (f"; fallan: {', '.join(sorted(bad))}" if bad else ""))
    shutil.rmtree(ROOT, ignore_errors=True)
    return 1 if bad or not rows else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
