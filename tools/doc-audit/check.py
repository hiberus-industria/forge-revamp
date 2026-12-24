#!/usr/bin/env python3
"""Comprueba que la documentación describe el diseño vigente, sin contradicciones.

    python3 tools/doc-audit/check.py            # falla (1) si hay algún problema
    python3 tools/doc-audit/check.py --summary  # solo el recuento por fichero y regla

Siete reglas, siempre con la misma salida para los mismos ficheros:

  change    un documento cuenta un cambio («antes», «ya no», «sustituye a D…») en vez de
            describir lo que hay. El histórico está en git.
  retired   un documento de diseño usa un concepto que no existe en el diseño (RETIRED).
  id        se cita una decisión (Dn), un ADR o un paquete (Pn.x) que no existe. Mira
            también el código.
  link      se cita un fichero del repositorio, o un apartado («fichero.md § Título» o
            «fichero.md › Título», este también en el código), que no existe.
  code      se nombra un endpoint, tabla, columna, variable, campo, función, job, métrica,
            pantalla, objetivo de make o comando de forge que no existe; o hay en el contrato,
            en las migraciones o en el compose algo que su documento no recoge; o una columna
            admite nulo y el modelo de datos no lo dice.
  text      la SPA (`web/src/{screens,components,layout}`, sin `components/ui`) calcula un texto que
            `11-insights.md` no recoge (D106). De los `.tsx` mira las plantillas: ni el texto escrito
            en el JSX ni las cadenas sueltas.
  reads     un paquete por hacer nombra un documento, o un apartado suyo, que no está en su «Lee»:
            quien lo implemente no lo leería (AGENTS.md, regla 2).

Las excepciones están en ALLOW, EXTERNAL, PENDING, PENDING_COMMANDS, LEGACY_COLUMNS y TEXTS, cada
una con su motivo; una que ya no hace falta también es un error, para que no crezcan solas.
"""

from __future__ import annotations

import re
import subprocess
import sys
import unicodedata
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

DECISIONS = "docs/grilling/decisions.md"
ADR = "docs/architecture/adr.md"
PROGRESS = "docs/progress.md"

# Evidencia con fecha: cuenta lo que se vio un día, no el diseño. Solo pasa `id` y las citas
# «fichero.md › Título»; `docs/review/`, ni eso.
EVIDENCE = (
    "docs/review/",  # auditoría del 2026-12-09, generada por extract.py y report.py
    "docs/research/",  # sondas y viabilidad, con versión y fecha
    "docs/design/prototype/",  # prototipo del que partió la SPA
)

# Apartados que son registro de trabajo hecho dentro de un documento vivo.
LOG_SECTIONS = {
    PROGRESS: ("Estado", "Decisiones tomadas durante la implementación"),
}

# Único apartado que puede nombrar conceptos de RETIRED: la lista de código por borrar.
REMOVAL_SECTIONS = {
    "docs/phases/phase-4.md": ("Código que se borra",),
}

# No son documentación de Forge.
SKIP = ("node_modules/", "third_party/", "__fixtures__/")

CHANGE = [
    r"\bcambia(?:n|do|da)? (?:con|desde|en|el) \**(?:D\d|F\d|P\d|ADR|20\d\d)",
    r"\bsustituid[ao]s? por\b",
    r"\bsustituyen? (?:a |al |la |las |los |el )?(?:partes? de )?(?:D\d|ADR|\d+ h\b)",
    r"\b(?:corrige|matiza|modifica|revisa|anula|deroga) (?:a )?(?:D\d|ADR|la fórmula)",
    r"\b(?:corregido|revisado|cambiado|actualizado|modificado) (?:el )?\**20\d\d-",
    r"\b(?:D|ADR-)\d+ revisad[ao]\b",
    r"\bya no\b",
    r"\bdeja(?:n|r|rá|rán|ba|ban)? de\b",
    r"\bhasta ahora\b",
    r"\bhasta que (?:F|P)\d",
    r"\bhasta P\d\.\d",
    r"\b(?:desde|a partir de) F\d\b",
    r"\(antes(?:[,:]| (?!de\b))",
    r"\bantes (?:se|era|eran|iba|iban|estaba|estaban|había|«|`)",
    r"\bcomo (?:hoy|antes)\b",
    r"\bse quitan?\b",
    r"\bse elimina[n]?\b",
    r"\bdesaparecen?\b",
    r"\bel contrato gana\b",
    r"\ben (?:vez|lugar) de leer\b",
    r"\bno cambian?\b[^.]{0,30}\b(?:D\d|ADR)",
    r"\b(?:D\d+|ADR-\d+)[^.|]{0,30}\bno cambian?\b",
    r"\bestado anterior\b",
    r"\bAplicado en el prototipo\b",
    r"\bInconsistencias que resuelve\b",
]

# Conceptos que no están en el diseño (12-telemetry.md, D211 y D212).
RETIRED = [
    r"\ben pausa\b",
    r"\bpausa(?:r|do|da|dos|das)? (?:el|un|los|al) recolector",
    r"\bversi(?:ón|ones) no probadas?\b",
    r"\brangos? probados?\b",
    r"\brecolector(?:es)?\b",
    r"\bsupervisor\b(?!\.lock|-\*)",
    r"\bbackfill\b",
    r"\brecuperación del mes\b",
    r"\bturnos?\b",
    r"\binitiator\W{1,5}user\b",
    r"\bcinco (?:reglas|notas)\b",
    r"\bsession-store\.db\b",
    r"\bopencode\.db\b",
    r"\btranscripts?\b",
    r"\bmodel-calls\b",
    r"\bserver-env-setup\b",
    r"\bforge debug\b",
    r"\bfichero OTEL\b",
    r"\bchatSessions\b",
    r"\bevents\.jsonl\b",
    r"\bsalvo el fichero (?:OTEL )?de VS Code\b",
]

# (fichero, texto exacto de la línea, motivo)
ALLOW: list[tuple[str, str, str]] = [
    ("docs/architecture/11-insights.md", "«Redmine ya no acepta tu clave.", "es el texto de un aviso"),
    ("docs/architecture/11-insights.md", "«Ya no publica {proveedores}»", "es el texto de un aviso"),
    ("docs/architecture/11-insights.md", "«Redmine ya no la acepta.", "es el texto de un aviso"),
    (PROGRESS, "crear `server/config/work-calendar/2027.yaml`", "la duda pide crear ese fichero"),
]

# Nombres que no son de Forge (los ponen otros programas) o que no son código.
EXTERNAL = {
    "librerías y pruebas": "toThrow beforeAll globalSetup parentbased_always_on",
    "GitHub": "pull_requests display_title",
    "Claude Code": "CLAUDE_CODE_ENABLE_TELEMETRY CLAUDE_AUTOCOMPACT_PCT_OVERRIDE api_request "
    "prompt_suggestion generate_session_title assistant_response cache_creation_5m_tokens cache_creation_1h_tokens "
    "query_source request_status",
    "Codex": "trace_exporter metrics_exporter log_user_prompt run_sampling_request "
    "turn_id input_token_count output_token_count cached_token_count cache_write_token_count model_reasoning_effort managed_config "
    "max_bytes codex_exec codex_cli_rs",
    "Copilot": "agentStop sessionEnd sessionStart subagentStop initialPrompt customInstructions parentAgentId "
    "COPILOT_OTEL_ENDPOINT output_config",
    "OpenTelemetry": "OTEL_LOGS_EXPORTER OTEL_METRICS_EXPORTER",
    "fórmulas de 06": "tokens_k price_k unit_price",
    "ejemplos": "team_id forge_restore_test",
}
# Nombres del diseño que aún no están en el código, con el paquete que los crea. Cuando el
# código los tiene, dejarlos aquí es un error.
PENDING = {
    "P4.2a": "waiting_calls session_folders collector_cursors",
    "P4.2c": "session_totals session_calls total_below_counted activated_at",
    "P4.3b": "last_run_version",
    "P4.3c": "tool_state missing_calls_after",
    "P4.4a": "paid_by_company no_telemetry missing_calls config_missing port_closed other_destination "
    "sessions_without_signals no_tokens sequence_gaps",
    "P4.6a": "beforeLaunch withDays application_name",
}
# Comandos de `forge` que aún no existen, igual.
PENDING_COMMANDS = {"receiver": "P4.1a", "guard": "P4.1b", "hook": "P4.2a", "branch": "backlog, D69"}
# Columnas que siguen en las migraciones y no en el diseño (phase-4.md § Código que se borra).
LEGACY_COLUMNS = {"device_status.backfill", "device_status.collectors"}

# Textos de la SPA que no van en `11-insights.md`, uno por línea y sin lo que se interpola.
INSIGHTS = "docs/architecture/11-insights.md"
TEXTS = {
    "rótulos fijos, nombres y explicaciones de columna (11 § 12)": """
        Antes de empezar
        Instala Forge
        Conecta Redmine
        Más recientes
        Más veces lo normal
        Más sesiones
        PR y modelos
        Copilot en VS Code
        Confirmar y enviar a Redmine
        Usadas estos días
        Tus tareas abiertas en Redmine
        Rama a merge
        Registros descartados
        Precios y tipo de cambio
        Sincronización con GitHub
        Avisos de GitHub
        Sincronización con Redmine
        Envío de horas a Redmine
        Envío pendiente de horas
        Comentario de coste en las PRs
        Cifras de Equipo y Proyectos
        Precios de respaldo
        Webhooks de GitHub
        Lo que cuesta en IA la issue de en medio
        De la rama creada al merge
        Commits distintos revisados por personas, sin bots
        PR con el CI en rojo antes del merge
        PR sin merge
        PR cerradas sin integrar
        Issues reabiertas tras cerrarse
        El pico de sus sesiones, sobre el límite del modelo
        En total: 3 o más llamadas por encima del 70 %
        Veces que hubo que resumir la conversación
        Parte del coste que no es del hilo principal
        Contexto que ya estaba leído
        Coste por issue
        El coste es la mediana de lo que costó la herramienta en las issues donde se usó. Lo demás cuenta en la herramienta de más coste de cada issue. Mezcla tipos de issue: compárese con cuidado
        El esfuerzo es el nivel de razonamiento de cada llamada. Los usos sin ese dato (versiones antiguas, parte de Copilot en VS Code) van aparte
        En esfuerzo máximo
        Cada issue es de la persona que más gastó en ella, con su coste total. Las sesiones y el esfuerzo son solo de sus usos
    """,
    "botones, nombres y avisos de lo que se acaba de hacer o se va a hacer (11 § 12)": """
        Copiar {}
        Buscar {}
        Ordenar: {}
        Quitar el filtro {}
        No se pudieron cargar {}
        Acciones de {}
        Ahora se llama {}
        Asignar {} a un cliente
        Asignar {} a un modelo
        Asignar {} a una tarea o issue
        Marcar {}
        Se le asigna {}
        Se le asignan los {} proyectos marcados
        {} pasa a este cliente
        Archivar {}
        Otros de Redmine ({})
        Precio de {}
        Sustituye los {} de ese día
        {}Revalora los meses abiertos, no los cerrados
        Tu gasto en {}
        Clave guardada: entras en Redmine como {}
        Informes de {}
        Ningún cliente tuvo uso de IA en {}
        los informes de {}
        Reabrir {}
        {} es para managers
        Herramientas de {}
        Quitar {}
        {} quitado
        Ver la issue #{}
    """,
    "el documento los escribe con sus variantes resueltas": """
        {}, descartado
        Confirmar {}
        Revisar {}
        {} {} por {}
        {}: {} confirmados
        Sube a {} lo de {}
        {} un {} desde {}
        otros ({})
        {} los {}{}
        {} {} de {} con {}
        {} cuestan {} que {}
        {} entregad{}
        {} un {} menos
        A mano, {}
        +{} −{} líneas{}
        {} revisión
    """,
    "se calculan y ninguna pantalla los enseña": """
        Sus usos esperan para valorarse
        No ha descartado nada
        Ningún dispositivo conectado todavía
        lun {}
        Llevan más de 1 h sin valorar y sin motivo
        Llevan más de 1 h sin imputar
        No termina bien desde hace más de
        Se reintentará en su próxima pasada
        Se valora con su último precio conocido
        Sin recibir
        Sin él, enero cuenta los festivos como laborables
    """,
    "se borran en P4.4b": """
        se pierde en
        VS Code sin configurar
        No llega su Copilot de VS Code. Se repara con
        Tus dispositivos envían
        Tus dispositivos envían y Redmine recibe tus horas
        Tu {} sí envía
        Las herramientas se leen, los dispositivos envían y los barridos van al día
        Lo que use en él llegará cuando vuelva
        Lo que use en él llegará cuando vuelva. Si está encendido, que lo compruebe con
        Lo que uses en él llegará cuando vuelva
        {} días con actividad
        {} por ahora
        {} recuperados
        Última versión probada
        Versión no probada
        Sin probar
        Se lee, aún sin comprobar
        En pausa
        En pausa desde el
        en pausa desde
        herramientas en pausa desde
        llegará como ajuste
        llegarán como ajuste
        no borra nada
        no borra nada: llegará todo cuando se arregle
        Ya puede haber datos perdidos
        para arreglarlo antes de que
        borre esos datos
        Forge no lee
        Forge aún no entiende
        Lo que uses se queda guardado y se enviará al actualizar Forge
        y llegará cuando actualices Forge
        Ficheros de sesión
        Telemetría a fichero
        Base de datos local
        Datos locales
        Te falta 1 de los 4 primeros pasos
        de los 4 primeros pasos
        Forge aún no ha terminado de recuperar tu mes
        Recuperando tu mes
        Leyendo lo que tus herramientas guardaron este mes
        Tu mes, listo para revisar
        No hay uso de IA este mes en tus dispositivos. Lo que hagas desde hoy aparecerá en Horas
        se imputó solo
        se imputaron solos
        hay consumos sin tarea: te los pediremos en Horas
        Mensajes de la persona
        de una a tres llamadas
        de su coste esta semana
        Para preguntas cortas, con el esfuerzo medio basta
    """,
}

# Rutas de las API de Redmine y GitHub, que también se citan como «GET /…».
EXTERNAL_PATH = re.compile(r"\.json$|^/(?:orgs|app|pulls|commits|actions|issues|time_entries|repos)\b")
ENDPOINT = re.compile(
    r"\b((?:GET|POST|PATCH|PUT|DELETE)(?:/(?:GET|POST|PATCH|PUT|DELETE))*) `?(/[a-zA-Z][^\s`?,;)…]*)"
)
NAMES = (
    re.compile(r"(?<![\w/.-])([a-z]+(?:_[a-z0-9]+)+)\b"),
    re.compile(r"(?<![\w/.-])([A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+)\b"),
    re.compile(r"`([a-z]+(?:[A-Z][a-z0-9]*)+)(?=[`({])"),
    re.compile(r"`(?:identity|catalog|usage|pricing|attribution|periods|valuation|timesheets|reporting)\.([a-zA-Z_]+)"),
)
CODE_DIRS = ("server/", "web/", "cli/", "apphost/", "contracts/", "deploy/", "tools/", ".github/")

DECISION = re.compile(r"\bD(\d{1,3})\b")
ADR_REF = re.compile(r"\bADR-(\d{2})\b")
PACKAGE = re.compile(r"\bP([1-9]\.\d+[a-z]?\d?)\b")
FILE_REF = re.compile(
    r"(?<![\w/~.@-])((?:docs|tools|cli|server|web|contracts|deploy|apphost|architecture|"
    r"phases|grilling|research|design|\.github)/(?:[\w.-]+/)*[\w-][\w.-]*\.[a-z]{1,5})\b"
)
PLACEHOLDER = re.compile(r"AAAA|-N\.")
# Un «§ Título» se refiere al último documento nombrado antes en la línea o, si no hay, al propio.
SECTION_REF = re.compile(
    r"(?:[\w-]+/)*([\w-]+\.md)\b|\b(\d\d) (?=§)|§ ?([^§.;:,()|»\n]+)"
)
# «DESIGN.md › Título», la forma que usan los comentarios del código.
ARROW_REF = re.compile(r"\b((?:[\w.-]+/)*[\w-]+\.md) › ([^.;:,()|»\n]+)")
METRIC = re.compile(r"`(forge\.(?!devhi\b)[a-z_]+(?:\.[a-z_]+)*)`")
CODE_SUFFIXES = {".go", ".ts", ".tsx", ".mts", ".py", ".sql", ".yaml", ".yml", ".sh", ".ps1", ".css"}


# Fases con paquetes por hacer: su «Lee» tiene que bastar.
OPEN_PHASES = ("docs/phases/phase-4.md", "docs/phases/phase-5.md")
DOC_NAME = re.compile(r"`((?:[\w.-]+/)*[\w-]+\.md)`")


def tracked() -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split("\n")
    return sorted(f for f in out if f and (ROOT / f).is_file() and not any(s in f for s in SKIP))


def fold(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def headings(path: Path) -> list[str]:
    text = path.read_text()
    marked = re.findall(r"^#+ (.+)$", text, re.M) + re.findall(r"^\**([^*|\n]{3,60})\*\*", text, re.M)
    return [fold(m) for m in marked]


def section_exists(title: str, heads: list[str]) -> bool:
    want = fold(re.split(r" (?:y|e|o|más|antes|en|con|para) ", re.sub(r"[`*]", "", title))[0])
    if not want:
        return True
    first = want.split()[0]
    return any(
        f" {want} " in f" {h} " or f"{want} ".startswith(f"{h} ") or (first.isdigit() and h.split()[:1] == [first])
        for h in heads
    )


def numbered(lines: list[str], logs: tuple[str, ...]):
    """Devuelve (número, línea, es_registro)."""
    section = ""
    for n, line in enumerate(lines, 1):
        if line.startswith("## "):
            section = line[3:].strip()
        yield n, line, section.startswith(logs) if logs else False


def contract_endpoints() -> set[tuple[str, str]]:
    found, path = set(), ""
    for line in (ROOT / "contracts/openapi.yaml").read_text().split("\n"):
        if m := re.match(r"  (/\S+):$", line):
            path = shape(m.group(1))
        elif path and (m := re.match(r"    (get|post|put|patch|delete):$", line)):
            found.add((m.group(1).upper(), path))
    return found


def shape(path: str) -> str:
    """`/v1/projects/{id}` y `/projects/{projectId}` son la misma ruta."""
    return re.sub(r"\{[^}]*\}", "{}", re.sub(r"^/v1(?=/)", "", path)).rstrip("./*")


def migrated_schema() -> dict[str, dict[str, bool]]:
    """Tablas y columnas que dejan las migraciones, y si admiten nulo; las vistas, sin columnas."""
    tables: dict[str, dict[str, bool]] = {}
    name = r'(?:"\w+"\.)?"(\w+)"'
    change = re.compile(
        rf'''CREATE TABLE (?:IF NOT EXISTS )?{name} \((?P<body>.*?)\n\);'''
        rf'''|ALTER TABLE {name} ADD COLUMN (?:IF NOT EXISTS )?"(?P<add>\w+)"(?P<type>[^;]*)'''
        rf'''|ALTER TABLE {name} DROP COLUMN (?:IF EXISTS )?"(?P<drop>\w+)"'''
        rf'''|ALTER TABLE {name} RENAME COLUMN "(?P<old>\w+)" TO "(?P<new>\w+)"'''
        rf'''|ALTER TABLE {name} ALTER COLUMN "(?P<alter>\w+)" (?P<null>SET|DROP) NOT NULL'''
        rf'''|(?P<gone>DROP TABLE) (?:IF EXISTS )?{name}'''
        r'''|CREATE (?:MATERIALIZED )?VIEW (?:"?\w+"?\.)?"?(?P<view>\w+)''',
        re.S,
    )
    for f in sorted((ROOT / "server/drizzle").glob("*.sql")):
        for m in change.finditer(f.read_text()):
            table = next((g for g in m.groups() if g), "") if not m["view"] else m["view"]
            if m["view"]:
                tables.setdefault(table, {})
            elif m["body"] is not None:
                columns = re.findall(r'^\s*"(\w+)" (.*)$', m["body"], re.M)
                keys = " ".join(re.findall(r"PRIMARY KEY\(([^)]*)\)", m["body"]))
                tables[table] = {
                    c: not re.search(r"NOT NULL|PRIMARY KEY", t) and f'"{c}"' not in keys for c, t in columns
                }
            elif m["add"]:
                tables[table][m["add"]] = "NOT NULL" not in m["type"]
            elif m["drop"]:
                tables[table].pop(m["drop"], None)
            elif m["old"]:
                tables[table][m["new"]] = tables[table].pop(m["old"])
            elif m["alter"]:
                tables[table][m["alter"]] = m["null"] == "DROP"
            elif m["gone"]:
                tables.pop(table, None)
    return tables


def documented_columns(text: str, table: str) -> dict[str, bool]:
    """Columnas que lista 07 para una tabla, y si las marca `NULL`."""
    start = re.search(rf"^\s*{table}\s*\(", text, re.M)
    if not start:
        return {}
    parts, depth = [""], 0
    for ch in re.sub(r"--[^\n]*|/\*.*?\*/", "", text[start.end() :], flags=re.S):
        depth += {"(": 1, ")": -1}.get(ch, 0)
        if depth < 0:
            break
        if ch == "," and depth == 0:
            parts.append("")
        else:
            parts[-1] += ch
    named = [(re.search(r"\w+", p), p) for p in parts]
    return {m.group(0): bool(re.search(r"(?<!NOT )\bNULL\b", p)) for m, p in named if m}


def code_words(files: list[str]) -> set[str]:
    words: set[str] = set()
    for f in files:
        if f.startswith(CODE_DIRS) and not f.endswith((".md", "doc-audit/check.py")):
            words |= set(re.findall(r"\w+", (ROOT / f).read_text(errors="ignore")))
    return words | set(re.findall(r"\w+", (ROOT / "Makefile").read_text()))


def check_code(files: list[str], lines: list[tuple[str, int, str]]):
    """Contrasta con el código los nombres que citan los documentos de diseño."""
    endpoints, schema, words = contract_endpoints(), migrated_schema(), code_words(files)
    external = set(" ".join(EXTERNAL.values()).split())
    pending = set(" ".join(PENDING.values()).split())
    targets = set(re.findall(r"^([a-z][\w-]*):", (ROOT / "Makefile").read_text(), re.M))
    cli = "".join((ROOT / f).read_text() for f in files if f.startswith("cli/internal/cli/"))
    commands = set(re.findall(r'Use:\s*"([a-z]+)', cli))
    router = (ROOT / "web/src/router.tsx").read_text()
    routes = {re.sub(r"\$\w+", "{}", p) for p in re.findall(r'"(/[a-z-]*(?:/\$\w+)?)"', router)}

    sources = "".join(
        (ROOT / f).read_text(errors="ignore") for f in files if f.startswith(("server/src/", "cli/internal/"))
    )

    cited: set[tuple[str, str]] = set()
    named: set[str] = set()
    for f, n, line in lines:
        for methods, path in ENDPOINT.findall(line):
            if EXTERNAL_PATH.search(path):
                continue
            for method in methods.split("/"):
                cited.add((method, shape(path)))
                if (method, shape(path)) not in endpoints:
                    yield f, n, f"{method} {path}"
        for pattern in NAMES:
            for name in pattern.findall(line):
                named.add(name)
                if name not in words and name not in external | pending:
                    yield f, n, name
        for metric in METRIC.findall(line):
            if f'"{metric}"' not in sources:
                yield f, n, f"métrica {metric}"
        for target in re.findall(r"\bmake ([a-z][\w-]*)", line):
            if target not in targets:
                yield f, n, f"make {target}"
        for command in re.findall(r"`forge ([a-z]+)", line):
            named.add(command)
            if command not in commands and command not in PENDING_COMMANDS:
                yield f, n, f"forge {command}"
        if f.endswith("09-api-spa.md") and (m := re.match(r"\| `(/[^`]*)` \| \*\*", line)):
            for route in re.split(r"`, `", m.group(1)):
                if re.sub(r"[:$]\w+|\{\w+\}", "{}", route) not in routes:
                    yield f, n, f"pantalla {route}"

    api, model = "docs/architecture/09-api-spa.md", "docs/architecture/07-data-model.md"
    for method, path in sorted(endpoints - cited):
        yield api, 0, f"falta {method} {path}"
    text = (ROOT / model).read_text()
    documented = set(re.findall(r"\w+", text))
    for table in sorted(set(re.findall(r"^\s*([a-z_]+)\s*\(", text, re.M)) - set(schema)):
        yield model, 0, f"tabla {table}"
    for table, columns in sorted(schema.items()):
        for name in [table, *sorted(columns)]:
            if name not in documented and f"{table}.{name}" not in LEGACY_COLUMNS:
                yield model, 0, f"falta {table}.{name}"
        for name, marked in documented_columns(text, table).items():
            if name in columns and columns[name] != marked:
                yield model, 0, f"{table}.{name} {'admite' if columns[name] else 'no admite'} nulo"
    guide = (ROOT / "deploy/README.md").read_text()
    compose = (ROOT / "deploy/compose/docker-compose.yaml").read_text()
    for name in sorted(set(re.findall(r"\$\{(\w+)", compose))):
        if f"`{name}`" not in guide:
            yield "deploy/README.md", 0, f"falta el parámetro {name}"
    for name in sorted((external | pending | set(PENDING_COMMANDS)) - named):
        yield "tools/doc-audit/check.py", 0, f"excepción sin uso: {name}"
    for name in sorted(LEGACY_COLUMNS - {f"{t}.{n}" for t, columns in schema.items() for n in columns}):
        yield "tools/doc-audit/check.py", 0, f"excepción sin uso: {name}"
    for name in sorted((pending & words) | (set(PENDING_COMMANDS) & commands)):
        yield "tools/doc-audit/check.py", 0, f"{name} ya está en el código: quítalo de PENDING"


def plain(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[`*\\]", "", text.replace("\u00a0", " "))).lower()


def computed_texts(source: str) -> set[str]:
    """Trozos fijos, de dos palabras o más, de las cadenas de un módulo de la SPA."""
    source = re.sub(r"/\*.*?\*/|(?<!:)//[^\n]*", "", source, flags=re.S).replace("\\u00a0", " ")
    # `plural(n, "uso", "usos")`: el documento usa el plural.
    source = re.sub(r'\b(plural|count|pending)\(([^,()]+),\s*"[^"]*",', r"\1(\2,", source)
    found = set()
    for quoted, template in re.findall(r'"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`', source):
        for part in re.split(r"\$\{(?:[^{}]|\{[^{}]*\})*\}", quoted or template):
            part = re.sub(r"\s+", " ", part).strip(" .,:;«»()")
            if len(part) >= 8 and " " in part and re.search(r"[a-zñáéíóú]{3}", part):
                # Clases de CSS, SQL, marcas y comandos no son textos.
                if not re.search(r"[{}<>=$/_\[\]]|--|var\(|^curl ", part):
                    found.add(part)
    return found


def templates(source: str) -> list[str]:
    """Las plantillas de un módulo, también las anidadas, con `{}` en cada interpolación."""
    source = re.sub(r"/\*.*?\*/|(?<!:)//[^\n]*", "", source, flags=re.S).replace("\\u00a0", " ")
    # Clases y claves de React no son textos.
    source = re.sub(r"(?:className|key)=\{(?:[^{}]|\{[^{}]*\})*\}", "", source)
    found: list[str] = []

    def text(i: int) -> int:
        kept = ""
        while i < len(source) and source[i] != "`":
            if source.startswith("${", i):
                i, kept = code(i + 2), kept + "{}"
            else:
                i, kept = i + 1, kept + source[i]
        found.append(kept)
        return i + 1

    def code(i: int, nested: bool = True) -> int:
        depth = 0
        while i < len(source):
            c = source[i]
            if c == "`":
                i = text(i + 1)
                continue
            if nested and c in "\"'":
                i = source.find(c, i + 1)
            elif nested and c == "}" and depth == 0:
                return i + 1
            depth += (c == "{") - (c == "}")
            i += 1
        return i

    code(0, nested=False)
    return [t for t in found if "{}" in t]


def is_text(template: str) -> bool:
    return bool(re.search(r"(?<![\w-])[a-zñáéíóú]{3}", template)) and not re.search(
        r"[<>=$/_\[\]|]|\w:\{|--|\w\(|\dpx|max-content|\.xlsx", template
    )


def has(document: str, text: str) -> bool:
    """Con palabras enteras: «{} est» no está en «{} está listo»."""
    return bool(re.search(rf"(?<!\w){re.escape(text)}(?!\w)", document))


def check_texts(files: list[str]):
    document = plain((ROOT / INSIGHTS).read_text())
    shapes = re.sub(r"\{[^{}]*\}", "{}", document)
    listed = {plain(t.strip()).strip(" .,:;"): t.strip() for block in TEXTS.values() for t in block.strip().split("\n")}
    needed: set[str] = set()
    for f in files:
        if re.match(r"web/src/(?:screens|components|layout)/[\w-]+\.ts$", f):
            for text in sorted(computed_texts((ROOT / f).read_text())):
                text = plain(text).strip(" .,:;")
                if text in document:
                    continue
                needed.add(text)
                if text not in listed:
                    yield INSIGHTS, 0, f"falta «{text}» ({f})"
        if re.match(r"web/src/(?:screens|components|layout)/[\w-]+\.tsx?$", f):
            for template in sorted(set(templates((ROOT / f).read_text()))):
                text = plain(template).strip(" .,:;")
                fixed = [p.strip(" .,:;«»()") for p in text.split("{}")]
                long = [p for p in fixed if len(p) >= 8 and " " in p]
                # Con trozos largos basta con que estén; en un `.ts` ya los ha mirado lo de arriba.
                if not is_text(text) or has(shapes, text) or (
                    long and (f.endswith(".ts") or all(has(document, p) for p in long))
                ):
                    continue
                needed.add(text)
                if text not in listed:
                    yield INSIGHTS, 0, f"falta «{template.strip()}» ({f})"
    for text in sorted(set(listed) - needed):
        yield "tools/doc-audit/check.py", 0, f"excepción sin uso: «{listed[text]}»"


def check_reads():
    for f in OPEN_PHASES:
        text = (ROOT / f).read_text()
        for m in re.finditer(r"^### (P[\d.]+\w*) .*?(?=^##|\Z)", text, re.M | re.S):
            listed, body, sections = set(), [], {}
            for i, line in enumerate(m[0].split("\n"), text[: m.start()].count("\n") + 1):
                if line.startswith("**Lee:**"):
                    listed = {Path(d).name for d in DOC_NAME.findall(line)}
                    # Sin paréntesis, el documento se lee entero.
                    for doc, inside in re.findall(r"`([\w./-]+\.md)` \(([^()]*§[^()]*)\)", line):
                        sections[Path(doc).name] = [s.strip() for s in re.findall(r"§ ([^,§]+)", inside)]
                elif not line.startswith("**Fuera de alcance"):
                    body.append((i, line))
            for i, line in body:
                for doc in DOC_NAME.findall(line):
                    if Path(doc).name not in listed | {Path(f).name}:
                        yield f, i, f"{m[1]} no tiene {doc} en su «Lee»"
                for doc, title in re.findall(r"`([\w./-]+\.md)` § ([^,;:.()]+)", line):
                    read = sections.get(Path(doc).name)
                    if read and not any(title.startswith(s) or s.startswith(title.strip()) for s in read):
                        yield f, i, f"{m[1]} no tiene {doc} § {title.strip()} en su «Lee»"


def main() -> int:
    files = tracked()
    docs = [f for f in files if f.endswith(".md")]
    known = set(files)
    dirs = {str(p) for f in files for p in Path(f).parents}

    decisions = set(re.findall(r"^\| D(\d+) \|", (ROOT / DECISIONS).read_text(), re.M))
    adrs = set(re.findall(r"\bADR-(\d{2})\b(?= ·|\*\*| \||:)", (ROOT / ADR).read_text()))
    packages = set()
    for f in docs:
        if f.startswith("docs/phases/") or f == PROGRESS:
            packages |= set(re.findall(r"^(?:#+ |\| )\**P(\d\.\d+[a-z]?\d?)", (ROOT / f).read_text(), re.M))
    by_name = {Path(f).name: f for f in docs if f.startswith("docs/") or "/" not in f}
    by_number = {Path(f).name[:2]: f for f in docs if re.match(r"docs/architecture/\d\d-", f)}

    change = [re.compile(p, re.I) for p in CHANGE]
    retired = [re.compile(p, re.I) for p in RETIRED]
    problems: list[tuple[str, int, str, str]] = []
    used: set[int] = set()

    def allowed(path: str, line: str) -> bool:
        hits = [i for i, (f, text, _) in enumerate(ALLOW) if f == path and text in line]
        used.update(hits)
        return bool(hits)

    design: list[tuple[str, int, str]] = []
    for f in docs:
        evidence = f.startswith(EVIDENCE)
        exempt = LOG_SECTIONS.get(f, ()) + REMOVAL_SECTIONS.get(f, ())
        for n, line, log in numbered((ROOT / f).read_text().split("\n"), exempt):
            if not evidence and not log:
                for rule, patterns in (("change", change), ("retired", retired)):
                    found = [m.group(0) for p in patterns for m in [p.search(line)] if m]
                    if found and not allowed(f, line):
                        problems.append((f, n, rule, " · ".join(dict.fromkeys(found))))
            if evidence:
                continue
            if not log:
                design.append((f, n, line))
            for ref in FILE_REF.findall(line):
                ref = ref.rstrip(".")
                if PLACEHOLDER.search(ref):
                    continue
                options = {ref, f"docs/{ref}"}
                if not options & (known | dirs) and not allowed(f, line):
                    problems.append((f, n, "link", ref))
            target = f
            for name, number, title in SECTION_REF.findall(line):
                if name or number:
                    target = by_name.get(name) or by_number.get(number) or ""
                elif target and not section_exists(title, headings(ROOT / target)):
                    if not allowed(f, line):
                        problems.append((f, n, "link", f"{Path(target).name} § {title.strip()}"))

    for f in files:
        if f.startswith("docs/review/") or not (f.endswith(".md") or Path(f).suffix in CODE_SUFFIXES):
            continue
        for n, line in enumerate((ROOT / f).read_text(errors="ignore").split("\n"), 1):
            for name, title in ARROW_REF.findall(line) if f != "tools/doc-audit/check.py" else ():
                target = name if name in known else by_name.get(Path(name).name, "")
                if not target or not section_exists(title, headings(ROOT / target)):
                    problems.append((f, n, "link", f"{name} › {title.strip()}"))
            missing = [f"D{d}" for d in DECISION.findall(line) if d not in decisions]
            missing += [f"ADR-{a}" for a in ADR_REF.findall(line) if a not in adrs]
            missing += [f"P{p}" for p in PACKAGE.findall(line) if not any(q.startswith(p) for q in packages)]
            if missing and not allowed(f, line):
                problems.append((f, n, "id", " · ".join(dict.fromkeys(missing))))

    problems += [(f, n, "code", what) for f, n, what in check_code(files, design)]
    problems += [(f, n, "text", what) for f, n, what in check_texts(files)]
    problems += [(f, n, "reads", what) for f, n, what in check_reads()]

    for i, (f, text, _) in enumerate(ALLOW):
        if i not in used:
            problems.append((f, 0, "allow", f"excepción sin uso: {text}"))

    if "--summary" in sys.argv:
        for (f, rule), count in sorted(Counter((p[0], p[2]) for p in problems).items()):
            print(f"{count:4}  {rule:8} {f}")
    else:
        for f, n, rule, what in problems:
            print(f"{f}:{n}: [{rule}] {what}")
    print(f"{len(problems)} problemas en {len(docs)} documentos", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
