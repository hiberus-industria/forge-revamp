#!/usr/bin/env python3
"""Sondas de comportamiento de los harnesses (Claude Code, Copilot CLI, opencode, Codex).

Lanza escenarios fijos con el modelo más barato y esfuerzo bajo en un directorio
temporal y lee SOLO metadatos de lo que el harness guarda en local (tipos, claves,
contadores de tokens, ids). Nunca imprime texto de prompts, respuestas ni código.

Uso:
  python3 tools/harness-probe/probe.py all            # todos los escenarios
  python3 tools/harness-probe/probe.py copilot turns  # uno concreto
  python3 tools/harness-probe/probe.py copilot latest  # última llamada local, sin peticiones
  python3 tools/harness-probe/probe.py opencode openai  # consumos v2 existentes, sin peticiones
  python3 tools/harness-probe/probe.py codex local    # solo metadatos, sin peticiones
  python3 tools/harness-probe/probe.py codex semantics  # contadores, compactación, hijos
  python3 tools/harness-probe/probe.py codex lifecycle  # movimientos y bifurcaciones
  python3 tools/harness-probe/probe.py codex vscode  # chat nativo y posibles coincidencias con Copilot
  python3 tools/harness-probe/probe.py codex copilot  # una petición manual en un hilo nuevo
  python3 tools/harness-probe/probe.py --list

Cada escenario imprime las comprobaciones con ✅/❌ y la versión del harness. El
resultado se copia a docs/research/harness-probes.md (tabla de comprobaciones).
Una duda sobre cómo se comporta un harness se resuelve añadiendo aquí un escenario.
"""
import glob
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

import codex_probe
import copilot_probe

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


def opencode_openai():
    """Solo agregados de la BD v2. La suscripción se conoce al realizar la prueba."""
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") / "opencode"
    path = data / (os.environ.get("OPENCODE_DB") or "opencode.db")
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    try:
        rows = db.execute("""
            WITH calls AS (
                SELECT s.version, m.type, s.parent_id, p.id AS parent,
                       json_extract(m.data, '$.model.id') AS model,
                       json_extract(m.data, '$.tokens.input') AS input,
                       json_extract(m.data, '$.tokens.output') AS output,
                       json_extract(m.data, '$.tokens.cache.read') AS cache,
                       json_extract(m.data, '$.tokens.reasoning') AS reasoning,
                       json_extract(m.data, '$.cost') AS cost
                FROM session_message m JOIN session_v2 s ON s.id = m.session_id
                LEFT JOIN session_v2 p ON p.id = s.parent_id
                WHERE m.type IN ('assistant', 'compaction')
                  AND json_extract(m.data, '$.model.providerID') = 'openai'
                  AND (json_extract(m.data, '$.time.completed') IS NOT NULL
                       OR json_extract(m.data, '$.status') IN ('completed','failed'))
                  AND (json_type(m.data, '$.tokens') IS NOT NULL OR json_extract(m.data, '$.cost') IS NOT NULL)
            )
            SELECT version, count(*), sum(type = 'compaction'), sum(parent_id IS NOT NULL),
                   sum(parent_id IS NOT NULL AND parent IS NULL), sum(coalesce(cache > input, 0)),
                   sum(coalesce(reasoning > output, 0)), sum(coalesce(cost = 0, 0)),
                   sum(coalesce(model, '') = '' OR typeof(input) <> 'integer' OR typeof(output) <> 'integer'
                       OR input < 0 OR output < 0)
            FROM calls GROUP BY version
        """).fetchall()
    finally:
        db.close()
    if not check("hay llamadas completadas de opencode con proveedor openai", bool(rows)):
        return False
    valid = True
    for ver, calls, compact, children, missing, cache, reasoning, zero, invalid in rows:
        print(f"  {ver}: llamadas={calls}, compactaciones={compact}, llamadas_hijas={children}, "
              f"sin_padre_local={missing}, cache_mayor_que_entrada={cache}, "
              f"razonamiento_mayor_que_salida={reasoning}, coste_cero={zero}")
        valid = check("modelo y tokens de entrada y salida", invalid == 0) and valid
    return valid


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


SCENARIOS = {
    ("opencode", "openai"): opencode_openai,
    ("claude", "turns"): claude_turns,
    ("claude", "compaction"): claude_compaction,
    ("claude", "statusline"): claude_statusline,
    ("copilot", "turns"): copilot_turns,
    ("copilot", "latest"): copilot_probe.latest,
    ("opencode", "turns"): opencode_turns,
    ("opencode", "compaction"): opencode_compaction,
    ("opencode", "plugin"): opencode_plugin,
    ("codex", "turns"): lambda: codex_probe.turns(check),
    ("codex", "local"): lambda: codex_probe.local(check),
    ("codex", "semantics"): lambda: codex_probe.semantics(check),
    ("codex", "lifecycle"): lambda: codex_probe.lifecycle(check),
    ("codex", "vscode"): lambda: codex_probe.vscode(check),
    ("codex", "copilot"): copilot_probe.run,
}
VERSIONS = {name: [name, "--version"] for name in ("claude", "copilot", "opencode", "codex")}


def main(argv):
    if "--list" in argv:
        for h, s in SCENARIOS:
            print(h, s)
        return
    sel = [k for k in SCENARIOS if not argv or argv[0] == "all" or (k[0] == argv[0] and (len(argv) < 2 or k[1] == argv[1]))]
    failed = False
    for h, s in sel:
        # La lectura de historiales existentes se pide expresamente y no requiere la CLI.
        local = (h == "codex" and s in ("local", "semantics", "lifecycle", "vscode", "copilot")) or (
            (h, s) in (("opencode", "openai"), ("copilot", "latest"))
        )
        if local and argv != [h, s]:
            continue
        try:
            label = "sin peticiones automáticas" if local else version(VERSIONS[h])
            print(f"\n## {h} · {s} · {label}")
            if SCENARIOS[(h, s)]() is False:
                failed = True
        except Exception as e:  # una sonda rota no debe parar las demás
            failed = True
            check(f"{h} {s} ejecutado", False, type(e).__name__ if local or h == "codex" else repr(e))
    return int(failed)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
