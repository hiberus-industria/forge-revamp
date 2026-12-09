#!/usr/bin/env python3
"""Fase 0 y 1 del método de auditoría de la documentación (docs/review/audit-method.md).

Extracción mecánica y determinista: mismo repositorio → misma salida.
Uso: python3 tools/doc-audit/extract.py   (desde la raíz del repo)
Salida: docs/review/out/{inventory,registries,mechanical}.json y mechanical.md
"""
from __future__ import annotations

import hashlib
import html
import json
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "docs" / "review" / "out"

MODULES = ["identity", "pricing", "catalog", "usage", "attribution", "valuation", "timesheets", "reporting"]
HTTP = r"(?:GET|POST|PATCH|PUT|DELETE)"


# ---------------------------------------------------------------- fase 0
def inventory() -> list[dict]:
    files = subprocess.run(
        ["git", "ls-files", "AGENTS.md", "DESIGN.md", "docs", "contracts"],
        cwd=ROOT, capture_output=True, text=True, check=True,
    ).stdout.split()
    out = []
    for f in sorted(files):
        if f.startswith("docs/review/"):
            continue
        p = ROOT / f
        if f.endswith(".md"):
            kind = "doc"
        elif f.endswith(".dc.html"):
            kind = "prototype-night" if "Night" in f or f.startswith("docs/design/prototype/Mobile") else "prototype"
        else:
            continue
        data = p.read_bytes()
        out.append({
            "id": f"F{len(out) + 1:02d}", "path": f, "kind": kind,
            "lines": data.count(b"\n"), "sha256": hashlib.sha256(data).hexdigest()[:12],
        })
    return out


def lines_of(path: str) -> list[str]:
    text = (ROOT / path).read_text(encoding="utf-8")
    if path.endswith(".html"):
        # solo texto visible y atributos: quitamos estilos y scripts, dejamos etiquetas fuera
        text = re.sub(r"<style[\s\S]*?</style>", lambda m: "\n" * m.group(0).count("\n"), text)
        text = re.sub(r"<script[\s\S]*?</script>", lambda m: "\n" * m.group(0).count("\n"), text)
        text = re.sub(r"<[^>]+>", " ", text)
        text = html.unescape(text)
    return text.split("\n")


def scan(files: list[dict], pattern: str, kinds=("doc", "prototype"), group=0, flags=0):
    rx = re.compile(pattern, flags)
    hits = defaultdict(list)
    for f in files:
        if f["kind"] not in kinds:
            continue
        for i, line in enumerate(lines_of(f["path"]), 1):
            for m in rx.finditer(line):
                hits[m.group(group)].append(f"{f['path']}:{i}")
    return hits


def defs_in(path: str, pattern: str, group=1):
    rx = re.compile(pattern)
    out = defaultdict(list)
    for i, line in enumerate(lines_of(path), 1):
        for m in rx.finditer(line):
            out[m.group(group)].append(f"{path}:{i}")
    return out


# ---------------------------------------------------------------- fase 1
def ids(files):
    defs = {}
    defs.update(defs_in("docs/grilling/decisions.md", r"^\| (D\d+) \|"))
    defs.update(defs_in("docs/architecture/adr.md", r"^### (ADR-\d+)"))
    for ph in ("phase-1", "phase-2", "phase-3"):
        defs.update(defs_in(f"docs/phases/{ph}.md", r"^## (P\d\.\d+[a-z]?) "))
    defs.update(defs_in("docs/architecture/11-insights.md", r"^\| (R\d+|H\d+|I\d+) \|"))
    mentions = scan(files, r"\b(D\d{1,3}|ADR-\d+|P\d\.\d+[a-z]?|R\d|H\d|I\d{1,2})\b")
    issues = []
    for k, locs in defs.items():
        if len(locs) > 1:
            issues.append({"check": "id-duplicate", "id": k, "at": locs})
    for k, locs in mentions.items():
        if k not in defs and not re.fullmatch(r"P\d\.\d+[a-z]?", k) is None:
            pass
        if k not in defs:
            issues.append({"check": "id-undefined", "id": k, "at": locs[:8], "n": len(locs)})
    for k, locs in defs.items():
        others = [l for l in mentions.get(k, []) if l not in locs]
        if not others:
            issues.append({"check": "id-never-cited", "id": k, "at": locs})
    dnums = sorted(int(k[1:]) for k in defs if re.fullmatch(r"D\d+", k))
    gaps = [n for n in range(1, dnums[-1] + 1) if n not in dnums]
    issues.append({"check": "id-numbering-gaps", "id": "D", "gaps": gaps,
                   "note": "decisions.md declara que la numeración no es continua; comprobar que ninguna se cita"})
    return {"defs": defs, "mentions": {k: v for k, v in mentions.items()}}, issues


def paths(files):
    tracked = set(subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True).stdout.split())
    hits = scan(files, r"`((?:docs/|architecture/|design/|phases/|grilling/|research/|\.\./)?[\w./-]+\.(?:md|html|json|yaml|yml|py|css))`", kinds=("doc",), group=1)
    links = scan(files, r"\]\(([^)#\s]+)(?:#[^)]*)?\)", kinds=("doc",), group=1)
    issues = []
    for target, locs in list(hits.items()) + list(links.items()):
        if target.startswith("http"):
            continue
        ok = False
        for loc in locs:
            src = Path(loc.split(":")[0]).parent
            cands = [target, str((src / target)), f"docs/{target}", f"docs/architecture/{target}"]
            norm = {str(Path(c)).replace("\\", "/") for c in cands}
            norm |= {str((ROOT / c).resolve().relative_to(ROOT)) for c in cands if (ROOT / c).resolve().is_relative_to(ROOT)}
            if norm & tracked:
                ok = True
                break
        future = target.startswith(("server/", "cli/", "web/", "contracts/", "deploy/", "tools/")) or "AAAA" in target
        if not ok:
            issues.append({"check": "path-missing", "target": target, "future_deliverable": future, "at": locs[:6]})
    return issues


def headings(files):
    hs = defaultdict(list)
    for f in files:
        if f["kind"] != "doc":
            continue
        for i, line in enumerate(lines_of(f["path"]), 1):
            m = re.match(r"^#{1,4}\s+(.*)$", line)
            if m:
                hs[f["path"]].append(m.group(1))
    return hs


def section_refs(files):
    hs = headings(files)
    allh = [h.lower() for v in hs.values() for h in v]
    hits = scan(files, r"§\s*([^,;.)`«»]+?)(?=[,;.)`]|$| \()", kinds=("doc",), group=1)
    issues = []
    for ref, locs in hits.items():
        key = ref.strip().lower()
        if re.fullmatch(r"[\d.]+", key):
            continue  # numérico: se revisa a mano en P3
        if not any(key[:20] in h for h in allh):
            issues.append({"check": "section-ref-unresolved", "ref": ref.strip(), "at": locs[:6]})
    return issues


def schema(files):
    path = "docs/architecture/07-data-model.md"
    tables = defs_in(path, r"^\s*([a-z][a-z0-9_]+)\(")
    tables.update({k: v for k, v in defs_in(path, r"^- `((?:v|mv)_[a-z0-9_]+)`").items()})
    text = "\n".join(lines_of(path))
    blocks = "\n".join(re.findall(r"```sql([\s\S]*?)```", text))
    blocks = re.sub(r"/\*[\s\S]*?\*/", " ", blocks)
    blocks = re.sub(r"--.*", " ", blocks)
    vocab = set(re.findall(r"\b[a-z][a-z0-9_]*\b", blocks)) | set(tables)
    issues = []
    for t, locs in tables.items():
        if len(locs) > 1:
            issues.append({"check": "table-defined-twice", "table": t, "at": locs})
    mentions = scan(files, r"`([a-z][a-z0-9]*_[a-z0-9_]+)`", kinds=("doc",), group=1)
    for ident, locs in mentions.items():
        if ident not in vocab:
            issues.append({"check": "snake-ident-not-in-schema", "ident": ident, "n": len(locs), "at": locs[:6],
                           "note": "puede ser legítimo (config, campo externo, variable): revisar"})
    used_tables = {t: [l for l in scan(files, rf"\b{re.escape(t)}\b", kinds=("doc",), group=0).get(t, []) if not l.startswith(path)] for t in tables}
    for t, locs in used_tables.items():
        if not locs:
            issues.append({"check": "table-never-cited-outside-07", "table": t})
    return {"tables": tables}, issues


def norm_ep(s: str) -> str:
    s = s.split("?")[0].strip().rstrip("`")
    s = re.sub(r"^/v1", "", s)
    s = re.sub(r"\{[^}]+\}|:[a-z]+", "{}", s)
    return s.rstrip("/") or "/"


def endpoints(files):
    path = "docs/architecture/09-api-spa.md"
    text_lines = lines_of(path)
    defs = defaultdict(list)
    in_api = False
    for i, line in enumerate(text_lines, 1):
        if line.startswith("## API"):
            in_api = True
        elif line.startswith("## ") and in_api:
            in_api = False
        if not in_api or not line.startswith("|"):
            continue
        for m in re.finditer(rf"`(?:{HTTP}(?:/{HTTP})*\s+)?(/[^`\s]+)", line):
            defs[norm_ep(m.group(1))].append(f"{path}:{i}")
        # GET/POST/PATCH /clients, `/projects` (heredan verbo)
    mentions = scan(files, rf"(?:{HTTP}\s+)(/[\w/{{}}:.*-]+)", kinds=("doc",), group=1)
    m2 = scan(files, r"`(/v1/[\w/{}:.*-]+)", kinds=("doc",), group=1)
    for k, v in m2.items():
        mentions[k] += v
    issues = []
    for ep, locs in mentions.items():
        n = norm_ep(ep)
        if n.startswith(("/time_entries", "/users", "/enumerations", "/repos", "/issues", "/projects.json", "/graphql")) or ".json" in n:
            continue  # endpoints de sistemas externos (Redmine/GitHub)
        if n not in defs:
            issues.append({"check": "endpoint-undefined-in-09", "endpoint": n, "at": locs[:6]})
    cited = {norm_ep(e) for e in mentions} | set()
    for ep, locs in defs.items():
        outside = [l for e, ls in mentions.items() if norm_ep(e) == ep for l in ls if not l.startswith(path)]
        if not outside:
            issues.append({"check": "endpoint-only-in-09", "endpoint": ep, "at": locs,
                           "note": "no aparece en fases ni en otros docs: ¿qué paquete lo implementa?"})
    return {"endpoints": defs}, issues


def jobs(files):
    defs = defs_in("docs/architecture/03-domain.md", r"^\| `([a-z]+\.[a-zA-Z]+)`")
    for k, v in defs_in("docs/architecture/03-domain.md", r"^\| `[a-z]+\.[a-zA-Z]+` / `([a-z]+\.[a-zA-Z]+)`").items():
        defs[k] += v
    mods = "|".join(MODULES)
    mentions = scan(files, rf"`((?:{mods})\.[a-zA-Z]+)`", kinds=("doc",), group=1)
    issues = []
    for j, locs in mentions.items():
        if j not in defs:
            issues.append({"check": "job-or-api-not-in-jobs-table", "name": j, "at": locs[:6],
                           "note": "puede ser una función pública de módulo y no un job"})
    for j, locs in defs.items():
        if not [l for l in mentions.get(j, []) if l not in locs]:
            issues.append({"check": "job-never-cited", "name": j, "at": locs})
    return {"jobs": defs}, issues


def cli(files):
    defs = defs_in("docs/architecture/08-cli.md", r"^\| `forge ([a-z]+(?: [a-z]+)?)")
    mentions = scan(files, r"`forge ([a-z]+(?: (?:fixtures|schema))?)", kinds=("doc", "prototype"), group=1)
    issues = []
    for c, locs in mentions.items():
        if c not in defs and c.split()[0] not in {d.split()[0] for d in defs}:
            issues.append({"check": "cli-command-undefined", "command": f"forge {c}", "at": locs[:6]})
    return {"commands": defs}, issues


def routes(files):
    defs = defs_in("docs/architecture/09-api-spa.md", r"^\| `(/[a-z/:-]*)` \|")
    mentions = scan(files, r"`(/(?:[a-z-]+)(?:/:[a-z]+)?)`", kinds=("doc",), group=1)
    issues = []
    api_prefixes = ("/me", "/ingest", "/devices", "/clients", "/projects", "/charge-codes", "/work-items", "/redmine",
                    "/model-aliases", "/subscriptions", "/periods", "/dashboards", "/reports", "/change-requests",
                    "/webhooks", "/install", "/downloads", "/cli", "/healthz", "/admin", "/v1")
    for r, locs in mentions.items():
        if r in defs:
            continue
        kind = "probably-api" if r.startswith(api_prefixes) else "route"
        issues.append({"check": "spa-route-undefined", "route": r, "kind": kind, "at": locs[:6]})
    return {"routes": defs}, issues


UNITS = r"(%|h\b|min\b|ms\b|s\b|días?\b|d\b|horas?\b|meses?\b|semanas?\b|€|\$|MB\b|registros\b|llamadas\b|issues\b|tokens\b)"


def numbers(files):
    rx = re.compile(rf"(?<![\w.])(\d{{1,3}}(?:[.,]\d+)?)\s?{UNITS}")
    out = []
    for f in files:
        if f["kind"] != "doc":
            continue
        for i, line in enumerate(lines_of(f["path"]), 1):
            for m in rx.finditer(line):
                a = max(0, m.start() - 70)
                out.append({"at": f"{f['path']}:{i}", "value": m.group(1), "unit": m.group(2),
                            "context": line[a:m.end() + 40].strip()})
    return out


WORDNUM = r"\b(dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|\d{1,2})\s+(reglas|paquetes|fases|vistas|hallazgos|pestañas|pantallas|hojas|preguntas|niveles|cifras|decisiones|recolectores|herramientas|pasos|grupos|canales|personas|módulos|campos|estados|patrones)\b"


def counts(files):
    hits = []
    rx = re.compile(WORDNUM, re.I)
    for f in files:
        if f["kind"] != "doc":
            continue
        for i, line in enumerate(lines_of(f["path"]), 1):
            for m in rx.finditer(line):
                hits.append({"at": f"{f['path']}:{i}", "claim": m.group(0)})
    by = defaultdict(set)
    for h in hits:
        noun = h["claim"].split()[-1].lower()
        by[noun].add(h["claim"].split()[0].lower())
    issues = [{"check": "count-varies", "noun": n, "values": sorted(v)} for n, v in by.items() if len(v) > 1]
    return hits, issues


# Términos retirados explícitamente por decisiones (registro de progress.md y decisions.md).
RETIRED = {
    r"precio cat[aá]logo": "D97 → tarifa API",
    r"\bno_catalog\b": "D97 → unpriced",
    r"\bcatalog_(?:cost|price)": "D97 → api_cost_*",
    r"\ba l[aá]piz\b|\ben tinta\b|\bentintar": "lápiz/tinta solo visual (2026-12-08)",
    r"forge folders|forge assign|~/forge/projects": "D85",
    r"attribution_splits|\bsplits\b": "D85",
    r"daily_hours|/settings/people|GET/PATCH /persons": "D84",
    r"activity_id|activityId|time_entry_activities": "D87 (permitido solo como verificación pendiente)",
    r"long_lived_branches|PATCH /repositories": "D75",
    r"/channel-mappings": "D96",
    r"\bEquipos\b": "Dispositivos (no confundir con Equipo)",
    r"sin envíos": "D106 → sin conexión",
    r"ca[ií]da del contexto": "D107 (heurística retirada)",
    r"\bRentabilidad\b": "pantalla Proyectos (D95)",
    r"\bInicio\b": "Tu trabajo (D95)",
}


def retired(files):
    issues = []
    for rx, why in RETIRED.items():
        hits = scan(files, rx, kinds=("doc", "prototype"), flags=re.I)
        for term, locs in hits.items():
            locs = [l for l in locs if not l.startswith("docs/progress.md")]  # registro histórico
            if not locs:
                continue
            issues.append({"check": "retired-term", "term": term, "rule": why, "n": len(locs), "at": locs[:10]})
    return issues


OPEN = r"\b(verificar|por verificar|pendiente de|a fijar|TBD|TODO|FIXME|por decidir|sin decidir|más adelante|se decide|queda abierto|a confirmar|confirmar con)\b|\?\?"


def open_markers(files):
    out = []
    rx = re.compile(OPEN, re.I)
    for f in files:
        if f["kind"] != "doc" or f["path"] == "docs/progress.md":
            continue
        for i, line in enumerate(lines_of(f["path"]), 1):
            for m in rx.finditer(line):
                a = max(0, m.start() - 80)
                out.append({"at": f"{f['path']}:{i}", "marker": m.group(0), "context": line[a:m.end() + 80].strip()})
    return out


def language(files):
    """Identificadores de código (entre backticks, con _ / . o paréntesis) que usan palabras en español."""
    word = re.compile(r"(?:^|[_/.(-])(persona|dispositivo|tarea|proyecto|cliente|coste|horas|dia|mes|imputacion|partida|suscripcion|jornada|cierre|festivo)s?(?=$|[_/.)-])")
    out = []
    for f in files:
        if f["kind"] != "doc":
            continue
        for i, line in enumerate(lines_of(f["path"]), 1):
            for m in re.finditer(r"`([^`]+)`", line):
                tok = m.group(1)
                if " " in tok or not re.search(r"[_/.(]", tok):
                    continue
                if word.search(tok.lower()):
                    out.append({"check": "spanish-identifier", "at": f"{f['path']}:{i}", "token": tok})
    return out


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    files = inventory()
    reg, mech = {}, []
    r, i = ids(files); reg["ids"] = r; mech += i
    mech += paths(files)
    mech += section_refs(files)
    r, i = schema(files); reg["schema"] = r; mech += i
    r, i = endpoints(files); reg["api"] = r; mech += i
    r, i = jobs(files); reg["jobs"] = r; mech += i
    r, i = cli(files); reg["cli"] = r; mech += i
    r, i = routes(files); reg["routes"] = r; mech += i
    reg["numbers"] = numbers(files)
    h, i = counts(files); reg["counts"] = h; mech += i
    mech += retired(files)
    reg["open_markers"] = open_markers(files)
    mech += language(files)

    (OUT / "inventory.json").write_text(json.dumps(files, ensure_ascii=False, indent=1))
    (OUT / "registries.json").write_text(json.dumps(reg, ensure_ascii=False, indent=1, sort_keys=True))
    (OUT / "mechanical.json").write_text(json.dumps(mech, ensure_ascii=False, indent=1))

    by = defaultdict(list)
    for m in mech:
        by[m["check"]].append(m)
    md = ["# Fase 1 · Defectos mecánicos (generado, no editar)", "",
          f"Ficheros: {len(files)} · comprobaciones con resultado: {len(by)} · entradas: {len(mech)}", ""]
    for check in sorted(by):
        md.append(f"## {check} ({len(by[check])})\n")
        for m in by[check]:
            rest = {k: v for k, v in m.items() if k != "check"}
            md.append("- " + json.dumps(rest, ensure_ascii=False))
        md.append("")
    md.append(f"## open-markers ({len(reg['open_markers'])})\n")
    for o in reg["open_markers"]:
        md.append(f"- {o['at']} · **{o['marker']}** · {o['context']}")
    (OUT / "mechanical.md").write_text("\n".join(md) + "\n")
    print(f"{len(files)} ficheros, {len(mech)} entradas mecánicas, {len(reg['numbers'])} cifras, "
          f"{len(reg['open_markers'])} marcadores abiertos → {OUT.relative_to(ROOT)}")
    for check in sorted(by):
        print(f"  {check}: {len(by[check])}")


if __name__ == "__main__":
    sys.exit(main())
