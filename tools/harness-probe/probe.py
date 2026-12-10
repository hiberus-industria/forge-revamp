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
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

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
    keys = {k for (k,) in db.execute("select distinct key from session_message m, json_each(m.data) where m.type='user'")}
    check("las filas user solo traen claves de estructura (sin marca de origen)", keys <= {"text", "time", "files", "agents"}, ",".join(sorted(keys)))


SCENARIOS = {
    ("claude", "turns"): claude_turns,
    ("claude", "compaction"): claude_compaction,
    ("copilot", "turns"): copilot_turns,
    ("opencode", "turns"): opencode_turns,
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
