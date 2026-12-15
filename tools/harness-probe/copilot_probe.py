"""Sondas locales de Copilot y Codex en Agent Host. Solo metadatos de consumo."""
import argparse
from collections import Counter
from contextlib import closing, redirect_stdout
from datetime import datetime, timezone
import hashlib
import io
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


def cli_database():
    root = Path(os.environ.get("COPILOT_HOME") or Path.home() / ".copilot")
    return root / "session-store.db"


def latest():
    """Tras una consulta aislada, contrastar la última fila con el modelo mostrado en VS Code."""
    db = cli_database()
    if not db.is_file():
        print("Copilot CLI: sin base de datos.")
        return False
    with closing(sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute("""
            SELECT model, reasoning_effort, input_tokens, cache_read_tokens, cache_write_tokens,
                   output_tokens, reasoning_tokens, total_nano_aiu
            FROM assistant_usage_events ORDER BY id DESC LIMIT 1
        """).fetchone()
    if row is None:
        print("Copilot CLI: sin llamadas.")
        return False
    print("Última llamada de Copilot CLI. El origen se contrasta en la interfaz.")
    for key in row.keys():
        value = row[key]
        if key in ("model", "reasoning_effort") and re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", value or ""):
            print(f"{key}={value}")
        elif isinstance(value, int):
            print(f"{key}={value}")
    return True


def cli_totals():
    db = cli_database()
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


def run(report=None):
    if report is not None and (report.exists() or not report.parent.is_dir()):
        print("El archivo de destino ya existe o falta su carpeta. No se ha iniciado la prueba.")
        return False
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
    with redirect_stdout(io.StringIO()) as summary:
        valid = measure(known, telemetry, before, cli)
    text = summary.getvalue()
    print("\n--- Inicio del informe de Forge ---")
    print(text, end="")
    print("--- Fin del informe de Forge ---")
    if report is not None:
        try:
            with report.open("x", encoding="utf-8") as output:
                date = datetime.now(timezone.utc).date()
                output.write(f"# Codex con Copilot en VS Code · {date} UTC\n\n```text\n{text}```\n")
        except OSError:
            print("No se pudo guardar el archivo. Copia el bloque anterior sin repetir la consulta.")
            return False
        print("Informe guardado. Revísalo antes de compartirlo.")
    return valid


def measure(known, telemetry, before, cli):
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
    return valid


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, help="Fichero Markdown nuevo para el informe agregado")
    args = parser.parse_args()
    try:
        raise SystemExit(0 if run(args.report) else 1)
    except KeyboardInterrupt:
        raise SystemExit(1) from None
    except (OSError, EOFError, sqlite3.Error, ValueError, TypeError, RuntimeError) as error:
        print(f"Informe incompleto ({type(error).__name__}). Comprueba las rutas y repite con un hilo nuevo.")
        raise SystemExit(1) from None
