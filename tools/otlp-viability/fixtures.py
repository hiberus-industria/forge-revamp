#!/usr/bin/env python3
"""Las señales de cada herramienta tal como quedan en el diario de Forge, con lo que sirvió el modelo en cada caso.

Igual que suite.py: harnesses reales, con configuración aislada y sin cuentas, contra el modelo simulado. Las recibe el
receptor de Forge, y sus hooks de carpeta ejecutan `forge hook`. Con ellas prueba sus tablas cli/internal/translate.

  python3 tools/otlp-viability/fixtures.py <destino>                 # todo lo instalado
  python3 tools/otlp-viability/fixtures.py <destino> claude cwd      # una herramienta y un caso
  cd cli && FORGE_FIXTURES=<destino> go test ./internal/translate    # la tabla, con lo que ha salido

Deja <destino>/<herramienta>/<caso>/: journal.jsonl, served.jsonl y, de Claude Code, transcripts/ (sin textos: los saca
`forge debug fixtures`), para comparar con lo que contaba el recolector. Las rutas quedan bajo /home/ana.
Los casos van en serie y necesitan un pty: Linux o macOS.
"""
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
        time.sleep(1)

    def lines(self):
        d = self.rx.home + "/telemetry"
        return [json.loads(l) for f in sorted(os.listdir(d)) for l in open(os.path.join(d, f), encoding="utf-8")] if os.path.isdir(d) else []

    def anonymous(self, text):
        return text.replace(os.path.realpath(self.dir), "/home/ana").replace(self.dir, "/home/ana")

    def save(self, dst):
        dst = os.path.join(dst, {"claude": "claude_code"}.get(self.tool, self.tool), self.name)
        shutil.rmtree(dst, ignore_errors=True)
        os.makedirs(dst)
        rows = {"journal.jsonl": self.lines(), "served.jsonl": [{k: v for k, v in c.items() if k != "key"} for c in map(json.loads, open(s.CALLS, encoding="utf-8")) if c["key"] == self.key]}
        for name, lines in rows.items():
            with open(os.path.join(dst, name), "w", encoding="utf-8") as f:
                f.writelines(self.anonymous(json.dumps(l, ensure_ascii=False, separators=(",", ":"))) + "\n" for l in lines)
        if self.tool == "claude":
            subprocess.run([s.FORGE, "debug", "fixtures", "--tool", "claude_code"], env=self.env, check=True, capture_output=True)
            out = self.rx.home + "/diagnostics"
            shutil.copytree(os.path.join(out, os.listdir(out)[0]), dst + "/transcripts")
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


CASES = {"claude": (claude, tuple(CLAUDE)), "codex": (codex, ("tool", "subagent", "two-sessions", "resume", "compact-manual", "compact-auto", "cancel", "title"))}


def main(argv):
    dst = os.path.abspath(argv[0])
    if not os.environ.get("FORGE_BIN"):
        subprocess.run(["go", "build", "-o", s.FORGE, "./cmd/forge"], cwd=os.path.join(s.HERE, "../../cli"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)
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
