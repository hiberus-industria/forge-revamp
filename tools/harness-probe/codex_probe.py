"""Sondas de Codex. Solo se proyectan metadatos de los rollouts, nunca conversaciones."""
from collections import Counter, defaultdict
from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
from typing import NamedTuple


def home():
    return Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def rollouts(root):
    for folder in ("sessions", "archived_sessions"):
        for path in (root / folder).rglob("rollout-*.jsonl*"):
            if path.name.endswith((".jsonl", ".jsonl.zst")):
                yield path


def shared_reader(path):
    if os.name != "nt":
        return path.open("rb")

    # open() en Windows deja escribir pero puede impedir archivar o sustituir.
    import _winapi
    import msvcrt

    share_read_write_delete = 1 | 2 | 4
    handle = _winapi.CreateFile(
        str(path), _winapi.GENERIC_READ, share_read_write_delete, 0, _winapi.OPEN_EXISTING, 0, 0
    )
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        _winapi.CloseHandle(handle)
        raise
    return os.fdopen(fd, "rb")


@contextmanager
def decompress(source):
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
        with subprocess.Popen(
            ["node", "-e", script], stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
        ) as proc:
            with proc.stdout:
                yield proc.stdout
            if proc.wait() != 0:
                raise RuntimeError("no se pudo descomprimir el rollout")
    else:
        with zstd.open(source, "rb") as stream:
            yield stream


def complete_lines(path, *, start=0):
    """Fin fijo por pasada. La siguiente lectura recupera la última línea sin LF."""
    with shared_reader(path) as source:
        size = os.fstat(source.fileno()).st_size
        if path.suffix == ".zst":
            with decompress(source) as stream:
                for line in stream:
                    if not line.endswith(b"\n"):
                        raise EOFError("última línea comprimida incompleta")
                    yield line
            if os.fstat(source.fileno()).st_size != size:
                raise EOFError("el archivo comprimido cambió durante la lectura")
            return

        if start > size:
            raise EOFError("archivo truncado antes de la lectura")
        source.seek(start)
        remaining = size - start
        while remaining:
            line = source.readline(remaining)
            if not line.endswith(b"\n"):
                if len(line) < remaining:
                    raise EOFError("el rollout se acortó durante la lectura")
                return
            remaining -= len(line)
            yield line
        if os.fstat(source.fileno()).st_size < size:
            raise EOFError("el rollout se acortó durante la lectura")


# No deserializar instrucciones, mensajes ni respuestas. SQLite proyecta
# solo las claves permitidas, incluso si hay campos nuevos en el mismo objeto.
FIELDS = {
    "session_meta": (
        "id", "originator", "source", "thread_source", "model_provider", "cli_version",
        "forked_from_id", "source.subagent.thread_spawn.parent_thread_id", "history_mode",
    ),
    "turn_context": ("turn_id", "model", "effort"),
    "event_msg": ("type", "turn_id", "turn_attribution.turn_trigger", "thread_id",
                  "thread_settings.model_provider_id"),
    "compacted": ("compaction_response_id", "latest_token_usage_record.response_id"),
    "token_usage_record": (
        "thread_id", "turn_id", "response_id", "model", "usage.input_tokens",
        "usage.cached_input_tokens", "usage.cache_write_input_tokens", "usage.output_tokens",
        "usage.reasoning_output_tokens", "usage.total_tokens",
        "turn_token_usage.total_tokens", "thread_token_usage.total_tokens",
    ),
}
MARKERS = tuple(f'"{name}"'.encode() for name in FIELDS if name != "event_msg") + (b'"task_started"', b'"turn_aborted"')


def projection(key):
    # source también puede ser un objeto. En tal caso solo interesa el ID del padre.
    if key == "source":
        return "CASE WHEN json_type(?1, '$.payload.source') = 'text' THEN json_extract(?1, '$.payload.source') END"
    return f"json_extract(?1, '$.payload.{key}')"


QUERIES = {kind: "SELECT " + ", ".join(map(projection, fields)) for kind, fields in FIELDS.items()}


def metadata(path, *, lifecycle=False, settings=False):
    markers = MARKERS + (b'"thread_settings_applied"', b'"task_complete"') if settings else MARKERS
    signals = {"task_started"}
    if lifecycle:
        signals.add("turn_aborted")
    if settings:
        signals.update(("thread_settings_applied", "task_complete"))
    db = sqlite3.connect(":memory:")
    try:
        for line in complete_lines(path):
            if not any(marker in line for marker in markers):
                continue
            args = (line.decode("utf-8"),)
            kind = db.execute("SELECT json_extract(?, '$.type')", args).fetchone()[0]
            if kind in FIELDS:
                row = db.execute(QUERIES[kind], args).fetchone()
                if kind == "event_msg" and row[0] not in signals:
                    continue
                record = dict(zip(FIELDS[kind], row))
                if lifecycle:
                    if kind == "token_usage_record":
                        record["timestamp"] = db.execute("SELECT json_extract(?, '$.timestamp')", args).fetchone()[0]
                    elif kind == "turn_context":
                        record["cwd"] = db.execute("SELECT json_extract(?, '$.payload.cwd')", args).fetchone()[0]
                    elif kind == "session_meta":
                        record["roots"] = db.execute(
                            "SELECT json_array_length(?, '$.payload.runtime_workspace_roots')", args
                        ).fetchone()[0]
                yield kind, record
    finally:
        db.close()


def inspect_rollout(path):
    meta, models, calls = {}, {}, []
    for kind, data in metadata(path):
        if kind == "session_meta" and not meta:  # En legacy las siguientes cabeceras son heredadas.
            meta = data
        elif kind == "turn_context":
            models[data["turn_id"]] = data["model"]
        elif kind == "token_usage_record":
            calls.append(data)
    return meta, models, calls


def user_thread(meta):
    # Agent Host 0.170.0 no incluye thread_source en el hilo del usuario.
    return meta.get("thread_source") == "user" or (
        meta.get("originator") == "vscode_agent_host" and meta.get("thread_source") is None
    )


def local(check):
    """Inventario explícito, sin nuevas peticiones. Solo salen recuentos agregados."""
    clients = {"Codex Desktop": "Desktop", "codex_vscode": "VS Code", "codex_exec": "exec",
               "vscode_agent_host": "VS Code Agent Host"}
    totals = defaultdict(Counter)
    seen = {}
    conflicts = 0
    for path in rollouts(home()):
        meta, models, calls = inspect_rollout(path)
        if not user_thread(meta):
            continue
        client = "CLI interactiva" if meta["source"] == "cli" else clients.get(meta["originator"], "otro")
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
            if meta["forked_from_id"] and call["thread_id"] != meta["id"]:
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


def copilot_file():
    root = Path(os.environ.get("FORGE_HOME") or Path.home() / "forge")
    return root / "telemetry/vscode/copilot-chat.jsonl"


def copilot_spans(path, *, start=0):
    """Candidatos para cotejar IDs. No estima créditos ni emite eventos."""
    query = """
        SELECT json_extract(?1, '$.attributes."gen_ai.response.id"'),
               json_extract(?1, '$.attributes."copilot_chat.copilot_usage_nano_aiu"')
        WHERE json_extract(?1, '$.traceId') <> '' AND json_extract(?1, '$.spanId') <> ''
          AND (json_extract(?1, '$.name') = 'chat' OR json_extract(?1, '$.name') GLOB 'chat *'
               OR (json_extract(?1, '$.attributes."gen_ai.operation.name"') = 'chat'
                   AND json_extract(?1, '$.name') NOT GLOB 'invoke_agent*'))
          AND json_extract(?1, '$.attributes."gen_ai.agent.name"') IS NOT 'copilotcli'
          AND json_extract(?1, '$.resource.attributes."service.name"') IS NOT 'github-copilot'
          AND NOT EXISTS (SELECT 1 FROM json_each(?1, '$.resource._rawAttributes')
                          WHERE json_extract(value, '$[0]') = 'service.name'
                            AND json_extract(value, '$[1]') = 'github-copilot')
    """
    db = sqlite3.connect(":memory:")
    try:
        for line in complete_lines(path, start=start):
            if b'"traceId"' not in line or b'"spanId"' not in line:
                continue
            row = db.execute(query, (line.decode("utf-8"),)).fetchone()
            if row:
                response, nano = row
                yield response, int(nano) if str(nano).isdecimal() else 0
    finally:
        db.close()


def session_usage(records, meta):
    """Fijar el proveedor por turno como el lector Go, ignorando las copias."""
    provider = meta["model_provider"]
    providers, contexts, calls, settings = {}, {}, {}, set()
    for kind, data in records:
        if kind == "event_msg" and data["type"] == "thread_settings_applied":
            if data["thread_id"] == meta["id"] and data["thread_settings.model_provider_id"]:
                provider = data["thread_settings.model_provider_id"]
                settings.add(provider)
        elif kind == "turn_context" and data["turn_id"]:
            providers.setdefault(data["turn_id"], provider)
            contexts[data["turn_id"]] = data
        elif kind == "token_usage_record" and data["thread_id"] == meta["id"]:
            providers.setdefault(data["turn_id"], provider)
            calls[data["response_id"]] = data
    return providers, contexts, calls, settings


def vscode(check):
    """Comparación local por ID exacto, sin deduplicar por hora, tokens o modelo."""
    responses = defaultdict(set)
    stats = Counter()
    for path in rollouts(home()):
        records = metadata(path, settings=True)
        kind, meta = next(records, (None, {}))
        if kind != "session_meta" or not user_thread(meta) or meta["originator"] not in (
            "codex_vscode", "vscode_agent_host"
        ):
            records.close()
            continue
        stats[meta["originator"]] += 1
        providers, contexts, calls, _ = session_usage(records, meta)
        used = set()
        for rid, data in calls.items():
            if rid and data["turn_id"]:
                used.add(data["turn_id"])
                channel = providers[data["turn_id"]]
                responses[channel if channel in ("openai", "vscode-proxy") else "otro"].add(rid)
        previous = {}
        for turn, context in contexts.items():
            if turn not in used:
                continue
            for key, label in (("model", "modelo"), ("effort", "esfuerzo")):
                if context[key] and previous.get(key) and previous[key] != context[key]:
                    stats["cambios_" + label] += 1
            previous = context

    telemetry = copilot_file()
    ids = set()
    if telemetry.is_file():
        for response, nano in copilot_spans(telemetry):
            if not nano:
                continue
            stats["spans_con_consumo"] += 1
            if response:
                ids.add(response)
            else:
                stats["sin_id"] += 1
    else:
        print("  Sin archivo de telemetría de Copilot")
    for key in ("codex_vscode", "vscode_agent_host", "cambios_modelo", "cambios_esfuerzo",
                "spans_con_consumo", "sin_id"):
        print(f"  {key}={stats[key]}")
    for channel in ("openai", "vscode-proxy", "otro"):
        calls = responses[channel]
        matches = len(calls & ids) if ids and calls else "sin muestra comparable"
        print(f"  {channel}: respuestas={len(calls)}, coincidencias={matches}")
    return check("hay llamadas propias de Codex en VS Code", any(responses.values()))


class Call(NamedTuple):
    thread: str
    turn: str
    cwd: str | None
    tokens: int
    timestamp: str


def replay(paths):
    """Contrastar identidad y contexto. La primera cabecera identifica al dueño del fichero."""
    originals, copies = {}, []
    stats = Counter()
    files_per_thread = Counter()
    for path in paths:
        rows = list(metadata(path, lifecycle=True))
        if not rows or rows[0][0] != "session_meta":
            continue
        meta = rows[0][1]
        owner = meta["id"]
        if not owner or meta["thread_source"] == "guardian_review":
            continue
        files_per_thread[owner] += 1
        stats["varias_raices"] += (meta["roots"] or 0) > 1
        contexts = {row["turn_id"]: row["cwd"] for kind, row in rows if kind == "turn_context"}
        stats["varios_directorios"] += len(set(contexts.values())) > 1
        for kind, row in rows:
            if kind == "event_msg" and row["type"] == "turn_aborted":
                stats["interrupciones"] += 1
            if kind != "token_usage_record":
                continue
            response = row["response_id"]
            thread = row["thread_id"]
            turn = row["turn_id"]
            if not all((response, thread, turn, row["timestamp"])):
                stats["incompletos"] += 1
                continue
            record = Call(thread, turn, contexts.get(turn), row["usage.total_tokens"], row["timestamp"])
            if thread == owner:
                if originals.setdefault(response, record) != record:
                    stats["conflictos"] += 1
            elif meta["forked_from_id"]:
                copies.append((response, record))
            else:
                stats["hilo_inesperado"] += 1

    stats["hilos_multifichero"] = sum(n > 1 for n in files_per_thread.values())
    stats["originales"] = len(originals)
    stats["copias"] = len(copies)
    orphans = set()
    for response, copy in copies:
        original = originals.get(response)
        if original is None:
            orphans.add(response)
        else:
            stats["conflictos"] += original != copy._replace(timestamp=original.timestamp)
            stats["fechas_distintas"] += original.timestamp != copy.timestamp
    stats["sin_original"] = len(orphans)
    return originals, stats


def lifecycle(check):
    """Auditoría de solo lectura. No se imprimen rutas, nombres ni identificadores."""
    originals, stats = replay(rollouts(home()))
    print("  " + ", ".join(f"{key}={value}" for key, value in stats.items()))
    if stats["sin_original"]:
        print("  Hay copias sin original. No se les asigna la fecha de la bifurcación.")
    return all([
        check("hay llamadas originales", bool(originals)),
        check("identidad completa y sin conflictos",
              not (stats["incompletos"] or stats["conflictos"] or stats["hilo_inesperado"])),
    ])


def valid_usage(call, provider=None):
    """Comprobar que lectura y escritura caben en la entrada antes de restarlas."""
    incoming = call["usage.input_tokens"]
    cached = call["usage.cached_input_tokens"]
    written = call["usage.cache_write_input_tokens"]
    if written is None:
        written = 0
    outgoing = call["usage.output_tokens"]
    reasoning = call["usage.reasoning_output_tokens"]
    total = call["usage.total_tokens"]
    return (
        all(type(n) is int for n in (incoming, cached, written, outgoing, reasoning, total))
        and cached >= 0 and written >= 0 and cached + written <= incoming
        and (written == 0 or provider == "vscode-proxy")
        and 0 <= reasoning <= outgoing
        and incoming + outgoing == total
    )


def inspect_semantics(path, stats, parents, children):
    rows = list(metadata(path, settings=True))
    if not rows or rows[0][0] != "session_meta":
        return
    meta = rows[0][1]
    thread = meta["thread_source"]
    if thread != "subagent" and not user_thread(meta):
        return  # guardian_review no es un subagente de trabajo.
    parents.add(meta["id"])  # Un hijo también puede lanzar otro agente.
    if thread == "subagent":
        children[meta["id"]] = meta["source.subagent.thread_spawn.parent_thread_id"]

    # Una compactación al abrir turno puede preceder a su turn_context.
    providers, contexts, _, _ = session_usage(rows, meta)
    turns = Counter()
    observed_context = set()
    triggers = {}
    previous_model = previous_id = previous_total = None
    for kind, data in rows:
        if kind == "event_msg" and data["type"] == "task_started":
            triggers[data["turn_id"]] = data["turn_attribution.turn_trigger"]
        elif kind == "turn_context":
            observed_context.add(data["turn_id"])
        elif kind == "compacted":
            stats["compactaciones"] += 1
            response = data["compaction_response_id"]
            if not response or response != previous_id or response != data["latest_token_usage_record.response_id"]:
                stats["compactaciones_sin_correspondencia"] += 1
        elif kind == "token_usage_record":
            stats["registros"] += 1
            turn = data["turn_id"]
            previous_id = data["response_id"]
            if not valid_usage(data, providers.get(turn)):
                stats["desgloses_desconocidos"] += 1
                continue
            stats["con_cache"] += data["usage.cached_input_tokens"] > 0
            stats["con_razonamiento"] += data["usage.reasoning_output_tokens"] > 0
            stats["subagente"] += thread == "subagent"
            stats["hilo_hijo_incorrecto"] += thread == "subagent" and data["thread_id"] != meta["id"]
            stats["sin_disparador"] += not triggers.get(turn)
            context_model = contexts.get(turn, {}).get("model")
            model = data["model"] or context_model
            stats["sin_modelo"] += not model
            stats["contexto_posterior"] += not data["model"] and turn not in observed_context and bool(model)
            stats["modelo_distinto_del_contexto"] += model != context_model
            if previous_model and model != previous_model:
                stats["cambios_modelo"] += 1
            previous_model = model
            total = data["usage.total_tokens"]
            turns[turn] += total
            stats["turno_inconsistente"] += turns[turn] != data["turn_token_usage.total_tokens"]
            cumulative = data["thread_token_usage.total_tokens"]
            if cumulative is None:
                stats["sin_acumulado"] += 1
            elif previous_total is None:
                stats["inicio_con_saldo"] += cumulative != total
            elif cumulative != previous_total + total:
                stats["salto_acumulado"] += 1
            previous_total = cumulative


def semantics(check):
    """Contrasta las medidas con los acumulados de la fuente, sin hacer peticiones."""
    stats = Counter()
    parents, children = set(), {}
    for path in rollouts(home()):
        inspect_semantics(path, stats, parents, children)
    print("  " + ", ".join(f"{key}={value}" for key, value in stats.items()))
    if not check("hay registros con uso", stats["registros"] > 0):
        return False
    for key in ("compactaciones", "subagente", "cambios_modelo", "con_cache", "con_razonamiento"):
        if not stats[key]:
            print(f"  Sin muestra: {key}")
    checks = [
        check("desglose sin solapamiento", not stats["desgloses_desconocidos"]),
        check("suma por turno coincide con turn_token_usage", not stats["turno_inconsistente"]),
        check("incrementos del acumulado de hilo tras el primer registro", not stats["salto_acumulado"]),
        check("modelo y contexto del turno", not stats["sin_modelo"] and not stats["modelo_distinto_del_contexto"]),
    ]
    if stats["compactaciones"]:
        checks.append(check("compacted referencia la respuesta previa", not stats["compactaciones_sin_correspondencia"]))
    if children:
        linked = all(parent and parent in parents and parent != child for child, parent in children.items())
        checks.append(check("subagentes con hilo propio y padre presente", linked and not stats["hilo_hijo_incorrecto"]))
    return all(checks)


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
