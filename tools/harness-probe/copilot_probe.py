"""Prueba manual aislada de Codex en Agent Host. El informe solo contiene agregados."""
from collections import Counter
from contextlib import closing
import hashlib
import os
from pathlib import Path
import re
import sqlite3

import codex_probe as codex


def boundary(path, offset=None):
    """Detecta rotación o truncado entre las dos lecturas sin guardar líneas."""
    if not path.is_file():
        return None
    with codex.shared_reader(path) as stream:
        info = os.fstat(stream.fileno())
        end = info.st_size if offset is None else offset
        if end > info.st_size:
            return None
        start = max(0, end - 128)
        stream.seek(start)
        tail = stream.read(end - start)
        if end and not tail.endswith(b"\n"):
            raise EOFError("línea incompleta")
        return info.st_ino, end, hashlib.sha256(tail).digest()


def cli_totals():
    root = Path(os.environ.get("COPILOT_HOME") or Path.home() / ".copilot")
    db = root / "session-store.db"
    if not db.is_file():
        return None
    try:
        with closing(sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
            return conn.execute("""
                SELECT count(*), coalesce(sum(total_nano_aiu), 0) FROM assistant_usage_events
            """).fetchone()
    except sqlite3.Error:
        return None


def usage_fields(path):
    # Solo presencia de claves de facturación en las medidas. El saldo del plan
    # en rate_limits.credits no es un coste por llamada.
    with closing(sqlite3.connect(":memory:")) as db:
        for line in codex.complete_lines(path):
            if b'"token_usage_record"' not in line:
                continue
            row = db.execute("""
                SELECT EXISTS (
                    SELECT 1 FROM json_each(?1, '$.payload.usage')
                    WHERE lower(key) LIKE '%credit%' OR lower(key) LIKE '%aiu%'
                       OR lower(key) LIKE '%cost%'
                ) WHERE json_extract(?1, '$.type') = 'token_usage_record'
            """, (line.decode("utf-8"),)).fetchone()
            if row and row[0]:
                return True
    return False


def agent_host(path):
    with closing(codex.metadata(path, settings=True)) as records:
        kind, meta = next(records, (None, {}))
        if kind != "session_meta" or meta["originator"] != "vscode_agent_host" or not codex.user_thread(meta):
            return None
        return meta, list(records)


def report_telemetry(path, before, calls):
    after = boundary(path)
    if before is None and after is None:
        print("Copilot Chat: sin archivo de telemetría. No se puede comprobar el solapamiento.")
        return
    if before and boundary(path, before[1]) != before:
        print("Copilot Chat: archivo sustituido o truncado. Repetir la prueba.")
        return
    spans = list(codex.copilot_spans(path, start=before[1] if before else 0))
    billed = [(rid, n) for rid, n in spans if n > 0]
    ids = {rid for rid, _ in billed if rid}
    print(f"Copilot Chat: spans de chat={len(spans)}, con consumo={len(billed)}, "
          f"nano-AIU={sum(n for _, n in billed)}, sin ID entre los de consumo={sum(not rid for rid, _ in billed)}")
    if ids and calls:
        print(f"Coincidencias exactas de respuesta={len(ids.intersection(calls))}.")
        print("El cruce solo compara los IDs disponibles. Cero coincidencias no descarta duplicados.")
    else:
        print("Sin IDs comparables. No se puede descartar un solapamiento.")


def run():
    telemetry = codex.copilot_file()
    known = {p.name.removesuffix(".zst") for p in codex.rollouts(codex.home())}
    before = boundary(telemetry)
    cli = cli_totals()
    if not before:
        print("Aviso: falta el archivo de Forge para Copilot Chat. Verifica la configuración antes de gastar cuota.")
    print("En VS Code local abre Chat → NUEVO chat → destino Codex → modelos de Copilot.")
    print("Elige Luna o un modelo económico, esfuerzo bajo. Envía solo una vez:")
    print("Responde solo OK, sin herramientas.")
    input("Espera 15 segundos tras la respuesta y pulsa Intro aquí. No archives el hilo. ")
    print("\n--- Inicio del informe de Forge ---")
    threads = []
    for path in codex.rollouts(codex.home()):
        if path.name.removesuffix(".zst") not in known:
            result = agent_host(path)
            if result:
                threads.append((path, result))
    print(f"Hilos nuevos de Codex Agent Host={len(threads)}")
    calls = {}
    valid = False
    if len(threads) == 1:
        path, (meta, records) = threads[0]
        turns, contexts, calls, settings = codex.session_usage(records, meta)
        version = meta["cli_version"] or ""
        if re.fullmatch(r"\d+\.\d+\.\d+(?:-alpha\.\d+)*", version):
            print(f"Codex={version}")
        allowed = ("openai", "vscode-proxy")
        header = meta["model_provider"] if meta["model_provider"] in allowed else "otro"
        channels = Counter(turns[c["turn_id"]] for c in calls.values())
        completed = {row["turn_id"] for kind, row in records
                     if kind == "event_msg" and row["type"] == "task_complete"}
        print(f"Cabecera={header}, turnos={len(turns)}, respuestas={len(calls)}, "
              f"vscode-proxy={channels['vscode-proxy']}, openai={channels['openai']}")
        print(f"Ajuste vscode-proxy observado={'sí' if 'vscode-proxy' in settings else 'no'}")
        if calls and all(codex.valid_usage(c) for c in calls.values()):
            totals = Counter()
            for call in calls.values():
                for key in ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens"):
                    totals[key] += call["usage." + key]
            print("Tokens brutos: " + ", ".join(f"{key}={value}" for key, value in totals.items()))
            models = [c["model"] or contexts.get(c["turn_id"], {}).get("model") for c in calls.values()]
            valid = (
                bool(meta["id"] and meta["model_provider"]) and len(turns) == 1 and all(turns)
                and completed == set(turns)
                and all(calls) and all(models) and channels["vscode-proxy"] == len(calls)
                and settings <= {"vscode-proxy"}
            )
        print(f"Claves de créditos, AIU o coste en usage={'sí' if usage_fields(path) else 'no'}")
    report_telemetry(telemetry, before, calls)
    end = cli_totals()
    if cli and end and end[0] >= cli[0] and end[1] >= cli[1]:
        print(f"Copilot CLI: variación de filas={end[0]-cli[0]}, variación de nano-AIU={end[1]-cli[1]}")
    else:
        print("Copilot CLI: sin base comparable.")
    print("Muestra de vscode-proxy detectada." if valid else
          "Muestra no concluyente. Verificar el destino, la cuenta y que sea un único hilo nuevo.")
    print("--- Fin del informe de Forge ---")
    return valid


if __name__ == "__main__":
    try:
        raise SystemExit(0 if run() else 1)
    except KeyboardInterrupt:
        raise SystemExit(1) from None
    except (OSError, EOFError, sqlite3.Error, ValueError, TypeError, RuntimeError) as error:
        print(f"Informe incompleto ({type(error).__name__}). Comprueba las rutas y repite con un hilo nuevo.")
        raise SystemExit(1) from None
