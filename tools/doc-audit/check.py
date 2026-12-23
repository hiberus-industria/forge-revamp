#!/usr/bin/env python3
"""Comprueba que la documentación describe el diseño vigente, sin contradicciones.

    python3 tools/doc-audit/check.py            # falla (1) si hay algún problema
    python3 tools/doc-audit/check.py --summary  # solo el recuento por fichero y regla

Cuatro reglas, siempre con la misma salida para los mismos ficheros:

  change    un documento cuenta un cambio («antes», «ya no», «sustituye a D…») en vez de
            describir lo que hay. El histórico está en git.
  retired   un documento de diseño usa un concepto que no existe en el diseño (RETIRED).
  id        se cita una decisión (Dn), un ADR o un paquete (Pn.x) que no existe. Mira
            también el código.
  link      se cita un fichero del repositorio, o un apartado «fichero.md § Título», que
            no existe.

Las excepciones están en ALLOW, cada una con su motivo; una excepción que ya no hace falta
también es un error, para que la lista no crezca sola.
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

# Evidencia con fecha: cuenta lo que se vio un día, no el diseño. No pasa `change` ni
# `retired`; sí `id`. Nada más queda fuera.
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
    (PROGRESS, "Falta `server/config/work-calendar/2027.yaml`", "la duda pide crear ese fichero"),
]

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
CODE_SUFFIXES = {".go", ".ts", ".tsx", ".mts", ".py", ".sql", ".yaml", ".yml", ".sh", ".ps1", ".css"}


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
            missing = [f"D{d}" for d in DECISION.findall(line) if d not in decisions]
            missing += [f"ADR-{a}" for a in ADR_REF.findall(line) if a not in adrs]
            missing += [f"P{p}" for p in PACKAGE.findall(line) if not any(q.startswith(p) for q in packages)]
            if missing and not allowed(f, line):
                problems.append((f, n, "id", " · ".join(dict.fromkeys(missing))))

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
