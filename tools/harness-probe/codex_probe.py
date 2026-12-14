"""Sondas de Codex. Solo se proyectan metadatos de los rollouts, nunca conversaciones."""
from collections import Counter, defaultdict
from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile


def home():
    return Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def rollouts(root):
    for folder in ("sessions", "archived_sessions"):
        for path in (root / folder).rglob("rollout-*.jsonl*"):
            if path.name.endswith((".jsonl", ".jsonl.zst")):
                yield path


@contextmanager
def open_rollout(path):
    if path.suffix != ".zst":
        with path.open("rb") as stream:
            yield stream
        return

    try:
        from compression import zstd  # Python 3.14+
    except ImportError:
        # Node 22.15+ del proyecto, sin instalar dependencias ni volcar el historial a disco.
        script = """
            const { pipeline } = require('node:stream/promises');
            const { createZstdDecompress } = require('node:zlib');
            pipeline(process.stdin, createZstdDecompress(), process.stdout)
                .catch(() => process.exitCode = 1);
        """
        with path.open("rb") as source, subprocess.Popen(
            ["node", "-e", script], stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
        ) as proc:
            yield proc.stdout
            if proc.wait() != 0:
                raise RuntimeError("no se pudo descomprimir el rollout")
    else:
        with zstd.open(path, "rb") as stream:
            yield stream


# No deserializar instrucciones, mensajes ni respuestas. SQLite proyecta
# solo las claves permitidas, incluso si hay campos nuevos en el mismo objeto.
FIELDS = {
    "session_meta": ("id", "originator", "source", "thread_source", "model_provider", "cli_version", "forked_from_id"),
    "turn_context": ("turn_id", "model"),
    "token_usage_record": (
        "thread_id", "turn_id", "response_id", "model", "usage.input_tokens",
        "usage.cached_input_tokens", "usage.cache_write_input_tokens", "usage.output_tokens",
        "usage.reasoning_output_tokens", "usage.total_tokens",
    ),
}
QUERIES = {
    kind: "SELECT " + ", ".join(f"json_extract(?1, '$.payload.{key}')" for key in fields)
    for kind, fields in FIELDS.items()
}


def metadata(path):
    db = sqlite3.connect(":memory:")
    try:
        with open_rollout(path) as stream:
            for line in stream:
                if not line.endswith(b"\n"):  # escritura en curso
                    continue
                if not any(marker in line for marker in (b'"session_meta"', b'"turn_context"', b'"token_usage_record"')):
                    continue
                args = (line.decode("utf-8"),)
                kind = db.execute("SELECT json_extract(?, '$.type')", args).fetchone()[0]
                if kind in FIELDS:
                    row = db.execute(QUERIES[kind], args).fetchone()
                    yield kind, dict(zip(FIELDS[kind], row))
    finally:
        db.close()


def inspect_rollout(path):
    meta, models, calls = {}, {}, []
    for kind, data in metadata(path):
        if kind == "session_meta":
            meta = data
        elif kind == "turn_context":
            models[data["turn_id"]] = data["model"]
        else:
            calls.append(data)
    return meta, models, calls


def local(check):
    """Inventario explícito, sin nuevas peticiones. Solo salen recuentos agregados."""
    clients = {"Codex Desktop": "Desktop", "codex_vscode": "VS Code", "codex_exec": "exec"}
    totals = defaultdict(Counter)
    seen = {}
    conflicts = 0
    for path in rollouts(home()):
        meta, models, calls = inspect_rollout(path)
        if meta.get("thread_source") != "user":
            continue
        client = clients.get(meta["originator"], "otro")
        stats = totals[client]
        stats["archivos"] += 1
        stats["zst"] += path.suffix == ".zst"
        stats["openai"] += meta["model_provider"] == "openai"
        stats["source_vscode"] += meta["source"] == "vscode"
        for call in calls:
            stats["registros"] += 1
            if not all(isinstance(call[key], int) for key in ("usage.input_tokens", "usage.output_tokens")):
                stats["sin_medidas"] += 1
            if not call["model"]:
                stats["sin_modelo"] += 1
                stats["sin_contexto"] += not models.get(call["turn_id"])
            response = call["response_id"]
            if not response or not call["thread_id"] or not call["turn_id"]:
                stats["sin_id"] += 1
                continue
            # Una bifurcación puede copiar registros anteriores con el hilo original.
            if call["thread_id"] == meta["forked_from_id"]:
                stats["heredados"] += 1
            if response in seen:
                stats["repetidos"] += 1
                conflicts += seen[response] != call
            else:
                seen[response] = call

    for client, stats in sorted(totals.items()):
        summary = ", ".join(f"{key}={value}" for key, value in stats.items())
        print(f"  {client}: {summary}")
    if not check("hay llamadas de usuario en los rollouts", bool(seen)):
        return False
    return all([
        check("registros de consumo con identificadores de respuesta, turno e hilo",
              not any(s["sin_id"] for s in totals.values())),
        check("entrada y salida por llamada", not any(s["sin_medidas"] for s in totals.values())),
        check("modelo directo o en turn_context del mismo turno",
              not any(s["sin_contexto"] for s in totals.values())),
        check("mismo response_id conserva hilo, turno, modelo y medidas", conflicts == 0, f"{conflicts} conflictos"),
    ])


def run_turn(cwd, prompt, sid=None):
    env = os.environ.copy()
    # Si se lanza desde Desktop, no heredar el originator ni la identidad del hilo anfitrión.
    for name in ("CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_TOOL_CALL_ID"):
        env.pop(name, None)
    cmd = [
        "codex", "exec", "--ignore-user-config", "-m", "gpt-6-luna",
        "-c", 'model_reasoning_effort="low"', "--sandbox", "read-only",
        "--skip-git-repo-check", "--json",
    ]
    if sid:
        cmd.extend(["resume", sid])
    result = subprocess.run(
        cmd + [prompt], cwd=cwd, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=120
    )
    if result.returncode:
        raise RuntimeError("falló codex exec")
    for line in result.stdout.splitlines():
        if b'"thread.started"' in line:
            event = json.loads(line)
            if event.get("type") == "thread.started":
                return event["thread_id"]
    raise RuntimeError("sin thread.started")


def turns(check):
    status = subprocess.run(["codex", "login", "status"], capture_output=True, timeout=15)
    if status.returncode or b"Logged in using ChatGPT" not in (status.stdout + status.stderr):
        return check("CLI con sesión de ChatGPT", False)
    simple = "Reply with just OK. Do not use any tools."
    tool = "Run just one read-only shell command to list the current directory. Then reply OK."
    with tempfile.TemporaryDirectory(prefix="forge-probe-") as cwd:
        sid = run_turn(cwd, simple)
        for prompt in (tool, simple):
            if run_turn(cwd, prompt, sid) != sid:
                return check("mismo hilo al reanudar", False)
    return verify_turns(sid, check)


def verify_turns(sid, check):
    paths = [p for p in rollouts(home()) if sid in p.name]
    if not check("un rollout tras dos reanudaciones", len(paths) == 1):
        return False
    meta, models, calls = inspect_rollout(paths[0])
    counts = Counter(call["turn_id"] for call in calls)
    ids = {call["response_id"] for call in calls}
    same_thread = meta.get("id") == sid and all(c["thread_id"] == sid for c in calls)
    distinct_ids = len(ids) == len(calls) and bool(ids) and all(ids)
    complete = all(
        (c["model"] or models.get(c["turn_id"])) and c["usage.total_tokens"] for c in calls
    )
    return all([
        check("codex_exec con proveedor openai", meta.get("originator") == "codex_exec"
              and meta.get("model_provider") == "openai"),
        check("tres turnos y alguno con varias llamadas", len(counts) == 3 and all(counts) and max(counts.values()) > 1,
              f"{list(counts.values())}"),
        check("hilo estable y response_id distinto por llamada", same_thread and distinct_ids),
        check("modelo y consumo en todas las llamadas", bool(calls) and complete),
        check("relectura sin cambios", calls == inspect_rollout(paths[0])[2]),
    ])
