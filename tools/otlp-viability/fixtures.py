#!/usr/bin/env python3
"""Las señales de cada herramienta tal como quedan en el diario de Forge, con lo que sirvió el modelo en cada caso.

Igual que suite.py: harnesses reales, con configuración aislada y sin cuentas, contra el modelo simulado. Las recibe el
receptor de Forge, y sus hooks de carpeta ejecutan `forge hook`. Con ellas prueba sus tablas cli/internal/translate.

  python3 tools/otlp-viability/fixtures.py <destino>                 # todo lo instalado
  python3 tools/otlp-viability/fixtures.py <destino> claude cwd      # una herramienta y un caso
  cd cli && FORGE_FIXTURES=<destino> go test ./internal/translate    # la tabla, con lo que ha salido

Deja <destino>/<herramienta>/<caso>/: journal.jsonl, served.jsonl y lo que lee el recolector, para comparar con él, sin textos (lo
saca `forge debug fixtures`): transcripts/ de Claude Code y session-store.sql de Copilot CLI. De opencode, sessions.jsonl: lo que
contestaba su servicio en cada momento, sin el título. Las rutas quedan bajo /home/ana.
VS Code no se puede lanzar aquí: `port-like-vscode` es Copilot CLI, que comparte motor con su agente Copilot, enviando por el puerto.
Los casos van en serie y necesitan un pty: Linux o macOS.
"""
import datetime
import json
import os
import pty
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid

import suite as s

ASK = "Responde solo:"


def wait(cond, secs):
    end = time.time() + secs
    while not cond() and time.time() < end:
        time.sleep(.2)
    return cond()


class Case:
    """Una carpeta con su receptor, su HOME y su repo de git."""

    def __init__(self, tool, name):
        self.tool, self.name, self.key = tool, name, f"{tool}-{name}"
        self.dir = os.path.join(s.ROOT, self.key)
        self.w = self.dir + "/proyecto"
        os.makedirs(self.w + "/sub")
        git = lambda *a: subprocess.run(["git", "-C", self.w, "-c", "user.name=ana", "-c", "user.email=ana@example.com", *a], check=True, capture_output=True)
        git("init", "-q", "-b", "56-cambio-ejemplo")
        git("remote", "add", "origin", "git@github.com:acme/proyecto.git")
        git("commit", "-q", "--allow-empty", "-m", "x")
        self.rx = s.ForgeReceiver(self.key, "own")
        self.env = {**s.clean_env(), "HOME": self.dir, "FORGE_HOME": self.rx.home}
        self.sessions = []
        time.sleep(1)

    def lines(self):
        d = self.rx.home + "/telemetry"
        days = sorted(f for f in os.listdir(d) if re.fullmatch(r"[\d-]+\.[a-z]+\.jsonl", f)) if os.path.isdir(d) else []  # hay más ficheros
        rows = [json.loads(l) for f in days for l in open(os.path.join(d, f), encoding="utf-8")]
        return sorted((r for r in rows if r["kind"] != "usage"), key=lambda r: r["at"][:-1].ljust(29, "0"))  # los usos los apunta el traductor

    def anonymous(self, text):
        return text.replace(os.path.realpath(self.dir), "/home/ana").replace(self.dir, "/home/ana")

    def save(self, dst):
        dst = os.path.join(dst, {"claude": "claude_code"}.get(self.tool, self.tool), self.name)
        shutil.rmtree(dst, ignore_errors=True)
        os.makedirs(dst)
        rows = {"journal.jsonl": self.lines(), "served.jsonl": [{k: v for k, v in c.items() if k != "key"} for c in map(json.loads, open(s.CALLS, encoding="utf-8")) if c["key"] == self.key]}
        if self.sessions:
            rows["sessions.jsonl"] = self.sessions
        for name, lines in rows.items():
            with open(os.path.join(dst, name), "w", encoding="utf-8") as f:
                f.writelines(self.anonymous(json.dumps(l, ensure_ascii=False, separators=(",", ":"))) + "\n" for l in lines)
        if self.tool == "claude":
            subprocess.run([s.FORGE, "debug", "fixtures", "--tool", "claude_code"], env=self.env, check=True, capture_output=True)
            out = self.rx.home + "/diagnostics"
            shutil.copytree(os.path.join(out, os.listdir(out)[0]), dst + "/transcripts")
        if self.tool == "copilot":
            subprocess.run([s.FORGE, "debug", "fixtures", "--tool", "copilot_cli"], env=self.env, check=True, capture_output=True)
            for root, _, files in os.walk(self.rx.home + "/diagnostics"):
                if "session-store.sql" in files:
                    shutil.copy(os.path.join(root, "session-store.sql"), dst)
        print(f"  {self.key}: {sum(l['kind'] == 'call' for l in rows['journal.jsonl'])} llamadas en el diario, {sum('total' in c for c in rows['served.jsonl'])} servidas", flush=True)


# ---------------------------------------------------------------- Claude Code
CLAUDE = {
    "tool": [f"{ASK} HERRAMIENTA"],
    "subagent": [f"{ASK} SUBAGENTE"],
    "worktree": [f"{ASK} SUBAGENTE WORKTREE"],
    "cwd": [f"{ASK} HERRAMIENTA CARPETA", f"{ASK} 2"],
    "clear": [f"{ASK} 1", "/clear", f"{ASK} 2", "/context"],
    "compact-manual": [f"{ASK} 1", f"{ASK} HERRAMIENTA", "/compact", f"{ASK} 2"],
    "compact-auto": [f"{ASK} 1", f"{ASK} TOKENS=990000", f"{ASK} 2", f"{ASK} 3"],
    "resume": [f"{ASK} 1"],
    "cancel": [f"{ASK} 1", f"{ASK} LARGO", f"{ASK} GOTEO", f"{ASK} HERRAMIENTA DORMIR", f"{ASK} 2"],
    "suggestion": [f"{ASK} 1", f"{ASK} HERRAMIENTA", "/exit"],  # interactiva: títulos y sugerencias
}


def claude_session(c, turns, *args):
    p = subprocess.Popen([shutil.which("claude"), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "haiku", "--dangerously-skip-permissions", *args],
                         cwd=c.w, env=c.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    sid = None

    def send(d):
        p.stdin.write(json.dumps(d) + "\n")
        p.stdin.flush()

    for text in turns:
        send({"type": "user", "message": {"role": "user", "content": text}})
        if any(k in text for k in ("LARGO", "GOTEO", "DORMIR")):
            threading.Timer(4, send, [{"type": "control_request", "request_id": "c1", "request": {"subtype": "interrupt"}}]).start()
        for line in p.stdout:
            d = json.loads(line)
            sid = d.get("session_id") or sid
            if d.get("type") == "result":
                break
    p.stdin.close()
    p.wait(timeout=60)
    return sid


def terminal(c, cmd, ready, turns, pause):
    """Una sesión interactiva: escribe cada mensaje cuando la interfaz está lista."""
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(c.w)
        os.execve(cmd[0], cmd, c.env)

    def drain():
        try:
            while True:
                if b"\x1b[6n" in os.read(fd, 65536):  # pregunta dónde está el cursor
                    os.write(fd, b"\x1b[1;1R")
        except OSError:
            pass
    threading.Thread(target=drain, daemon=True).start()
    ready(fd)
    try:
        for t in turns:
            time.sleep(3)
            os.write(fd, t.encode()), time.sleep(1), os.write(fd, b"\r")
            time.sleep(pause)
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass
    os.waitpid(pid, 0)


def claude(c):
    cfg = c.dir + "/claude"
    os.makedirs(cfg)
    hook = lambda name: [{"hooks": [{"type": "command", "command": s.FORGE, "args": ["hook", name], "timeout": 5}]}]  # como hook.ClaudeCode
    with open(cfg + "/settings.json", "w") as f:
        json.dump({"autoCompactEnabled": True, "hooks": {e: hook(e) for e in ("SessionStart", "CwdChanged", "SubagentStart")},
                   "env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_METRICS_EXPORTER": "none", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json", "OTEL_EXPORTER_OTLP_ENDPOINT": c.rx.url}}, f)
    with open(cfg + "/.claude.json", "w") as f:  # sin las preguntas del primer arranque
        json.dump({"hasCompletedOnboarding": True, "theme": "dark", "customApiKeyResponses": {"approved": [c.key[-20:]], "rejected": []},
                   "projects": {os.path.realpath(c.w): {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}}, f)
    c.env.update({"ANTHROPIC_BASE_URL": s.MODEL, "ANTHROPIC_API_KEY": c.key, "CLAUDE_CONFIG_DIR": cfg, "DISABLE_AUTOUPDATER": "1"})
    if c.name == "suggestion":
        started = lambda: any(l["kind"] == "folder" for l in c.lines())

        def ready(fd):
            if not wait(started, 5):  # pregunta si se fía de los permisos: la segunda opción es que sí
                os.write(fd, b"\x1b[B"), time.sleep(.5), os.write(fd, b"\r")
                wait(started, 10)
        return terminal(c, [shutil.which("claude"), "--model", "haiku", "--dangerously-skip-permissions"], ready, CLAUDE[c.name], 9)
    sid = claude_session(c, CLAUDE[c.name])
    if c.name == "resume":
        claude_session(c, [f"{ASK} 2"], "--resume", sid)


# ---------------------------------------------------------------- Codex
class CodexServer:
    """`codex app-server`, el motor de su interfaz y de su extensión: permite compactar, cancelar y dos sesiones a la vez."""

    def __init__(self, c):
        self.c, self.n, self.msgs = c, 0, []
        self.p = subprocess.Popen([shutil.which("codex"), "app-server"], cwd=c.w, env=c.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        threading.Thread(target=lambda: [self.msgs.append(json.loads(l)) for l in self.p.stdout], daemon=True).start()
        self.call("initialize", {"clientInfo": {"name": "forge-probe", "version": "0"}})
        self.p.stdin.write('{"method":"initialized"}\n')

    def call(self, method, params):
        self.n += 1
        n = self.n
        self.p.stdin.write(json.dumps({"id": n, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        return (wait(lambda: next((m for m in self.msgs if m.get("id") == n and ("result" in m or "error" in m)), None), 30) or {}).get("result") or {}

    def thread(self, cwd):
        return self.call("thread/start", {"cwd": cwd, "approvalPolicy": "never", "sandbox": "danger-full-access"})["thread"]["id"]

    def ended(self, tid=None):
        return sum(m.get("method") == "turn/completed" and tid in (None, m["params"].get("threadId")) for m in self.msgs)

    def turn(self, tid, text, cancel=0):
        k = self.ended(tid)
        t = self.call("turn/start", {"threadId": tid, "input": [{"type": "text", "text": text}]})
        if cancel:
            time.sleep(cancel)
            self.call("turn/interrupt", {"threadId": tid, "turnId": t["turn"]["id"]})
        wait(lambda: self.ended(tid) > k, 60)

    def compact(self, tid):
        k = self.ended(tid)
        self.call("thread/compact/start", {"threadId": tid})
        wait(lambda: self.ended(tid) > k, 40)

    def close(self):
        time.sleep(2)
        self.p.stdin.close()
        try:
            self.p.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.p.terminate()


def codex(c):
    home = c.dir + "/codex"
    os.makedirs(home)
    ends = "".join(f'{k} = {{ otlp-http = {{ endpoint = "{c.rx.url}/v1/{p}", protocol = "json" }} }}\n' for k, p in (("exporter", "logs"), ("trace_exporter", "traces")))
    with open(home + "/config.toml", "w") as f:
        f.write(f'model = "gpt-5.4"\nmodel_provider = "mock"\nmodel_reasoning_effort = "medium"\ncheck_for_update_on_startup = false\n'
                + ("model_auto_compact_token_limit = 50000\n" if c.name == "compact-auto" else "")
                + f'[model_providers.mock]\nname = "mock"\nbase_url = "{s.MODEL}/v1"\nenv_key = "PROBE_KEY"\nwire_api = "responses"\nrequest_max_retries = 1\nstream_max_retries = 1\n'
                f'[analytics]\nenabled = false\n[otel]\nlog_user_prompt = false\nmetrics_exporter = "none"\ntool_result = {{ max_bytes = 0 }}\n{ends}[projects."{os.path.realpath(c.w)}"]\ntrust_level = "trusted"\n')
    c.env.update({"CODEX_HOME": home, "PROBE_KEY": c.key})
    exe = lambda *a: s.run(["codex", "exec", *a[:-1], "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", a[-1]], c.env, c.w)
    if c.name == "tool":
        return exe(f"{ASK} HERRAMIENTA")
    if c.name == "resume":
        return exe(f"{ASK} 1"), exe("resume", "--last", f"{ASK} 2")
    if c.name == "title":
        terminal(c, [shutil.which("codex"), "--dangerously-bypass-approvals-and-sandbox", f"{ASK} 1"], lambda _: time.sleep(9), ["/quit"], 5)
        s.run(["codex", "app-server", "daemon", "stop"], c.env, c.w)
        return subprocess.run(["pkill", "-f", c.dir])  # deja otro proceso, el que la actualiza
    x = CodexServer(c)
    t = x.thread(c.w)
    if c.name == "subagent":  # con `codex exec`, el proceso acaba antes que el subagente
        x.turn(t, f"{ASK} SUBAGENTE")
        wait(lambda: x.ended() > 1, 15)
    elif c.name == "compact-manual":
        x.turn(t, f"{ASK} 1"), x.turn(t, f"{ASK} HERRAMIENTA"), x.compact(t), x.turn(t, f"{ASK} 2")
    elif c.name == "compact-auto":
        x.turn(t, f"{ASK} 1"), x.turn(t, f"{ASK} HERRAMIENTA=2 TOKENS=60000"), x.turn(t, f"{ASK} 2")
    elif c.name == "cancel":
        x.turn(t, f"{ASK} 1"), x.turn(t, f"{ASK} GOTEO", 4), x.turn(t, f"{ASK} HERRAMIENTA DORMIR", 6), x.turn(t, f"{ASK} 2")
    elif c.name == "two-sessions":
        ts = [threading.Thread(target=x.turn, args=(i, f"{ASK} HERRAMIENTA=3 SESION-{k}")) for k, i in enumerate((t, x.thread(c.w + "/sub")))]
        [z.start() for z in ts], [z.join() for z in ts]
    x.close()


# ---------------------------------------------------------------- Copilot CLI
COPILOT = {
    "tool": [f"{ASK} HERRAMIENTA=2"],
    "subagent": [f"{ASK} SUBAGENTE"],
    "nested-subagent": [f"{ASK} SUBAGENTE ANIDADO"],
    "compact-manual": [f"{ASK} 1", "/compact", f"{ASK} 2", "/compact"],  # el último, sin aviso posterior
    "compact-auto": [f"{ASK} 1", f"{ASK} HERRAMIENTA=2 TOKENS=97000", f"{ASK} 2"],
    "error": [f"{ASK} ERR500x2", f"{ASK} ERR500"],
    "cancel": [f"{ASK} 1", f"{ASK} LARGO", f"{ASK} GOTEO", f"{ASK} HERRAMIENTA DORMIR"],
    "credits": [f"{ASK} CREDITOS SUBAGENTE", "/compact", f"{ASK} CREDITOS HERRAMIENTA"],  # como una llamada de GitHub
    "port-like-vscode": [f"{ASK} CREDITOS SUBAGENTE"],
}


def copilot(c):
    home = c.dir + "/copilot"
    os.makedirs(home + "/hooks")
    hook = lambda name: [{"type": "command", "bash": f"'{s.FORGE}' hook {name}", "timeoutSec": 5}]  # como hook.Copilot
    with open(home + "/hooks/forge.json", "w") as f:
        json.dump({"version": 1, "hooks": {e: hook(e) for e in ("agentStop", "sessionEnd")}}, f)
    c.env.update({"COPILOT_HOME": home, "COPILOT_PROVIDER_BASE_URL": s.MODEL + "/v1", "COPILOT_PROVIDER_API_KEY": c.key, "COPILOT_MODEL": "gpt-5.4", "COPILOT_OFFLINE": "true"})
    if c.name == "port-like-vscode":
        c.env.update({"OTEL_EXPORTER_OTLP_ENDPOINT": c.rx.url, "OTEL_RESOURCE_ATTRIBUTES": "service.namespace=vscode.agent-host"})
    else:
        c.env["COPILOT_OTEL_FILE_EXPORTER_PATH"] = c.rx.home + "/telemetry/copilot-cli.jsonl"
    if c.name == "compact-auto":
        c.env["COPILOT_PROVIDER_MAX_PROMPT_TOKENS"] = "100000"
    sid = str(uuid.uuid4())
    for n, text in enumerate(COPILOT[c.name]):
        p = subprocess.Popen([shutil.which("copilot"), "-p", text, "--allow-all-tools", "--no-auto-update", f"--resume={sid}" if n else f"--session-id={sid}"],
                             cwd=c.w, env=c.env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if any(k in text for k in ("LARGO", "GOTEO", "DORMIR")):
            time.sleep(6)
            p.send_signal(signal.SIGINT)
        p.wait(timeout=90)
    s.translate(c.rx.home)  # pasa el fichero al diario


# ---------------------------------------------------------------- opencode
FILL = " y relleno" * 8500  # dos mensajes así dejan atrás un resumen ya preparado
LOOK = None  # preguntar al servicio, como haría Forge
OPENCODE = {
    "tool": ["HERRAMIENTA", LOOK],
    "subagent": ["SUBAGENTE", LOOK],
    "resume": ["1", LOOK, "2", LOOK],
    "title": ["1", LOOK],
    "failed": ["ERR500x2", "ERR400", LOOK],
    "cancel": ["1", "LARGO", "GOTEO", "HERRAMIENTA DORMIR", "2", LOOK],
    "move": ["1", LOOK, "/move", "2", "HERRAMIENTA", LOOK],
    "compact-manual": ["1", "HERRAMIENTA", LOOK, "/compact", LOOK, "2", "/compact", LOOK, "3", LOOK],
    # Sin elegir modelo, con el de la configuración: el servicio no dice cuál es.
    "compact-default": ["1", LOOK, "/compact", LOOK, "2", LOOK],
    "compact-auto": ["1", "TOKENS=95000", LOOK, "2", LOOK, "3", LOOK],
    # En segundo plano: el resumen se aprovecha, se queda sin usar, se sustituye por otro, se corta a mitad para sustituirlo,
    # se corta al parar el servicio, el modelo falla, y no vale (gasta dos llamadas y falla).
    "compact-background": ["1", "TOKENS=70000", LOOK, "TOKENS=95000", LOOK, "2", LOOK],
    "compact-unused": ["1", "RESUMENLENTO TOKENS=70000", LOOK, "2", 9, LOOK],
    "compact-replaced": ["1", "TOKENS=44000", LOOK, "TOKENS=45000" + FILL, "TOKENS=46000" + FILL, LOOK, "2", LOOK],
    "compact-overtaken": ["1", "RESUMENLENTO TOKENS=44000", "TOKENS=45000" + FILL, "TOKENS=46000" + FILL, LOOK, 9, LOOK],
    "compact-stopped": ["1", "RESUMENLENTO TOKENS=70000", "/stop", LOOK],
    "compact-failed": ["1", "RESUMENERR400 TOKENS=70000", LOOK, "2", LOOK],
    "compact-broken": ["1", "RESUMENROTO TOKENS=70000", LOOK, "2", LOOK],
}


def opencode(c):
    c.env.update({**{f"XDG_{k}_HOME": f"{c.dir}/{k.lower()}" for k in ("CONFIG", "STATE", "DATA", "CACHE")}, "OPENCODE_DISABLE_AUTOUPDATE": "1"})
    os.makedirs(c.dir + "/config/opencode")
    default = c.name == "compact-default"
    with open(c.dir + "/config/opencode/opencode.json", "w") as f:
        json.dump({**({"model": "mock/m"} if default else {}), "compaction": {"background": c.name != "compact-auto"},
                   "provider": {"mock": {"npm": "@ai-sdk/openai-compatible", "name": "mock", "options": {"baseURL": s.MODEL + "/v1", "apiKey": c.key},
                                         "models": {"m": {"name": "m", "limit": {"context": 100000, "output": 1000}, "cost": {"input": 1, "output": 2, "cache_read": .1, "cache_write": 1.25}}}}}}, f)
    oc = lambda *a: s.run(["opencode", *a], c.env, c.w)
    api = lambda *a: json.loads(oc("api", *a).stdout)["data"]
    oc("service", "set", "env", "OTEL_EXPORTER_OTLP_ENDPOINT", c.rx.url)
    oc("service", "start")
    sid = None

    def look():
        time.sleep(1.5)  # libre del todo
        at, active = time.time(), api("session.active")
        for i in [x["id"] for x in api("session.list")]:
            d = api("session.get", "--param", f"sessionID={i}")
            d.pop("title", None)
            c.sessions.append({"at": datetime.datetime.fromtimestamp(at, datetime.timezone.utc).isoformat(), "active": i in active, "data": d})

    try:
        for step in OPENCODE[c.name]:
            if step is LOOK:
                look()
            elif step == "/compact":
                oc("api", "session.compact", "--param", f"sessionID={sid}", "-d", "{}")
                oc("api", "POST", f"/api/experimental/session/{sid}/wait")
            elif step == "/move":
                oc("api", "session.move", "--param", f"sessionID={sid}", "-d", json.dumps({"directory": c.w + "/sub"}))
            elif step == "/stop":
                time.sleep(2)
                oc("service", "stop")
                oc("service", "start")
            elif isinstance(step, int):
                time.sleep(step)
            else:
                if any(k in step for k in ("LARGO", "GOTEO", "DORMIR")):
                    threading.Timer(4, oc, ["api", "session.interrupt", "--param", f"sessionID={sid}"]).start()
                oc("run", *([] if default else ["-m", "mock/m"]), "--auto", *(["-s", sid] if sid else [] if c.name == "title" else ["--title", "TEXTO-CENTINELA-TITULO"]), f"{ASK} {step}")
                sid = sid or next(x["id"] for x in api("session.list") if not x.get("parentID"))
        time.sleep(7)  # lo que tarda en enviar lo último
    finally:
        oc("service", "stop")


CASES = {"copilot": (copilot, tuple(COPILOT)), "claude": (claude, tuple(CLAUDE)), "codex": (codex, ("tool", "subagent", "two-sessions", "resume", "compact-manual", "compact-auto", "cancel", "title")),
         "opencode": (opencode, tuple(OPENCODE))}


def main(argv):
    dst = os.path.abspath(argv[0])
    if not os.environ.get("FORGE_BIN"):
        subprocess.run(["go", "build", "-o", s.FORGE, "./cmd/forge"], cwd=os.path.join(s.HERE, "../../cli"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)
    s.build_translate()
    model = subprocess.Popen([sys.executable, os.path.join(s.HERE, "model.py"), s.MODEL.rsplit(":", 1)[1], s.CALLS])
    try:
        for tool, (run, cases) in CASES.items():
            if (len(argv) > 1 and argv[1] != tool) or not shutil.which(tool):
                continue
            print(re.sub(r"\s+", " ", s.run([tool, "--version"]).stdout.strip()), flush=True)
            for name in cases:
                if len(argv) > 2 and name not in argv[2:]:
                    continue
                c = Case(tool, name)
                try:
                    run(c)
                    time.sleep(2)
                finally:
                    c.rx.close()
                c.save(dst)
    finally:
        model.terminate()
        shutil.rmtree(s.ROOT, ignore_errors=True)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1:])
