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


TOKEN_FIELDS = ("input_tokens", "cached_input_tokens", "cache_write_input_tokens",
                "output_tokens", "reasoning_output_tokens", "total_tokens")


def usage_details(path, thread_id):
    # json_extract por sí solo no distingue una clave ausente de un null,
    # ni un booleano de un entero. No leer valores arbitrarios de usage.
    types = ", ".join(f"json_type(?1, '$.payload.usage.{key}')" for key in TOKEN_FIELDS)
    query = f"""
        SELECT json_extract(?1, '$.payload.response_id'), EXISTS (
            SELECT 1 FROM json_each(?1, '$.payload.usage')
            WHERE lower(key) LIKE '%credit%' OR lower(key) LIKE '%aiu%'
               OR lower(key) LIKE '%cost%'
        ), {types}
        WHERE json_extract(?1, '$.type') = 'token_usage_record'
          AND json_extract(?1, '$.payload.thread_id') = ?2
    """
    details = {}
    with closing(sqlite3.connect(":memory:")) as db:
        for line in codex.complete_lines(path):
            if b'"token_usage_record"' in line:
                row = db.execute(query, (line.decode("utf-8"), thread_id)).fetchone()
                if row:
                    details[row[0]] = (bool(row[1]), dict(zip(TOKEN_FIELDS, row[2:])))
    return details


def describe_tokens(call, types, provider):
    """Mostrar siempre los seis contadores. Distinguir la sonda estricta del lector Go."""
    values, issues, fields = {}, [], []
    for key in TOKEN_FIELDS:
        value, kind = call["usage." + key], types[key]
        if kind == "integer" and type(value) is int:
            fields.append(f"{key}={value}")
            values[key] = value
            if value < 0:
                issues.append(f"{key} negativo")
        elif kind in (None, "null") and value is None:
            fields.append(f"{key}={'ausente' if kind is None else 'nulo'}")
            if key in ("input_tokens", "output_tokens"):
                issues.append(f"falta {key}")
        else:
            fields.append(f"{key}=tipo no válido")
            issues.append(f"{key} no es un entero")
    print("Tokens brutos: " + ", ".join(fields))
    incoming, outgoing = values.get("input_tokens"), values.get("output_tokens")
    cached = values.get("cached_input_tokens", 0)
    written = values.get("cache_write_input_tokens", 0)
    if incoming is not None and cached + written > incoming:
        issues.append("caché superior a entrada")
    if outgoing is not None and values.get("reasoning_output_tokens", 0) > outgoing:
        issues.append("razonamiento superior a salida")
    if incoming is not None and outgoing is not None:
        if incoming + outgoing > 2**63 - 1:
            issues.append("suma fuera de rango")
        if "total_tokens" in values and incoming + outgoing != values["total_tokens"]:
            issues.append("total distinto de entrada + salida")
    if written > 0 and provider != "vscode-proxy":
        issues.append("escritura de caché sin duración conocida")
    if issues:
        print("Desglose incompatible con el lector: " + ", ".join(issues) + ".")
    elif not codex.valid_usage(call, provider):
        print("Desglose parcial compatible con el lector. La sonda anterior exigía campos opcionales.")
    else:
        print("Desglose completo y coherente.")
    if not issues and written > 0:
        print(f"Forge: entrada sin caché={incoming - cached - written}, lectura={cached}, "
              f"escritura={written} (duración desconocida, agrupada en cacheWrite5m).")
    return not issues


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


def existing_threads():
    # El ensayo pide un único turno con proveedor Copilot. No elegir por modelo.
    candidates = []
    skipped = 0
    for path in codex.rollouts(codex.home()):
        try:
            result = agent_host(path)
            if not result:
                continue
            meta, records = result
            turns, _, calls, _ = codex.session_usage(records, meta)
            if len(turns) == 1 and calls and set(turns.values()) == {"vscode-proxy"}:
                candidates.append((path.stat().st_mtime, path, result))
        except (OSError, EOFError, sqlite3.Error, ValueError, RuntimeError):
            skipped += 1
    if skipped:
        print(f"Archivos no legibles omitidos={skipped}. La búsqueda puede estar incompleta.")
    return sorted(candidates, reverse=True)


def select_existing(selection):
    candidates = existing_threads()
    if not candidates:
        print("Sin hilos de Codex Agent Host de un turno con respuesta de vscode-proxy. "
              "Comprueba CODEX_HOME y el perfil de Windows.")
        return None
    if selection == 0 and len(candidates) == 1:
        selection = 1
    if not 1 <= selection <= len(candidates):
        print("Elige el hilo por su última modificación (hora local). Ejecuta de nuevo con --existing N.")
        for index, (modified, _, _) in enumerate(candidates, 1):
            print(f"  {index}: {datetime.fromtimestamp(modified):%Y-%m-%d %H:%M:%S}")
        return None
    modified, path, result = candidates[selection - 1]
    print(f"Hilo guardado. Última modificación local: {datetime.fromtimestamp(modified):%Y-%m-%d %H:%M:%S}.")
    return path, result


def report_existing_telemetry(telemetry, calls):
    print("Copilot CLI: sin medición inicial en este modo. No se puede reconstruir la variación.")
    # No atribuir al hilo el gasto de todo el histórico de Copilot Chat.
    try:
        if not telemetry.is_file():
            print("Copilot Chat: sin archivo de telemetría.")
        else:
            matches = set()
            comparable = False
            for rid, nano in codex.copilot_spans(telemetry):
                if nano > 0 and rid:
                    comparable = True
                    if rid in calls:
                        matches.add(rid)
            if comparable and any(calls):
                print(f"Copilot Chat: coincidencias exactas de respuesta con consumo={len(matches)}.")
            else:
                print("Copilot Chat: sin IDs comparables con consumo.")
    except (OSError, EOFError, sqlite3.Error, ValueError):
        print("Copilot Chat: telemetría no legible. Cruce incompleto.")
    print("Solo se compara el archivo actual. La ausencia de coincidencias no descarta solapamiento.")


def run(report=None, *, existing=None):
    if report is not None and (report.exists() or not report.parent.is_dir()):
        print("El archivo de destino ya existe o falta su carpeta. No se ha iniciado la prueba.")
        return False
    telemetry = codex.copilot_file()
    if existing is None:
        known = {p.name.removesuffix(".zst") for p in codex.rollouts(codex.home())}
        before = boundary(telemetry)
        cli = cli_totals()
        if not before:
            print("Aviso: falta el archivo de Forge para Copilot Chat. Verifica la configuración antes de gastar cuota.")
        print("En VS Code local abre Chat → NUEVO chat → destino Codex → modelos de Copilot.")
        print("Elige Luna o un modelo económico, esfuerzo bajo. Envía solo una vez:")
        print("Responde solo OK, sin herramientas.")
        input("Espera 15 segundos tras la respuesta y pulsa Intro aquí. No archives el hilo. ")
    else:
        selected = select_existing(existing)
        if not selected:
            return False
    with redirect_stdout(io.StringIO()) as summary:
        if existing is None:
            valid = measure(known, telemetry, before, cli)
        else:
            valid, calls = describe_thread(*selected)
            report_existing_telemetry(telemetry, calls)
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


def describe_thread(path, result):
    meta, records = result
    turns, contexts, calls, settings = codex.session_usage(records, meta)
    version = meta["cli_version"] or ""
    if re.fullmatch(r"\d+\.\d+\.\d+(?:-alpha\.\d+)*", version):
        print(f"Codex={version}")
    header = meta["model_provider"] if meta["model_provider"] in ("openai", "vscode-proxy") else "otro"
    channels = Counter(turns[c["turn_id"]] for c in calls.values())
    completed = {row["turn_id"] for kind, row in records
                 if kind == "event_msg" and row["type"] == "task_complete"}
    print(f"Cabecera={header}, turnos={len(turns)}, respuestas={len(calls)}, "
          f"vscode-proxy={channels['vscode-proxy']}, openai={channels['openai']}")
    print(f"Ajuste vscode-proxy observado={'sí' if 'vscode-proxy' in settings else 'no'}")
    details = usage_details(path, meta["id"])
    valid = True
    for index, (rid, call) in enumerate(calls.items(), 1):
        context = contexts.get(call["turn_id"], {})
        model = call["model"] or context.get("model")
        effort = context.get("effort")
        label = model if re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", model or "") else "no disponible"
        if effort not in ("none", "minimal", "low", "medium", "high", "xhigh", "max"):
            effort = "no disponible"
        print(f"Respuesta {index}: modelo={label}, esfuerzo={effort}")
        if rid not in details:
            print("El archivo cambió durante la lectura. Vuelve a ejecutar --existing.")
            valid = False
            continue
        if not describe_tokens(call, details[rid][1], turns[call["turn_id"]]) or not model:
            valid = False
    print(f"Claves de créditos, AIU o coste en usage={'sí' if any(d[0] for d in details.values()) else 'no'}")
    if len(turns) != 1 or not calls:
        print("Se necesita un único turno con al menos una respuesta propia.")
        valid = False
    if not meta["id"] or not all(turns) or not all(calls) or completed != set(turns):
        print("Faltan identificadores o la marca de fin de turno.")
        valid = False
    if not meta["model_provider"] or channels["vscode-proxy"] != len(calls) or settings - {"vscode-proxy"}:
        print("El proveedor del ensayo no es exclusivamente vscode-proxy.")
        valid = False
    if valid:
        print("Muestra de vscode-proxy detectada. La facturación se comprueba por separado.")
    else:
        print("Muestra no concluyente para validar el consumo. Revisa el diagnóstico anterior.")
    return valid, calls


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
        valid, calls = describe_thread(*threads[0])
    else:
        print("Muestra no concluyente. Se necesita un único hilo nuevo de Codex Agent Host.")
    report_telemetry(telemetry, before, calls)
    end = cli_totals()
    if cli and end and end[0] >= cli[0] and end[1] >= cli[1]:
        print(f"Copilot CLI: variación de filas={end[0]-cli[0]}, variación de nano-AIU={end[1]-cli[1]}")
    else:
        print("Copilot CLI: sin base comparable.")
    return valid


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, help="Fichero Markdown nuevo para el informe agregado")
    parser.add_argument("--existing", nargs="?", const=0, type=int, metavar="N",
                        help="Analiza un hilo guardado sin enviar otra petición. N selecciona entre varios.")
    args = parser.parse_args()
    try:
        raise SystemExit(0 if run(args.report, existing=args.existing) else 1)
    except KeyboardInterrupt:
        raise SystemExit(1) from None
    except (OSError, EOFError, sqlite3.Error, ValueError, TypeError, RuntimeError) as error:
        print(f"Informe incompleto ({type(error).__name__}). Comprueba las rutas y reintenta con --existing.")
        raise SystemExit(1) from None
