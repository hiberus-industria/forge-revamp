#!/usr/bin/env python3
"""Sondas de comportamiento de los harnesses (Claude Code, Copilot CLI, opencode).

Lanza escenarios fijos con el modelo más barato y esfuerzo bajo en un directorio
temporal y lee SOLO metadatos de lo que el harness guarda en local (tipos, claves,
contadores de tokens, ids). Nunca imprime texto de prompts, respuestas ni código.

Uso:
  python3 tools/harness-probe/probe.py all            # todos los escenarios
  python3 tools/harness-probe/probe.py copilot turns  # uno concreto
  python3 tools/harness-probe/probe.py --list

Cada escenario imprime las comprobaciones con ✅/❌ y la versión del harness. El
resultado se copia a docs/research/harness-probes.md (tabla de comprobaciones).
Una duda sobre cómo se comporta un harness se resuelve añadiendo aquí un escenario.
"""
import glob
import http.server
import json
import os
import plistlib
import pty
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter

HOME = os.path.expanduser("~")
PROMPT = "Ejecuta el comando ls con tu herramienta de shell y responde solo: ok"
TURNS = 3

# Modelo más barato de cada harness (revisar si desaparece).
CHEAP = {
    "claude": ["--model", "haiku"],
    "copilot": ["--model", "claude-haiku-4.5"],
    "opencode": ["-m", "litellm/glm-5.3-flash"],
}


def sh(cmd, cwd, env=None, timeout=300):
    e = dict(os.environ, **(env or {}))
    r = subprocess.run(cmd, cwd=cwd, env=e, capture_output=True, text=True, timeout=timeout)
    return r.stdout


def version(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout.strip().splitlines()[0]


def snapshot_db(path):
    """Copia la BD (y su WAL) para leerla sin bloquear al harness."""
    d = tempfile.mkdtemp(prefix="probe-db-")
    dst = os.path.join(d, os.path.basename(path))
    shutil.copy(path, dst)
    if os.path.exists(path + "-wal"):
        shutil.copy(path + "-wal", dst + "-wal")
    return sqlite3.connect(dst)


def workspace():
    w = os.path.realpath(tempfile.mkdtemp(prefix="forge-probe-"))  # macOS: /var → /private/var
    subprocess.run(["git", "init", "-q", "-b", "56-probe"], cwd=w)
    open(os.path.join(w, "a.txt"), "w").write("x\n")
    return w


def check(name, ok, detail=""):
    print(f"  {'✅' if ok else '❌'} {name}" + (f" ({detail})" if detail else ""))
    return ok


# ---------------------------------------------------------------- Claude Code
def cc_dir(sid):
    """Carpeta del proyecto que contiene el transcript de la sesión."""
    return os.path.dirname(glob.glob(os.path.join(HOME, ".claude/projects", "*", sid + ".jsonl"))[0])


def claude_run(w, extra=(), env=None):
    out = sh(["claude", "-p", PROMPT, "--output-format", "json", "--allowedTools", "Bash(ls*)", *CHEAP["claude"], *extra], w, env)
    return json.loads(out)["session_id"]


def claude_turns():
    w = workspace()
    sid = claude_run(w)
    for _ in range(TURNS - 1):
        claude_run(w, ["--resume", sid])
    lines = [json.loads(l) for l in open(os.path.join(cc_dir(sid), sid + ".jsonl"))]
    users = [l for l in lines if l.get("type") == "user" and not any(
        isinstance(c, dict) and c.get("type") == "tool_result" for c in (l.get("message", {}).get("content") or []))]
    asst = [l for l in lines if l.get("type") == "assistant"]
    usage = [a["message"].get("usage", {}) for a in asst]
    check("misma sesión al reanudar", all(l.get("sessionId") == sid for l in lines if "sessionId" in l))
    check(f"{TURNS} mensajes humanos en -p", len(users) == TURNS, f"{len(users)}")
    check("en -p las líneas user no traen origin (D107)", all("origin" not in u for u in users))
    det = [u.get("output_tokens_details", {}) for u in usage]
    check("output_tokens_details.thinking_tokens presente (D111)", all("thinking_tokens" in d for d in det))
    check("thinking_tokens ≤ output_tokens: output incluye el razonamiento",
          all(d.get("thinking_tokens", 0) <= u.get("output_tokens", 0) for d, u in zip(det, usage)))


def claude_compaction():
    # --settings fuerza autoCompactEnabled: si quien ejecuta la sonda lo tiene
    # desactivado en ~/.claude/settings.json, CLAUDE_AUTOCOMPACT_PCT_OVERRIDE
    # no hace nada y no hay compactación automática.
    w = workspace()
    env = {"CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": "1"}
    auto = ["--settings", json.dumps({"autoCompactEnabled": True})]
    sid = claude_run(w, auto, env=env)
    for _ in range(2):
        claude_run(w, ["--resume", sid, *auto], env=env)
    d = os.path.join(cc_dir(sid), sid)
    rec = os.path.join(d, "subagents/model-calls/calls.jsonl.record")
    calls = [json.loads(l) for l in open(rec)] if os.path.exists(rec) else []
    came = [c["attachment"] for c in calls if c.get("attachment", {}).get("type") == "model_call" and "came" in c["attachment"]]
    main = [json.loads(l) for l in open(d + ".jsonl")]
    bound = [l for l in main if l.get("subtype") == "compact_boundary"]
    check("compactación automática en model-calls con source=compact", any(a.get("source") == "compact" for a in came))
    check("la llamada de compactación trae usage y requestId",
          bool(came) and all((a.get("came") or {}).get("usage") and a["came"].get("requestId") for a in came))
    check("compact_boundary con trigger=auto", any((b.get("compactMetadata") or {}).get("trigger") == "auto" for b in bound))


# ---------------------------------------------------------------- Copilot CLI
COPILOT_DB = os.path.join(HOME, ".copilot/session-store.db")


def copilot_run(w, extra=()):
    trust = [] if extra else ["--trust-folder"]  # --trust-folder no se admite junto a --resume
    sh(["copilot", "-p", PROMPT, *CHEAP["copilot"], "--allow-all-tools", *trust, "-C", w, "-s", "--no-auto-update", *extra], w)


def copilot_turns():
    w = workspace()
    copilot_run(w)
    db = snapshot_db(COPILOT_DB)
    sid = db.execute("select id from sessions where cwd = ? order by rowid desc limit 1", (w,)).fetchone()[0]
    for _ in range(TURNS - 1):
        copilot_run(w, [f"--resume={sid}"])
    db = snapshot_db(COPILOT_DB)
    rows = db.execute("select initiator, output_tokens, reasoning_tokens from assistant_usage_events where session_id = ? order by id", (sid,)).fetchall()
    check(f"{TURNS} filas initiator=user para {TURNS} turnos (también en -p y al reanudar)", sum(r[0] == "user" for r in rows) == TURNS,
          f"{[r[0] for r in rows]}")
    check("reasoning_tokens ≤ output_tokens: output incluye el razonamiento (D111)", all((r[2] or 0) <= (r[1] or 0) for r in rows))
    cols = [c[1] for c in db.execute("pragma table_info(sessions)")]
    check("la BD no guarda la versión del CLI (tool.version = la detectada al leer)", not any("version" in c for c in cols))


# ---------------------------------------------------------------- opencode
OPENCODE_DB = os.path.join(HOME, ".local/share/opencode/opencode.db")


def opencode_turns():
    w = workspace()
    title = f"forge-probe-{int(time.time())}"
    sh(["opencode", "run", *CHEAP["opencode"], "--title", title, PROMPT], w)
    db = snapshot_db(OPENCODE_DB)
    sid = db.execute("select id from session_v2 where title = ?", (title,)).fetchone()[0]
    for _ in range(TURNS - 1):
        sh(["opencode", "run", *CHEAP["opencode"], "-s", sid, PROMPT], w)
    db = snapshot_db(OPENCODE_DB)
    rows = db.execute("select type, json_extract(data,'$.tokens.output'), json_extract(data,'$.tokens.reasoning') "
                      "from session_message where session_id = ? order by seq", (sid,)).fetchall()
    types = [r[0] for r in rows]
    starts = sum(1 for a, b in zip(types, types[1:]) if a == "user" and b == "assistant")
    check(f"{TURNS} filas user y cada una abre una llamada", types.count("user") == TURNS and starts == TURNS, f"{types.count('user')}/{starts}")
    ver = db.execute("select version from session_v2 where id = ?", (sid,)).fetchone()[0]
    check("session_v2.version = versión del CLI", ver in version(["opencode", "--version"]), ver)
    keys = {k for (k,) in db.execute("select distinct key from session_message m, json_each(m.data) where m.type='user' and m.session_id = ?", (sid,))}
    check("las filas user de la persona solo traen claves de estructura (sin marca de origen)",
          keys <= {"text", "time", "files", "agents", "skills"}, ",".join(sorted(keys)))
    auto = {k for (k,) in db.execute("select distinct j.key from session_message m, json_each(m.data, '$.metadata') j where m.type='user'")}
    print("   claves de $.metadata en filas user de la BD (automatizaciones):", sorted(auto))


def opencode_compaction():
    """Compactación pedida por API (POST /api/session/{id}/compact): qué fila deja y qué trae."""
    w = workspace()
    title = f"forge-probe-{int(time.time())}"
    sh(["opencode", "run", *CHEAP["opencode"], "--title", title, PROMPT], w)
    db = snapshot_db(OPENCODE_DB)
    sid = db.execute("select id from session_v2 where title = ?", (title,)).fetchone()[0]
    sh(["opencode", "api", "session.compact", "--param", f"sessionID={sid}", "-d", "{}"], w)
    sh(["opencode", "api", "POST", f"/api/experimental/session/{sid}/wait"], w)
    deadline = time.time() + 120
    while True:
        db = snapshot_db(OPENCODE_DB)
        rows = db.execute("select id, type from session_message where session_id = ? order by seq", (sid,)).fetchall()
        types = [t for _, t in rows]
        done = [r for r in db.execute(
            "select 1 from session_message where session_id = ? and type = 'compaction' "
            "and (json_extract(data,'$.time.completed') is not null or json_extract(data,'$.status') in ('completed','failed'))",
            (sid,))]
        if done or time.time() > deadline:
            break
        time.sleep(3)
    print("   tipos:", types)
    comp = [i for i, t in rows if t == "compaction"]
    check("la compactación deja una fila type = 'compaction'", bool(comp), ",".join(sorted(set(types))))
    if not comp:
        return
    cid = comp[-1]
    keys = lambda path: sorted(k for (k,) in db.execute(f"select j.key from session_message m, json_each(m.data, '{path}') j where m.id = ?", (cid,)))
    print("   claves $:", keys("$"), "· $.time:", keys("$.time"), "· $.model:", keys("$.model"), "· $.tokens:", keys("$.tokens"))
    st, done_t, cost, tin, tout, prov = db.execute(
        "select json_extract(data,'$.status'), json_extract(data,'$.time.completed'), json_extract(data,'$.cost'), "
        "json_extract(data,'$.tokens.input'), json_extract(data,'$.tokens.output'), json_extract(data,'$.model.providerID') "
        "from session_message where id = ?", (cid,)).fetchone()
    print(f"   status={st} time.completed={'sí' if done_t else 'no'} cost={cost} tokens.input={tin} tokens.output={tout} provider={prov}")
    check("la fila compaction trae tokens y coste (cuesta, D89)", tin is not None and cost is not None)
    check("la fila compaction se completa con $.time.completed o $.status", done_t is not None or st in ("completed", "failed"))
    after = types[types.index("compaction") + 1:] if "compaction" in types else []
    print("   filas tras la compactación:", after)


def claude_statusline():
    """JSON de entrada de la statusline (D33, D91, D173). Sin gastar tokens: la
    statusline se pinta al arrancar, antes de cualquier mensaje. Necesita tmux;
    acepta el aviso de confianza de la carpeta (los settings del proyecto)."""
    w = workspace()
    out = os.path.join(w, "statusline-input.json")
    os.makedirs(os.path.join(w, ".claude"))
    json.dump({"statusLine": {"type": "command", "command": f"cat > {out}; echo probe"}},
              open(os.path.join(w, ".claude/settings.json"), "w"))
    exe = shutil.which("claude")
    s = "forge-probe-statusline"
    subprocess.run(["tmux", "new-session", "-d", "-s", s, "-x", "200", "-y", "50", "-c", w, f"{exe} {' '.join(CHEAP['claude'])}; sleep 30"])
    try:
        time.sleep(4)
        subprocess.run(["tmux", "send-keys", "-t", s, "Down"])  # «Yes, I trust this folder»
        time.sleep(1)
        subprocess.run(["tmux", "send-keys", "-t", s, "Enter"])
        for _ in range(20):
            if os.path.exists(out) and os.path.getsize(out) > 0:
                break
            time.sleep(1)
    finally:
        subprocess.run(["tmux", "kill-session", "-t", s], capture_output=True)
    d = json.load(open(out))
    cw = d.get("context_window") or {}
    check("trae session_id, cwd y workspace.current_dir", bool(d.get("session_id") and d.get("cwd") and (d.get("workspace") or {}).get("current_dir")))
    check("model.id sin sufijo de variante (igual que message.model del transcript)", "[" not in (d.get("model") or {}).get("id", ""), (d.get("model") or {}).get("id", ""))
    check("context_window.context_window_size numérico", isinstance(cw.get("context_window_size"), int), str(cw.get("context_window_size")))
    check("context_window.used_percentage presente (nulo antes de la primera llamada)", "used_percentage" in cw, str(cw.get("used_percentage")))

def opencode_plugin():
    """Plugin global de opencode v2 para el toast de Forge (D33, D104). Sin gastar
    tokens y sin tocar la configuración real: XDG_* aislados en un temporal, la TUI
    se arranca en un pty (`script`) unos segundos. Un plugin es una carpeta en
    `<config>/plugins/<nombre>/` con `tui.js` (y opcional `server.js`), cada uno con
    `export default {id, setup(ctx)}`."""
    root = os.path.realpath(tempfile.mkdtemp(prefix="forge-probe-oc-"))
    env = {k: os.path.join(root, k.lower()) for k in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME")}
    plug = os.path.join(env["XDG_CONFIG_HOME"], "opencode", "plugins", "forge")
    os.makedirs(plug)
    log = os.path.join(root, "tui.log")
    open(os.path.join(plug, "tui.js"), "w").write(f"""
import {{ appendFileSync }} from "node:fs";
import {{ execFileSync }} from "node:child_process";
const log = (s) => appendFileSync({json.dumps(log)}, s + "\\n");
export default {{ id: "forge-probe", setup(ctx) {{
  log("setup");
  log("toast=" + typeof ctx.ui?.toast?.show + " on=" + typeof ctx.data?.on);
  log("exec=" + execFileSync("echo", ["ok"]).toString().trim());
  ctx.ui.toast.show({{ title: "Forge", message: "forge-probe-toast", variant: "warning", duration: 5000 }});
  log("toast-called");
}} }};
""")
    w = workspace()
    screen = os.path.join(root, "screen.out")
    cmd = f"{shutil.which('opencode')} --standalone"
    try:
        subprocess.run(["script", "-qfc", cmd, screen], cwd=w, env=dict(os.environ, TERM="xterm-256color", **env),
                       stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
    except subprocess.TimeoutExpired:
        pass  # la TUI no termina sola: basta con que arranque
    lines = open(log).read().splitlines() if os.path.exists(log) else []
    check("la carpeta plugins/forge con tui.js carga y llama a setup(ctx)", "setup" in lines)
    check("ctx.ui.toast.show y ctx.data.on son funciones", "toast=function on=function" in lines)
    check("el plugin puede lanzar un comando (node:child_process)", "exec=ok" in lines)
    shown = "forge-probe-toast" in open(screen, errors="replace").read() if os.path.exists(screen) else False
    check("el toast se pinta en la TUI", "toast-called" in lines and shown)


# ------------------------------------------------- OpenTelemetry (los tres)
SUBAGENT_PROMPT = ("Lanza un único subagente en primer plano con tu herramienta de subagentes (tipo de propósito "
                   "general) con este encargo: responde solo ok. Cuando termine, responde solo: hecho")


class OtlpReceiver:
    """Receptor OTLP/HTTP JSON en 127.0.0.1, con puerto fijo entre paradas: así se
    prueba qué pasa cuando el daemon no está. Guarda los atributos en memoria."""

    def __init__(self):
        self.items, self.raw, self.hooks, self.srv, self.port = [], [], [], None, 0
        self.start()

    def start(self):
        rx = self

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("content-length", 0)))
                if self.path == "/hook":
                    rx.hooks.append(json.loads(body))
                else:
                    rx.raw.append(body.decode(errors="replace"))
                    rx._add(json.loads(body))
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *a):
                pass

        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", self.port), H)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def stop(self):
        self.srv.shutdown()
        self.srv.server_close()

    def _add(self, d):
        attrs = lambda l: {k["key"]: next(iter(k["value"].values()), None) for k in l or []}
        for r in d.get("resourceLogs", []):
            for sc in r.get("scopeLogs", []):
                self.items += [("log", attrs(x.get("attributes")).get("event.name"), attrs(x.get("attributes"))) for x in sc["logRecords"]]
        for r in d.get("resourceSpans", []):
            for sc in r.get("scopeSpans", []):
                self.items += [("span", x["name"], attrs(x.get("attributes"))) for x in sc["spans"]]

    def named(self, name):
        return [a for _, n, a in self.items if n == name]

    @property
    def url(self):
        return f"http://127.0.0.1:{self.port}"


def cc_otel_settings(rx, hooks_file, fast=True):
    """Lo que Forge dejaría en ~/.claude/settings.json: variables OTel y hooks."""
    hook = [{"hooks": [{"type": "command", "command": f"cat >> '{hooks_file}'; echo >> '{hooks_file}'"}]}]
    return ["--settings", json.dumps({
        "env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_METRICS_EXPORTER": "none",
                "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json", "OTEL_EXPORTER_OTLP_ENDPOINT": rx.url, **({"OTEL_LOGS_EXPORT_INTERVAL": "1000"} if fast else {})},
        "hooks": {e: hook for e in ("SessionStart", "UserPromptSubmit", "CwdChanged", "Stop", "SessionEnd")}})]


def read_jsonl(path):
    out = []
    for l in open(path) if os.path.exists(path) else []:
        try:
            out.append(json.loads(l))
        except ValueError:
            pass
    return out


def cc_transcript_calls(sid):
    """requestId → (initiator según el recolector de hoy, [in, out, cacheRead, cacheWrite])."""
    toks = lambda u: [u.get("input_tokens"), u.get("output_tokens"), u.get("cache_read_input_tokens") or 0, u.get("cache_creation_input_tokens") or 0]
    base, calls, pending, seen = os.path.join(cc_dir(sid), sid), {}, False, set()
    for l in read_jsonl(base + ".jsonl"):
        if l.get("type") == "user" and ((l.get("origin") or {}).get("kind") == "human" or l.get("turnOrigin") == "human") and not l.get("isMeta") and not l.get("isCompactSummary"):
            pending = True
        if l.get("type") == "assistant" and l["message"].get("model") != "<synthetic>" and l["message"]["id"] not in seen:
            seen.add(l["message"]["id"])
            calls[l.get("requestId")] = ("user" if pending else "agent", toks(l["message"]["usage"]))
            pending = False
    for f in glob.glob(base + "/subagents/agent-*.jsonl"):
        for l in read_jsonl(f):
            if l.get("type") == "assistant" and l.get("requestId") not in calls:
                calls[l.get("requestId")] = ("subagent", toks(l["message"]["usage"]))
    for l in read_jsonl(base + "/subagents/model-calls/calls.jsonl.record"):
        a = l.get("attachment") or {}
        if a.get("type") == "model_call" and (a.get("came") or {}).get("usage"):
            calls[a["came"]["requestId"]] = ("compaction" if a.get("source") == "compact" else "agent", toks(a["came"]["usage"]))
    return calls


def cc_otel_calls(rx, sid):
    """Lo mismo desde OTel. initiator: la primera llamada principal de cada prompt.id es del turno de la persona."""
    calls, prompts = {}, set()
    for a in sorted((a for a in rx.named("api_request") if a.get("session.id") == sid), key=lambda a: int(a["event.sequence"])):
        src = a.get("query_source", "")
        if a.get("agent_id"):
            ini = "subagent"
        elif src == "compact":
            ini = "compaction"
        else:
            ini = "agent" if a.get("prompt.id") in prompts else "user"
            prompts.add(a.get("prompt.id"))
        calls[a["request_id"]] = (ini, [int(a[k]) for k in ("input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens")], src)
    return calls


def cc_compare(rx, sid, initiator):
    t, o = cc_transcript_calls(sid), cc_otel_calls(rx, sid)
    check("toda llamada del transcript llega por OTel con los mismos tokens", bool(t) and all(r in o and o[r][1] == t[r][1] for r in t),
          f"{sum(r in o and o[r][1] == t[r][1] for r in t)} de {len(t)}")
    print("   llamadas solo en OTel (query_source):", dict(Counter(o[r][2] for r in o if r not in t)))
    if initiator:
        check("initiator derivado de OTel igual al del recolector", all(o[r][0] == t[r][0] for r in t if r in o),
              f"OTel {[o[r][0] for r in t if r in o]} · transcript {[t[r][0] for r in t if r in o]}")
    return t, o


def claude_otel():
    """OTel frente a transcript en -p: herramienta, subagente, reanudar y compactar. Configuración por settings."""
    w, rx = workspace(), OtlpReceiver()
    hooks = os.path.join(w, "hooks.jsonl")
    st = cc_otel_settings(rx, hooks)
    sid = claude_run(w, st)
    base = ["claude", "--output-format", "json", *CHEAP["claude"], "--resume", sid, *st]
    sh([*base, "--allowedTools", "Agent,Task", "-p", SUBAGENT_PROMPT], w)
    sh([*base, "-p", "/compact"], w)
    time.sleep(1.5)
    t, o = cc_compare(rx, sid, initiator=False)
    check("OTel distingue subagente y compactación", {"subagent", "compaction"} <= {c[0] for c in o.values()}, str(dict(Counter(c[0] for c in o.values()))))
    hk = read_jsonl(hooks)
    check("el hook SessionStart da session_id y cwd, y casa con session.id de OTel",
          any(h.get("hook_event_name") == "SessionStart" and h.get("session_id") == sid and os.path.realpath(h.get("cwd", "")) == w for h in hk),
          str(dict(Counter(h.get("hook_event_name") for h in hk))))
    body = "".join(rx.raw)
    check("ningún evento lleva el texto del mensaje ni la carpeta", "responde solo" not in body.lower() and os.path.basename(w) not in body)
    a = (rx.named("api_request") or [{}])[0]
    print("   plan/proveedor/ventana:", {k: a.get(k) for k in ("anthropic.plan", "anthropic.provider", "context_window_size")},
          "· email en los eventos:", "user.email" in a)


def claude_otel_interactive():
    """OTel en una sesión interactiva real (pty): initiator frente a origin.kind y cambio de carpeta."""
    w, rx = workspace(), OtlpReceiver()
    os.makedirs(os.path.join(w, "sub"))
    hooks = os.path.join(w, "hooks.jsonl")
    cmd = ["claude", *CHEAP["claude"], *cc_otel_settings(rx, hooks), "--allowedTools", "Bash(ls*)", "Bash(cd*)"]
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(w)
        os.environ["TERM"] = "xterm-256color"
        os.execvp(cmd[0], cmd)
    screen = []

    def drain():
        try:
            while True:
                screen.append(os.read(fd, 65536))
        except OSError:
            pass

    threading.Thread(target=drain, daemon=True).start()
    count = lambda e: sum(h.get("hook_event_name") == e for h in read_jsonl(hooks))

    def wait(cond, secs):
        end = time.time() + secs
        while not cond() and time.time() < end:
            time.sleep(0.3)
        return cond()

    def say(text):
        n = count("UserPromptSubmit")
        time.sleep(2)
        os.write(fd, text.encode())
        for _ in range(3):  # Enter puede llegar antes de que la entrada esté lista
            time.sleep(1)
            os.write(fd, b"\r")
            if text.startswith("/") or wait(lambda: count("UserPromptSubmit") > n, 4):
                return

    if not wait(lambda: count("SessionStart"), 4):  # aviso de confianza de la carpeta
        os.write(fd, b"\x1b[B")
        time.sleep(0.5)
        os.write(fd, b"\r")
    ok = wait(lambda: count("SessionStart"), 12)
    check("la sesión interactiva arranca y lanza SessionStart", ok, "" if ok else repr(b"".join(screen)[-300:]))
    if ok:
        time.sleep(2)
        say(PROMPT)
        wait(lambda: count("Stop") >= 1, 40)
        say("Ejecuta con tu herramienta de shell exactamente: cd sub   Después, en otra llamada: ls   Responde solo: ok")
        wait(lambda: count("Stop") >= 2, 40)
        time.sleep(1.5)
    try:
        say("/exit")
        time.sleep(2)
        os.kill(pid, 15)
    except OSError:
        pass
    if not ok:
        return
    hk = read_jsonl(hooks)
    sid = next(h["session_id"] for h in hk if h.get("hook_event_name") == "SessionStart")
    cc_compare(rx, sid, initiator=True)
    ch = [h for h in hk if h.get("hook_event_name") == "CwdChanged"]
    check("CwdChanged avisa del cambio de carpeta con session_id", any(h.get("session_id") == sid and h.get("cwd", "").rstrip("/").endswith("/sub") or
          str(h.get("new_cwd", "")).endswith("/sub") for h in ch), f"{len(ch)} avisos")


def claude_otel_gap():
    """Qué llega si el receptor cae ~3 s en el turno 2 y ~15 s en el turno 4 de una misma
    sesión, con el intervalo de envío por defecto (5 s)."""
    w, rx = workspace(), OtlpReceiver()
    st = cc_otel_settings(rx, os.path.join(w, "hooks.jsonl"), fast=False)
    p = subprocess.Popen(["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", *CHEAP["claude"], *st],
                         cwd=w, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    sid = None

    def turn(n):
        nonlocal sid
        p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": f"Responde solo: {n}"}}) + "\n")
        p.stdin.flush()
        for l in p.stdout:
            d = json.loads(l)
            sid = d.get("session_id", sid)
            if d.get("type") == "result":
                return

    turn(1)
    time.sleep(6)
    for n, down in ((2, 3), (4, 15)):
        rx.stop()
        turn(n)
        time.sleep(down)
        rx.start()
        turn(n + 1)
        time.sleep(6)
    p.stdin.close()
    p.wait(timeout=20)
    time.sleep(1)
    t, o = cc_transcript_calls(sid), cc_otel_calls(rx, sid)
    got = [r in o for r in t]
    print("   turnos recibidos (caído ~3 s en el 2 y ~15 s en el 4):", got)
    check("una caída corta (~3 s) no pierde eventos", len(got) == 5 and got[1])
    check("una caída larga (~15 s) no pierde eventos", len(got) == 5 and got[3])
    seq = sorted({int(a["event.sequence"]) for _, _, a in rx.items if a.get("session.id") == sid and "event.sequence" in a})
    holes = [(a, b) for a, b in zip(seq, seq[1:]) if b != a + 1]
    check("event.sequence delata el hueco si se pierde algo", bool(holes) == (not all(got)), f"huecos {holes}")


def copilot_otel():
    """Exportador a fichero frente a la BD: herramienta, subagente, compactación y dos sesiones a la vez."""
    w = workspace()
    subprocess.run(["git", "remote", "add", "origin", "https://github.com/example-org/forge-probe.git"], cwd=w)
    f, hooks = os.path.join(w, "otel.jsonl"), os.path.join(w, "hooks.jsonl")
    home = os.path.realpath(tempfile.mkdtemp(prefix="forge-probe-cp-"))  # COPILOT_HOME propio, con la sesión real enlazada
    for n in ("config.json", "settings.json"):
        if os.path.exists(os.path.join(HOME, ".copilot", n)):
            os.symlink(os.path.join(HOME, ".copilot", n), os.path.join(home, n))
    os.makedirs(os.path.join(home, "hooks"))
    hook = [{"type": "command", "bash": f"cat >> '{hooks}'; echo >> '{hooks}'"}]
    json.dump({"version": 1, "hooks": {"sessionStart": hook, "preCompact": hook}}, open(os.path.join(home, "hooks/forge.json"), "w"))
    env, store = {"COPILOT_OTEL_FILE_EXPORTER_PATH": f, "COPILOT_HOME": home}, os.path.join(home, "session-store.db")
    run = lambda prompt, *x: sh(["copilot", "-p", prompt, *CHEAP["copilot"], "--allow-all-tools", *([] if x else ["--trust-folder"]), "-C", w, "-s", "--no-auto-update", *x], w, env)
    par = [threading.Thread(target=run, args=(q,)) for q in (PROMPT, SUBAGENT_PROMPT)]
    [x.start() for x in par]
    [x.join() for x in par]
    db = snapshot_db(store)
    sids = [r[0] for r in db.execute("select id from sessions where cwd = ?", (w,))]
    run("/compact", f"--resume={sids[0]}")
    time.sleep(1)
    lines = open(f).read().splitlines()
    spans, bad = [], 0
    for l in lines:
        try:
            d = json.loads(l)
        except ValueError:
            bad += 1
            continue
        if d.get("traceId") and d.get("name"):
            spans.append((d["name"], d.get("attributes") or {}))
    check("dos sesiones a la vez en el mismo fichero no rompen líneas", len(sids) == 2 and bad == 0, f"{len(lines)} líneas, {bad} rotas")
    chat = [a for n, a in spans if n.startswith("chat")]
    db = snapshot_db(store)
    rows = Counter(db.execute("select session_id, input_tokens, output_tokens, coalesce(cache_read_tokens,0), coalesce(cache_write_tokens,0), total_nano_aiu, initiator "
                              f"from assistant_usage_events where session_id in ({','.join('?' * len(sids))})", sids).fetchall())
    otel = Counter((a.get("gen_ai.conversation.id"), a.get("gen_ai.usage.input_tokens"), a.get("gen_ai.usage.output_tokens"), a.get("gen_ai.usage.cache_read.input_tokens", 0),
                    a.get("gen_ai.usage.cache_write.input_tokens", 0), int(a.get("github.copilot.nano_aiu") or 0), a.get("github.copilot.request.type") or a.get("github.copilot.initiator")) for a in chat)
    check("cada fila de la BD tiene su span chat (tokens, nano AIU e initiator)", bool(rows) and not rows - otel, f"{sum((rows & otel).values())} de {sum(rows.values())}")
    for name, diff in (("solo en la BD", rows - otel), ("solo en OTel", otel - rows)):
        if diff:
            print(f"   {name}:", [k[1:] for k in diff])
    print("   initiator en la BD:", dict(Counter(r[6] for r in rows.elements())))
    inv = [a for n, a in spans if n.startswith("invoke_agent")]
    print("   git en invoke_agent:", {k: v for a in inv for k, v in a.items() if ".git" in k})
    hk = read_jsonl(hooks)
    check("el hook sessionStart da sessionId y cwd de las dos sesiones", set(sids) <= {h.get("sessionId") for h in hk if os.path.realpath(h.get("cwd", "")) == w}, f"{len(hk)} avisos")
    check("el hook preCompact avisa de la compactación", any("trigger" in h for h in hk))
    text = open(f).read().lower()
    check("el fichero no lleva el texto del mensaje", "responde solo" not in text)


OC_PLUGIN = """
import { appendFileSync } from "node:fs";
const pick = (o, ks) => Object.fromEntries(ks.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
export default { id: "forge-probe", async setup(ctx) { (async () => {
  for await (const e of ctx.event.subscribe()) {
    if (!["session.step.ended", "session.step.failed", "session.compaction.ended", "session.created"].includes(e.type)) continue;
    const d = e.data ?? e.properties ?? {};
    appendFileSync(FILE, JSON.stringify({ type: e.type, envelope: Object.keys(e), keys: Object.keys(d), location: e.location,
      ...pick(d, ["sessionID", "assistantMessageID", "messageID", "tokens", "cost", "reason", "model"]) }) + "\\n");
  }
})(); } };
"""


def oc_isolated(rx, plugin_log=None, start=True):
    """Servicio en segundo plano propio, con la configuración real enlazada (no copiada) y la BD real.
    Con plugin_log, instala un plugin de servidor que anota ahí los eventos de uso (solo metadatos)."""
    root = os.path.realpath(tempfile.mkdtemp(prefix="forge-probe-oc-"))
    env = {"XDG_CONFIG_HOME": os.path.join(root, "config"), "XDG_STATE_HOME": os.path.join(root, "state")}
    cfg = os.path.join(env["XDG_CONFIG_HOME"], "opencode")
    os.makedirs(cfg)
    real = os.path.join(HOME, ".config/opencode")
    for n in os.listdir(real):
        if n not in ("service.json", "plugins"):
            os.symlink(os.path.join(real, n), os.path.join(cfg, n))
    if plugin_log:
        plug = os.path.join(cfg, "plugins", "forge")
        os.makedirs(plug)
        open(os.path.join(plug, "server.js"), "w").write(OC_PLUGIN.replace("FILE", json.dumps(plugin_log)))
    if not start:
        return env
    sh(["opencode", "service", "set", "env", "OTEL_EXPORTER_OTLP_ENDPOINT", rx.url], root, env)
    sh(["opencode", "service", "start"], root, env)  # sin servicio, opencode run usa uno propio con el entorno del shell
    return env


def oc_rows(sids):
    db = snapshot_db(OPENCODE_DB)
    return Counter(db.execute(
        "select session_id, json_extract(data,'$.tokens.input'), json_extract(data,'$.tokens.output') + json_extract(data,'$.tokens.reasoning'), "
        f"round(json_extract(data,'$.cost'), 8) from session_message where session_id in ({','.join('?' * len(sids))}) "
        "and type in ('assistant','compaction') and json_extract(data,'$.tokens.output') is not null", sids).fetchall())


def oc_spans(rx, sids):
    # En OTel la entrada incluye la caché; en la BD, no.
    fresh = lambda a: int(a["gen_ai.usage.input_tokens"]) - sum(int(a.get(f"gen_ai.usage.{k}.input_tokens") or 0) for k in ("cache_read", "cache_creation"))
    return Counter((a.get("session.id"), fresh(a), int(a["gen_ai.usage.output_tokens"]), round(float(a.get("opencode.usage.cost_usd") or 0), 8))
                   for _, _, a in rx.items if "gen_ai.usage.output_tokens" in a and a.get("session.id") in sids)


def opencode_otel():
    """OTel nativo del servicio en segundo plano frente a la BD: herramienta, subagente y compactación."""
    w, rx = workspace(), OtlpReceiver()
    log = os.path.join(w, "plugin.jsonl")
    env, title = oc_isolated(rx, log), f"forge-probe-{int(time.time())}-{os.getpid()}"
    try:
        sh(["opencode", "run", *CHEAP["opencode"], "--auto", "--title", title, SUBAGENT_PROMPT], w, env)
        db = snapshot_db(OPENCODE_DB)
        sid = db.execute("select id from session_v2 where title = ?", (title,)).fetchone()[0]
        sh(["opencode", "api", "session.compact", "--param", f"sessionID={sid}", "-d", "{}"], w, env)
        sh(["opencode", "api", "POST", f"/api/experimental/session/{sid}/wait"], w, env)
        info = sh(["opencode", "api", "session.get", "--param", f"sessionID={sid}"], w, env)
        time.sleep(6)
    finally:
        sh(["opencode", "service", "stop"], w, env)
    db = snapshot_db(OPENCODE_DB)
    kids = [r[0] for r in db.execute("select id from session_v2 where parent_id = ?", (sid,))]
    rows, spans = oc_rows([sid, *kids]), oc_spans(rx, [sid, *kids])
    check("la sonda lanzó un subagente", bool(kids), f"{len(kids)}")
    check("cada llamada de la BD tiene su span (sesión, tokens y coste)", bool(rows) and not rows - spans, f"{sum((rows & spans).values())} de {sum(rows.values())}")
    for name, diff in (("solo en la BD", rows - spans), ("solo en OTel", spans - rows)):
        if diff:
            print(f"   {name}:", [("raíz" if k[0] == sid else "hija", *k[1:]) for k in diff])
    ev = [e for e in read_jsonl(log) if e.get("sessionID") in (sid, *kids) and e.get("tokens")]
    plug = Counter((e["sessionID"], e["tokens"]["input"], e["tokens"]["output"] + e["tokens"]["reasoning"], round(e["cost"], 8)) for e in ev)
    check("cada llamada de la BD llega al plugin de servidor (sesión, tokens y coste)", bool(rows) and not rows - plug, f"{sum((rows & plug).values())} de {sum(rows.values())}")
    ids = {r[0] for r in db.execute(f"select id from session_message where session_id in ({','.join('?' * (1 + len(kids)))}) and type in ('assistant','compaction')", (sid, *kids))}
    check("el evento trae el id del mensaje (mismo eventId que hoy)", bool(ev) and all(e.get("assistantMessageID") in ids for e in ev if e["type"] == "session.step.ended"))
    print("   eventos del plugin:", dict(Counter(e["type"] for e in ev)), "· sobre:", sorted({k for e in ev for k in e["envelope"]}))
    check("el evento trae la carpeta (location)", bool(ev) and all(w in json.dumps(e.get("location") or {}) for e in ev))
    print("   filas compaction en la BD:", db.execute("select count(*) from session_message where session_id = ? and type = 'compaction'", (sid,)).fetchone()[0])
    print("   spans con uso:", dict(Counter(n for _, n, a in rx.items if "gen_ai.usage.output_tokens" in a)))
    check("la API oficial (session.get) da la carpeta de la sesión", w in info)
    keys = {k for _, _, a in rx.items for k, v in a.items() if w in str(v) and a.get("session.id") == sid}
    print("   atributos con la carpeta en spans de la sesión:", sorted(keys))
    check("ningún span lleva el texto del mensaje", "encargo" not in "".join(rx.raw).lower())


def opencode_otel_gap():
    """Qué llega si el receptor cae ~3 s: turno 1 arriba, 2 caído, 3 al volver y 4 pasados 65 s."""
    w, rx = workspace(), OtlpReceiver()
    env, title = oc_isolated(rx), f"forge-probe-gap-{int(time.time())}-{os.getpid()}"
    run = lambda *x: sh(["opencode", "run", *CHEAP["opencode"], *x, "Responde solo: ok"], w, env)
    try:
        run("--title", title)
        sid = snapshot_db(OPENCODE_DB).execute("select id from session_v2 where title = ?", (title,)).fetchone()[0]
        time.sleep(6)
        rx.stop()
        run("-s", sid)
        time.sleep(3)
        rx.start()
        run("-s", sid)
        time.sleep(62)
        run("-s", sid)
        time.sleep(6)
    finally:
        sh(["opencode", "service", "stop"], w, env)
    db = snapshot_db(OPENCODE_DB)
    order = db.execute("select json_extract(data,'$.tokens.input'), round(json_extract(data,'$.cost'), 8) from session_message "
                       "where session_id = ? and type = 'assistant' order by seq", (sid,)).fetchall()
    got = {(k[1], k[3]) for k in oc_spans(rx, [sid])}
    seen = [i in got for i in order]
    print("   turnos recibidos:", seen)
    check("una caída corta (~3 s) no pierde uso", len(seen) == 4 and all(seen))


# ---------------------------------------------------------------- Desventajas de OTel, a refutar
class CcTurns:
    """Sesión de Claude Code con varios turnos en un mismo proceso (stream-json)."""

    def __init__(self, w, st):
        self.sid = None
        self.p = subprocess.Popen(["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", *CHEAP["claude"], *st],
                                  cwd=w, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)

    def turn(self, n):
        self.p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": f"Responde solo: {n}"}}) + "\n")
        self.p.stdin.flush()
        for l in self.p.stdout:
            d = json.loads(l)
            self.sid = d.get("session_id", self.sid)
            if d.get("type") == "result":
                return

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=30)
        time.sleep(1)


def cc_settings(url, env=None, hooks=None):
    return ["--settings", json.dumps({"env": {
        "CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_METRICS_EXPORTER": "none", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
        "OTEL_EXPORTER_OTLP_ENDPOINT": url, "OTEL_METRICS_INCLUDE_REPOSITORY": "true", **(env or {})}, **({"hooks": hooks} if hooks else {})})]


def claude_otel_outage():
    """¿Se puede alargar el reintento? Caídas de 15, 30 y 45 s con distintos OTEL_EXPORTER_OTLP_TIMEOUT."""
    res = {}

    def one(name, down, env):
        w, rx = workspace(), OtlpReceiver()
        c = CcTurns(w, cc_settings(rx.url, env))
        c.turn(1)
        time.sleep(6)
        rx.stop()
        c.turn(2)
        time.sleep(down)
        rx.start()
        time.sleep(7)
        c.turn(3)
        c.close()
        o = cc_otel_calls(rx, c.sid)
        res[name] = [r in o for r in cc_transcript_calls(c.sid)]

    cases = [("15 s, por defecto", 15, {}), ("15 s, timeout 60 s", 15, {"OTEL_EXPORTER_OTLP_TIMEOUT": "60000"}), ("30 s, timeout 60 s", 30, {"OTEL_EXPORTER_OTLP_TIMEOUT": "60000"}),
             ("45 s, timeout 120 s", 45, {"OTEL_EXPORTER_OTLP_TIMEOUT": "120000"})]
    ts = [threading.Thread(target=one, args=c) for c in cases]
    [t.start() for t in ts]
    [t.join() for t in ts]
    for name, *_ in cases:
        got = res.get(name, [])
        check(f"caída de {name}: no se pierde el turno", len(got) == 3 and all(got), str(got))


def claude_otel_context():
    """Repo por OTel y carpeta por hooks HTTP al mismo receptor (sin ejecutar ningún comando)."""
    w, rx = workspace(), OtlpReceiver()
    subprocess.run(["git", "remote", "add", "origin", "https://github.com/example-org/forge-probe.git"], cwd=w)
    hook = [{"hooks": [{"type": "http", "url": rx.url + "/hook"}]}]
    c = CcTurns(w, cc_settings(rx.url, hooks={e: hook for e in ("SessionStart", "UserPromptSubmit", "CwdChanged")}))
    c.turn(1)
    c.close()
    a = (rx.named("api_request") or [{}])[0]
    check("api_request trae el repositorio", a.get("vcs.repository.url.full") == "https://github.com/example-org/forge-probe", str({k: v for k, v in a.items() if k.startswith("vcs.")}))
    print("   hooks HTTP recibidos:", dict(Counter(h.get("hook_event_name") for h in rx.hooks)))
    check("un hook HTTP da session_id y cwd antes de la primera llamada", any(h.get("session_id") == c.sid and os.path.realpath(h.get("cwd", "")) == w for h in rx.hooks))


LAUNCHD_RX = """
import ctypes, http.server, json, os, socket, sys
out = sys.argv[1]
fds, n = ctypes.POINTER(ctypes.c_int)(), ctypes.c_size_t()
rc = ctypes.CDLL(None).launch_activate_socket(b"Listeners", ctypes.byref(fds), ctypes.byref(n))
assert rc == 0 and n.value, rc
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        with open(out, "ab") as f:
            f.write(json.dumps({"pid": os.getpid(), "body": json.loads(body)}).encode() + b"\\n"); f.flush(); os.fsync(f.fileno())
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(b"{}")
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H, bind_and_activate=False)
srv.socket = socket.socket(fileno=fds[0]); srv.server_address = srv.socket.getsockname()
open(out + ".pid", "w").write(str(os.getpid()))
srv.serve_forever()
"""


class LaunchdReceiver(OtlpReceiver):
    """Receptor activado por socket: el puerto lo tiene launchd, que arranca el proceso con la primera conexión."""

    def __init__(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        self.port = s.getsockname()[1]
        s.close()
        self.items, self.raw, self.hooks, self.pids = [], [], [], set()
        self.dir = os.path.realpath(tempfile.mkdtemp(prefix="forge-probe-rx-"))
        self.out, self.label = os.path.join(self.dir, "rx.jsonl"), f"com.forge.probe.{os.getpid()}.{self.port}"
        script, plist = os.path.join(self.dir, "rx.py"), os.path.join(self.dir, "rx.plist")
        open(script, "w").write(LAUNCHD_RX)
        plistlib.dump({"Label": self.label, "ProgramArguments": ["/usr/bin/python3", "-I", script, self.out], "ThrottleInterval": 1,
                       "StandardErrorPath": os.path.join(self.dir, "err.txt"),
                       "Sockets": {"Listeners": {"SockNodeName": "127.0.0.1", "SockServiceName": str(self.port), "SockFamily": "IPv4"}}}, open(plist, "wb"))
        subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", plist], check=True)

    def kill(self):
        """Mata el receptor (kill -9). Devuelve si estaba vivo."""
        try:
            os.kill(int(open(self.out + ".pid").read()), 9)
            os.remove(self.out + ".pid")
            return True
        except (OSError, ValueError):
            return False

    def close(self):
        subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}/{self.label}"])
        for d in read_jsonl(self.out):
            self.pids.add(d["pid"])
            self.raw.append(json.dumps(d["body"]))
            self._add(d["body"])


def claude_otel_socket():
    """El daemon muere (kill -9) antes de cada turno, con el puerto en manos de launchd."""
    w, rx = workspace(), LaunchdReceiver()
    try:
        c, killed = CcTurns(w, cc_settings(rx.url)), []
        for n in range(1, 5):
            killed.append(rx.kill())
            c.turn(n)
            time.sleep(7)
        killed.append(rx.kill())
        c.turn(5)
        c.close()  # la sesión termina con el receptor muerto
        time.sleep(3)
    finally:
        rx.close()
    o = cc_otel_calls(rx, c.sid)
    got = [r in o for r in cc_transcript_calls(c.sid)]
    print("   muertes provocadas:", killed, "· procesos que atendieron:", len(rx.pids))
    check("no se pierde ningún turno aunque el receptor muera", len(got) == 5 and all(got) and sum(killed) >= 3, str(got))


def cp_home(settings=None):
    home = os.path.realpath(tempfile.mkdtemp(prefix="forge-probe-cp-"))
    os.symlink(os.path.join(HOME, ".copilot/config.json"), os.path.join(home, "config.json"))
    json.dump(settings or {}, open(os.path.join(home, "settings.json"), "w"))
    return home


def copilot_otel_http():
    """OTLP por http:// al mismo receptor que los demás, marca de compactación y activación sin variables."""
    w, rx, rx2 = workspace(), LaunchdReceiver(), OtlpReceiver()
    subprocess.run(["git", "remote", "add", "origin", "https://github.com/example-org/forge-probe.git"], cwd=w)
    run = lambda env, prompt, *x: sh(["copilot", "-p", prompt, *CHEAP["copilot"], "--allow-all-tools", *([] if x else ["--trust-folder"]), "-C", w, "-s", "--no-auto-update", *x], w, env)
    home, home2 = cp_home(), cp_home({"telemetry": {"enabled": True, "endpoint": rx2.url, "protocol": "http/json"}})
    env = {"COPILOT_HOME": home, "OTEL_EXPORTER_OTLP_ENDPOINT": rx.url}
    store = os.path.join(home, "session-store.db")
    other = threading.Thread(target=run, args=({"COPILOT_HOME": home2}, "Responde solo: ok"))
    other.start()
    try:
        run(env, PROMPT)
        sid = snapshot_db(store).execute("select id from sessions where cwd = ?", (w,)).fetchone()[0]
        run(env, "/compact", f"--resume={sid}")
        killed = rx.kill()
        run(env, "Responde solo: ok", f"--resume={sid}")
        time.sleep(3)
    finally:
        rx.close()
    other.join()
    q = "select input_tokens, output_tokens, total_nano_aiu, initiator from assistant_usage_events where session_id = ? order by rowid"
    rows = snapshot_db(store).execute(q, (sid,)).fetchall()
    kind = lambda a: "compaction" if a.get("github.copilot.request.type") == "compaction" else a.get("github.copilot.initiator")
    num = lambda v: int(float(v or 0))
    otel = Counter((num(a.get("gen_ai.usage.input_tokens")), num(a.get("gen_ai.usage.output_tokens")), num(a.get("github.copilot.nano_aiu")), kind(a))
                   for k, n, a in rx.items if k == "span" and n.startswith("chat"))
    up, down = Counter(rows[:-1]), rows[-1]
    check("por http:// llega cada llamada con tokens, nano AIU e initiator, compactación incluida", len(rows) > 2 and not up - otel, f"{sum((up & otel).values())} de {sum(up.values())}")
    print("   BD:", rows, "\n   OTel:", list(otel))
    print("   github.copilot.request.type:", dict(Counter(a.get("github.copilot.request.type") for k, n, a in rx.items if n.startswith("chat"))))
    check("receptor muerto antes de un `copilot -p`, con el puerto en manos de launchd: llega igual", killed and down in otel)
    check("se activa desde settings.json de usuario (`telemetry.endpoint`), sin variables", bool(rx2.items), f"{len(rx2.items)} señales")
    body = "".join(rx.raw).lower()
    check("no viaja el texto del mensaje", "responde solo" not in body)


OC_OTLP_PLUGIN = """
import { readFileSync, writeFileSync } from "node:fs";
// Traduce los eventos de uso de opencode a logs OTLP. La cola vive en disco hasta que el receptor confirma.
const attr = (k, v) => ({ key: k, value: typeof v === "string" ? { stringValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } });
let queue = []; try { queue = JSON.parse(readFileSync(SPOOL, "utf8")); } catch {}
const save = () => writeFileSync(SPOOL, JSON.stringify(queue));
let busy = false;
async function flush() {
  if (busy || !queue.length) return; busy = true;
  try {
    const n = queue.length;
    const r = await fetch(URL_ + "/v1/logs", { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ resourceLogs: [{ resource: { attributes: [attr("service.name", "opencode")] }, scopeLogs: [{ scope: { name: "forge" }, logRecords: queue.slice(0, n) }] }] }) });
    if (r.ok) { queue = queue.slice(n); save(); }
  } catch {} finally { busy = false; }
}
export default { id: "forge-otlp", async setup(ctx) { setInterval(flush, 1000); (async () => {
  for await (const e of ctx.event.subscribe()) {
    if (!["session.step.ended", "session.compaction.ended"].includes(e.type)) continue;
    const d = e.data, t = d.tokens; if (!t) continue; // compaction.ended lleva además `text`: no se toca
    queue.push({ timeUnixNano: String(Date.now() * 1e6), attributes: [attr("event.name", "opencode.usage"), attr("event.id", e.id), attr("session.id", d.sessionID),
      attr("source", e.type.split(".")[1]), attr("message.id", d.assistantMessageID ?? ""), attr("directory", e.location?.directory ?? ""), attr("cost_usd", d.cost ?? 0),
      attr("input_tokens", t.input), attr("output_tokens", t.output), attr("reasoning_tokens", t.reasoning), attr("cache_read_tokens", t.cache?.read ?? 0), attr("cache_write_tokens", t.cache?.write ?? 0)] });
    save(); flush();
  }
})(); } };
"""


def opencode_otel_plugin():
    """Plugin que emite OTLP: compactación, caída de 15 s y servicio reiniciado con el receptor caído."""
    w, rx = workspace(), OtlpReceiver()
    env, title = oc_isolated(rx, start=False), f"forge-probe-otlp-{int(time.time())}-{os.getpid()}"
    plug = os.path.join(env["XDG_CONFIG_HOME"], "opencode/plugins/forge")
    os.makedirs(plug)
    open(os.path.join(plug, "server.js"), "w").write(OC_OTLP_PLUGIN.replace("SPOOL", json.dumps(os.path.join(w, "spool.json"))).replace("URL_", json.dumps(rx.url)))
    svc = lambda x: sh(["opencode", "service", x], w, env)
    run = lambda *x: sh(["opencode", "run", *CHEAP["opencode"], *x], w, env)
    svc("start")
    try:
        run("--auto", "--title", title, SUBAGENT_PROMPT)
        sid = snapshot_db(OPENCODE_DB).execute("select id from session_v2 where title = ?", (title,)).fetchone()[0]
        sh(["opencode", "api", "session.compact", "--param", f"sessionID={sid}", "-d", "{}"], w, env)
        sh(["opencode", "api", "POST", f"/api/experimental/session/{sid}/wait"], w, env)
        rx.stop()
        run("-s", sid, "Responde solo: dos")
        time.sleep(15)
        rx.start()
        time.sleep(3)
        rx.stop()
        run("-s", sid, "Responde solo: tres")
        svc("stop")
        rx.start()
        svc("start")
        run("-s", sid, "Responde solo: cuatro")
        time.sleep(3)
    finally:
        svc("stop")
    db = snapshot_db(OPENCODE_DB)
    kids = [r[0] for r in db.execute("select id from session_v2 where parent_id = ?", (sid,))]
    rows, ev = oc_rows([sid, *kids]), [a for a in rx.named("opencode.usage") if a["session.id"] in (sid, *kids)]
    num = lambda a, k: int(a[k])
    got = Counter((a["session.id"], num(a, "input_tokens"), num(a, "output_tokens") + num(a, "reasoning_tokens"), round(float(a["cost_usd"]), 8)) for a in ev)
    check("cada llamada de la BD llega por OTLP, con compactación y caídas", len(rows) >= 6 and not rows - got, f"{sum((rows & got).values())} de {sum(rows.values())}")
    for name, diff in (("solo en la BD", rows - got), ("solo en OTLP", got - rows)):
        if diff:
            print(f"   {name}:", [k[1:] for k in diff])
    print("   origen de los eventos:", dict(Counter(a["source"] for a in ev)), "· repetidos:", len(ev) - len({a["event.id"] for a in ev}))
    check("cada evento trae la carpeta", bool(ev) and all(os.path.realpath(a["directory"] or "/") == w for a in ev))
    check("no viaja el texto del mensaje", "responde solo" not in "".join(rx.raw).lower())


def opencode_otel_total():
    """Sin plugin: OTel nativo para cada llamada y, para la compactación, el total de session.get menos lo recibido.
    El receptor muere antes de cada turno (puerto en manos de launchd) y el total se pide también con el servicio parado."""
    w, rx = workspace(), LaunchdReceiver()
    env, title = oc_isolated(rx), f"forge-probe-total-{int(time.time())}-{os.getpid()}"
    run = lambda *x: sh(["opencode", "run", *CHEAP["opencode"], *x], w, env)
    get = lambda i, *x: (lambda d: d.get("data") or d)(json.loads(sh(["opencode", "api", *x, "session.get", "--param", f"sessionID={i}"], w, env)))
    killed = []
    try:
        run("--auto", "--title", title, SUBAGENT_PROMPT)
        db = snapshot_db(OPENCODE_DB)
        sid = db.execute("select id from session_v2 where title = ?", (title,)).fetchone()[0]
        sids = [sid, *(r[0] for r in db.execute("select id from session_v2 where parent_id = ?", (sid,)))]
        time.sleep(6)
        killed.append(rx.kill())
        sh(["opencode", "api", "session.compact", "--param", f"sessionID={sid}", "-d", "{}"], w, env)
        sh(["opencode", "api", "POST", f"/api/experimental/session/{sid}/wait"], w, env)
        for n in ("dos", "tres"):
            time.sleep(6)
            killed.append(rx.kill())
            run("-s", sid, f"Responde solo: {n}")
        live = {i: get(i) for i in sids}
        killed.append(rx.kill())
    finally:
        sh(["opencode", "service", "stop"], w, env)
        time.sleep(2)
        rx.close()
    db = snapshot_db(OPENCODE_DB)
    steps = Counter({k: n for k, n in oc_rows(sids).items()})
    comp = db.execute("select json_extract(data,'$.tokens.input'), json_extract(data,'$.tokens.output') + json_extract(data,'$.tokens.reasoning'), round(json_extract(data,'$.cost'), 8) "
                      "from session_message where session_id = ? and type = 'compaction'", (sid,)).fetchall()
    steps -= Counter((sid, *c) for c in comp)
    spans = oc_spans(rx, sids)
    print("   muertes provocadas:", killed)
    check("OTel nativo: llega cada llamada aunque el receptor muera", len(steps) >= 5 and not steps - spans, f"{sum((steps & spans).values())} de {sum(steps.values())}")

    def rest(infos):
        out = {}
        for i, d in infos.items():
            mine, t = [k for k in spans.elements() if k[0] == i], d["tokens"]
            out[i] = (t["input"] - sum(k[1] for k in mine), t["output"] + t["reasoning"] - sum(k[2] for k in mine), round(d["cost"] - sum(k[3] for k in mine), 8))
        return out

    r = rest(live)
    print("   compactación en la BD:", comp, "· total menos OTel:", list(r.values()))
    check("total de session.get − OTel = compactación (tokens y coste); cero en el subagente", len(comp) == 1 and r[sid] == comp[0] and all(v == (0, 0, 0) for i, v in r.items() if i != sid))
    check("el total se puede pedir con el servicio parado (`opencode api --standalone`)", rest({i: get(i, "--standalone") for i in sids}) == r)
    check("un span marca cuándo compactó", any(n == "SessionCompaction.compact" for _, n, _ in rx.items))
    check("session.get trae la carpeta", w in json.dumps(live[sid].get("location")))


def service_version(rx):
    """`service.version` del recurso OTel: con qué versión del harness se generó cada señal."""
    out = set()
    for d in map(json.loads, rx.raw):
        for r in d.get("resourceLogs", []) + d.get("resourceSpans", []):
            out |= {a["value"].get("stringValue") for a in r["resource"].get("attributes", []) if a["key"] == "service.version"}
    return sorted(out - {None})


def claude_otel_fields():
    """Campos del contrato que usa la SPA, y carpeta de un subagente que trabaja en su propio worktree."""
    w, rx = workspace(), OtlpReceiver()
    subprocess.run("git add -A && git -c user.name=probe -c user.email=probe@example.com commit -qm init", shell=True, cwd=w)
    log = os.path.join(w, "hooks.jsonl")
    hook = os.path.join(w, "hook.py")  # de la entrada del hook, solo ids y carpeta
    open(hook, "w").write("import sys, json\nd = json.load(sys.stdin)\n"
                          f"open({log!r}, 'a').write(json.dumps({{k: d.get(k) for k in ('hook_event_name', 'agent_id', 'cwd')}}) + chr(10))\n")
    entry = [{"hooks": [{"type": "command", "command": f"python3 {hook}"}]}]
    agents = {"wt": {"description": "worker", "prompt": "Ejecuta lo que te pidan con Bash.", "model": "haiku", "isolation": "worktree"}}
    settings = {"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
                        "OTEL_EXPORTER_OTLP_ENDPOINT": rx.url, "OTEL_LOGS_EXPORT_INTERVAL": "500"},
                "hooks": {"UserPromptSubmit": entry, "SubagentStart": entry}}
    sh(["claude", "-p", "No uses Bash tú. Llama a la herramienta Agent con subagent_type=wt, en primer plano, para que ejecute `pwd`. Después responde solo: ok",
        "--model", "sonnet", "--effort", "high", "--agents", json.dumps(agents), "--settings", json.dumps(settings), "--dangerously-skip-permissions"], w)
    time.sleep(1)
    calls = rx.named("api_request")
    need = ("effort", "speed", "duration_ms", "context_window_size", "cache_creation_5m_tokens", "cache_creation_1h_tokens", "request_id")
    main = [a for a in calls if not a.get("agent_id")]
    check("cada llamada principal trae " + ", ".join(need), main and all(a.get(k) is not None for a in main for k in need),
          str({k: sum(a.get(k) is not None for a in main) for k in need}) + f" de {len(main)}")
    check("no trae message.id ni desglose de razonamiento", not any("message" in k or "thinking" in k or "reasoning" in k for a in calls for k in a))
    subs = {a["agent_id"] for a in calls if a.get("agent_id")}
    dirs = {h["agent_id"]: h["cwd"] for h in read_jsonl(log) if h["hook_event_name"] == "SubagentStart"}
    check("la carpeta del worktree del subagente sale uniendo `agent_id` con el hook SubagentStart",
          bool(subs) and all("/worktrees/" in dirs.get(i, "") for i in subs), f"{len(subs)} subagente")
    check("service.version", bool(service_version(rx)), str(service_version(rx)))


def copilot_otel_fields():
    w, rx, home = workspace(), OtlpReceiver(), cp_home()
    sh(["copilot", "-p", PROMPT, "--model", "gpt-5.6-luna", "--effort", "high", "--allow-all-tools", "--trust-folder", "-C", w, "-s", "--no-auto-update"],
       w, {"COPILOT_HOME": home, "OTEL_EXPORTER_OTLP_ENDPOINT": rx.url})
    time.sleep(2)
    rows = snapshot_db(os.path.join(home, "session-store.db")).execute(
        "select initiator, reasoning_effort, reasoning_tokens, event_id from assistant_usage_events order by rowid").fetchall()
    chats = [a for k, n, a in rx.items if k == "span" and n.startswith("chat")]
    otel = Counter((a.get("github.copilot.initiator"), a.get("gen_ai.request.reasoning.level"), int(a.get("gen_ai.usage.reasoning.output_tokens") or 0)) for a in chats)
    check("initiator, esfuerzo y razonamiento iguales a la BD", rows and otel == Counter((i, e, r or 0) for i, e, r, _ in rows), str(dict(otel)))
    ids = {r[3] for r in rows} - {None}
    body = "".join(rx.raw)
    check("el `event_id` de la BD viene en OTel (sirve para no duplicar el histórico)", bool(ids) and all(i in body for i in ids), f"{sum(i in body for i in ids)} de {len(ids)}")
    limits = sorted({k for _, _, a in rx.items for k in a if "limit" in k or "max_prompt" in k or "context_window" in k})
    check("trae el límite de contexto", bool(limits), str(limits))
    check("service.version", bool(service_version(rx)), str(service_version(rx)))


def opencode_otel_fields():
    """Turnos de la persona y esfuerzo, que las lecturas de la SPA necesitan."""
    w, rx = workspace(), OtlpReceiver()
    env = oc_isolated(rx)
    title = f"forge-probe-{os.getpid()}"
    model = ["-m", CHEAP["opencode"][1] + "#high"]
    try:
        sh(["opencode", "run", *model, "--auto", "--title", title, SUBAGENT_PROMPT], w, env)
        sid = snapshot_db(OPENCODE_DB).execute("select id from session_v2 where title = ?", (title,)).fetchone()[0]
        sh(["opencode", "run", *model, "--auto", "-s", sid, PROMPT], w, env)
        time.sleep(6)
        session = json.loads(sh(["opencode", "api", "--standalone", "session.get", "--param", f"sessionID={sid}"], w, env))
    finally:
        sh(["opencode", "service", "stop"], w, env)
    # La primera llamada de una traza no sirve para contar turnos: el aviso de fin de un subagente a veces abre otra.
    prompts = [a.get("session.id") for a in rx.named("Session.prompt")]  # los dos de la persona y el que recibe el subagente
    check("los mensajes de la persona (`Session.prompt`) dicen de qué sesión son", len(prompts) == 3 and all(prompts), f"{sum(map(bool, prompts))} de {len(prompts)}")
    check("el esfuerzo (variant) viene en OTel", any("variant" in k or "effort" in k for _, _, a in rx.items for k in a))
    check("el esfuerzo de la sesión sale de session.get", (session.get("data") or session)["model"].get("variant") == "high")
    check("service.version", bool(service_version(rx)), str(service_version(rx)))


SCENARIOS = {
    ("claude", "turns"): claude_turns,
    ("claude", "compaction"): claude_compaction,
    ("claude", "statusline"): claude_statusline,
    ("claude", "otel"): claude_otel,
    ("claude", "otel-interactive"): claude_otel_interactive,
    ("claude", "otel-gap"): claude_otel_gap,
    ("claude", "otel-outage"): claude_otel_outage,
    ("claude", "otel-context"): claude_otel_context,
    ("claude", "otel-socket"): claude_otel_socket,
    ("claude", "otel-fields"): claude_otel_fields,
    ("copilot", "turns"): copilot_turns,
    ("copilot", "otel"): copilot_otel,
    ("copilot", "otel-http"): copilot_otel_http,
    ("copilot", "otel-fields"): copilot_otel_fields,
    ("opencode", "turns"): opencode_turns,
    ("opencode", "compaction"): opencode_compaction,
    ("opencode", "plugin"): opencode_plugin,
    ("opencode", "otel"): opencode_otel,
    ("opencode", "otel-gap"): opencode_otel_gap,
    ("opencode", "otel-plugin"): opencode_otel_plugin,
    ("opencode", "otel-total"): opencode_otel_total,
    ("opencode", "otel-fields"): opencode_otel_fields,
}
VERSIONS = {"claude": ["claude", "--version"], "copilot": ["copilot", "--version"], "opencode": ["opencode", "--version"]}


def main(argv):
    if "--list" in argv:
        for h, s in SCENARIOS:
            print(h, s)
        return
    sel = [k for k in SCENARIOS if not argv or argv[0] == "all" or (k[0] == argv[0] and (len(argv) < 2 or k[1] == argv[1]))]
    for h, s in sel:
        print(f"\n## {h} · {s} · {version(VERSIONS[h])}")
        try:
            SCENARIOS[(h, s)]()
        except Exception as e:  # una sonda rota no debe parar las demás
            check("escenario ejecutado", False, repr(e))


if __name__ == "__main__":
    main(sys.argv[1:])
