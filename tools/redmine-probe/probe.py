#!/usr/bin/env python3
"""Sonda del comportamiento de una instancia de Redmine frente a lo que Forge da por hecho.

Comprueba, con la clave personal de quien la ejecuta, cada supuesto del adaptador
`server/src/integrations/redmine` y de 04-acl.md § Redmine (D52, D80, D87, D120, D146,
D148, D70): redirecciones, identidad, paginación, subproyectos, estados, miembros y
grupos, filtros de tareas y de horas, actividad predeterminada y, solo si se pide,
el ciclo de escritura de una entrada de horas (crear, leer, modificar y borrar).

Uso:
  python3 tools/redmine-probe/probe.py                       # pide URL y clave
  python3 tools/redmine-probe/probe.py --project mi-proyecto --project 456   # identificador de la URL o id
  python3 tools/redmine-probe/probe.py --write 4521          # + escritura en la tarea 4521
  python3 tools/redmine-probe/probe.py --out informe.md
  python3 tools/redmine-probe/probe.py --hierarchy                   # jerarquía con nombres (no va al repo)
  python3 tools/redmine-probe/probe.py --non-member mi-proyecto      # horas que ve quien no es miembro

La URL sale de --url, de FORGE_REDMINE_URL o se pregunta; la clave de REDMINE_API_KEY o
se pregunta sin eco. Sin --project analiza a fondo hasta 3 proyectos en los que la clave
tiene horas en los últimos 60 días. --non-member pide además la clave de otra persona que
no sea miembro de ese proyecto (REDMINE_NON_MEMBER_API_KEY) y solo compara lo que ven las dos.

Privacidad (D4) y repo público: no imprime nombres, emails, asuntos ni comentarios; solo
ids, contadores y formas. El informe final (tabla Markdown) no lleva la URL ni ids y se
copia a docs/research/redmine-probes.md.

Lectura por defecto: solo GET. --write crea UNA entrada de 0,25 h con el comentario
"[Forge] sonda" en la tarea indicada, la modifica y la borra; pide confirmación.
"""
import argparse
import datetime as dt
import getpass
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

PAGE = 100
DEEP_MAX = 3
OK, WARN, FAIL, INFO = "✅", "⚠️", "❌", "ℹ️"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


class Redmine:
    def __init__(self, base, key):
        self.base = base.rstrip("/")
        self.key = key
        self.calls = 0

    def req(self, method, path, query=None, body=None):
        """Devuelve (status, json|None, headers). No sigue redirecciones (Forge tampoco)."""
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(url, data=data, method=method)
        r.add_header("Accept", "application/json")
        r.add_header("X-Redmine-API-Key", self.key)
        r.add_header("User-Agent", "forge-redmine-probe")
        if data is not None:
            r.add_header("Content-Type", "application/json")
        self.calls += 1
        try:
            with OPENER.open(r, timeout=30) as res:
                raw = res.read()
                return res.status, (json.loads(raw) if raw.strip() else None), dict(res.headers)
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                parsed = json.loads(raw) if raw.strip() else None
            except ValueError:
                parsed = None
            return e.code, parsed, dict(e.headers)

    def get(self, path, query=None):
        return self.req("GET", path, query)

    def all(self, path, key, query=(), limit=PAGE):
        """Recorre un listado como el adaptador: offset += recibidos hasta total_count."""
        items, offset, pages, meta = [], 0, 0, {}
        while pages < 1000:
            st, body, _ = self.get(path, list(query) + [("offset", offset), ("limit", limit)])
            if st != 200:
                return st, items, meta
            rows = body.get(key, [])
            if pages == 0:
                meta = {"total_count": body.get("total_count"), "limit": body.get("limit")}
            items += rows
            offset += len(rows)
            pages += 1
            total = body.get("total_count", len(rows))
            if not rows or offset >= total:
                break
        meta["pages"] = pages
        return 200, items, meta


def window(from_, to):
    """Filtro de fechas en sintaxis de consulta de Redmine (el que usa Forge, D148)."""
    return [("set_filter", 1), ("f[]", "spent_on"), ("op[spent_on]", "><"),
            ("v[spent_on][]", from_.isoformat()), ("v[spent_on][]", to.isoformat())]


SHAPES = {}


def shape(name, rows):
    """Anota las claves (hasta dos niveles) y sus tipos, sin valores, para contrastar las fixtures."""
    acc = SHAPES.setdefault(name, {"n": 0, "keys": {}})
    for r in rows:
        acc["n"] += 1
        for k, v in r.items():
            paths = [(k, v)] + ([(f"{k}.{k2}", v2) for k2, v2 in v.items()] if isinstance(v, dict) else [])
            for path, val in paths:
                t = "null" if val is None else type(val).__name__
                acc["keys"].setdefault(path, {}).setdefault(t, 0)
                acc["keys"][path][t] += 1


def print_shapes():
    print("\n── Forma de las respuestas (claves y tipos, sin valores) " + "─" * 15)
    for name, acc in SHAPES.items():
        print(f"{name} ({acc['n']} elementos)")
        for path, types in sorted(acc["keys"].items()):
            ts = ", ".join(f"{t} {c}" for t, c in sorted(types.items()))
            print(f"    {path}: {ts}")


class Report:
    def __init__(self):
        self.rows = []

    def add(self, cid, mark, what, detail, ref=""):
        self.rows.append((cid, mark, what, detail, ref))
        print(f"{mark}  {cid}  {what}\n      {detail}")

    def section(self, title):
        print(f"\n── {title} " + "─" * max(0, 70 - len(title)))

    def markdown(self, today):
        out = ["| Id | Supuesto | Resultado | Detalle | Decisión | Fecha |", "|---|---|---|---|---|---|"]
        for cid, mark, what, detail, ref in self.rows:
            d = detail.replace("|", "\\|")
            out.append(f"| {cid} | {what} | {mark} | {d} | {ref} | {today} |")
        return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url")
    ap.add_argument("--project", action="append", default=[], help="id o identificador (el de la URL) de un proyecto a analizar a fondo (repetible)")
    ap.add_argument("--write", metavar="ISSUE_ID", help="prueba de escritura de horas en esa tarea")
    ap.add_argument("--day", help="día de la entrada de prueba (AAAA-MM-DD, por defecto hoy)")
    ap.add_argument("--out", help="guarda la tabla Markdown del informe en este fichero")
    ap.add_argument("--hierarchy", action="store_true",
                    help="solo la jerarquía de proyectos con nombres y campos personalizados (consola; no va al repo)")
    ap.add_argument("--non-member", metavar="PROJECT",
                    help="solo compara las horas de ese proyecto (id o identificador) con tu clave, de miembro, y con la de quien no lo es")
    a = ap.parse_args()

    url = a.url or os.environ.get("FORGE_REDMINE_URL") or input("URL de Redmine (https://…): ").strip()
    key = os.environ.get("REDMINE_API_KEY") or getpass.getpass("Clave de la API de Redmine (no se muestra): ").strip()
    if not url or not key:
        sys.exit("Faltan la URL o la clave.")
    rm, rep = Redmine(url, key), Report()
    today = dt.date.today()
    if a.hierarchy:
        return hierarchy(rm, today)
    if a.non_member:
        other = os.environ.get("REDMINE_NON_MEMBER_API_KEY") or getpass.getpass("Clave de quien no es miembro (no se muestra): ").strip()
        if not other:
            sys.exit("Falta la clave de quien no es miembro.")
        rep.section("Horas que ve quien no es miembro")
        non_member_hours(rm, Redmine(url, other), rep, a.non_member, today)
        return finish(rep, a, today)

    # ── Conexión e identidad ───────────────────────────────────────────────────────────────
    rep.section("Conexión e identidad")
    st, me, hdr = rm.get("/users/current.json")
    if st in (301, 302, 303, 307, 308):
        rep.add("R01", FAIL, "La URL base no redirige (Forge usa `redirect: error`)",
                f"HTTP {st} hacia otra URL: configura FORGE_REDMINE_URL con la URL final", "04 § Redmine")
        return finish(rep, a, today)
    if st in (401, 403):
        rep.add("R01", FAIL, "La clave es válida", f"HTTP {st}: clave rechazada", "D120")
        return finish(rep, a, today)
    rep.add("R01", OK if st == 200 else FAIL, "La URL base responde sin redirecciones", f"HTTP {st}", "04 § Redmine")
    if st != 200:
        return finish(rep, a, today)
    ctype = hdr.get("Content-Type", "")
    rep.add("R02", OK if "json" in ctype else WARN, "Las respuestas son JSON", f"Content-Type `{ctype.split(';')[0]}`", "")
    user = me["user"]
    shape("users/current", [user])
    my_id = user["id"]
    has_mail = bool(user.get("mail"))
    rep.add("R03", OK if has_mail else FAIL, "`/users/current.json` devuelve `mail` (se compara con el email de Keycloak)",
            "presente" if has_mail else "ausente: la cuenta oculta el email y Forge respondería 422", "D120")
    if user.get("admin"):
        rep.add("R04", WARN, "La clave de la sonda es de una persona sin privilegios",
                "la clave es de administrador: ve más que un miembro normal; repite con una clave normal", "D52")
    else:
        rep.add("R04", OK, "La clave de la sonda es de una persona sin privilegios", "no es administrador", "D52")

    # ── Proyectos y paginación ─────────────────────────────────────────────────────────────
    rep.section("Proyectos y paginación")
    st, projects, meta = rm.all("/projects.json", "projects")
    ids = [p["id"] for p in projects]
    shape("projects", projects)
    total = meta.get("total_count")
    good = st == 200 and len(ids) == len(set(ids)) and (total is None or total == len(ids))
    rep.add("R05", OK if good else FAIL, "La paginación (`offset`, `limit=100`, `total_count`) recorre todo sin duplicados",
            f"{len(ids)} proyectos en {meta.get('pages')} páginas; total_count={total}; limit devuelto={meta.get('limit')}", "04 § Paginación")
    if meta.get("limit") not in (None, PAGE):
        rep.add("R05b", WARN, "Redmine respeta `limit=100`",
                f"la instancia limita a {meta.get('limit')} por página (el recorrido sigue funcionando, con más peticiones)", "")
    p1 = rm.all("/projects.json", "projects", limit=1)[1] if len(ids) <= 30 else None
    if p1 is not None:
        rep.add("R05c", OK if [p["id"] for p in p1] == ids else FAIL, "Paginar de 1 en 1 da la misma lista",
                f"{len(p1)} frente a {len(ids)}", "")
    children = [p for p in projects if p.get("parent")]
    rep.add("R06", OK if not children else FAIL, "No hay subproyectos",
            f"{len(children)} de {len(ids)} proyectos tienen padre" + (": Forge los trata como independientes y `subproject_id=!*` oculta sus tareas en el padre" if children else ""), "D80")
    by_id = {p["id"]: p for p in projects}
    children_of = {}
    for p in children:
        children_of.setdefault(p["parent"]["id"], []).append(p["id"])

    def depth(p):
        d, seen = 0, set()
        while p.get("parent") and p["id"] not in seen:
            seen.add(p["id"])
            d += 1
            p = by_id.get(p["parent"]["id"], {})
        return d

    depths = {}
    for p in projects:
        depths[depth(p)] = depths.get(depth(p), 0) + 1
    invisible_parents = {p["parent"]["id"] for p in children if p["parent"]["id"] not in by_id}
    leaves = sum(1 for p in projects if p["id"] not in children_of)
    rep.add("R06b", INFO, "Forma de la jerarquía de proyectos",
            "profundidad: " + ", ".join(f"{d}: {n}" for d, n in sorted(depths.items()))
            + f"; con hijos: {len(children_of)}; hojas: {leaves}; padres que la clave no ve: {len(invisible_parents)}", "D80")
    by_status = {}
    for p in projects:
        by_status[p.get("status")] = by_status.get(p.get("status"), 0) + 1
    names = {1: "activo", 5: "cerrado", 9: "archivado", 10: "borrándose"}
    desc = ", ".join(f"{names.get(s, s)}: {n}" for s, n in sorted(by_status.items(), key=lambda x: str(x[0])))
    rep.add("R07", WARN if by_status.get(5) else INFO, "Estado de los proyectos visibles (Forge no lee el estado del proyecto)",
            desc + (". Hay proyectos cerrados: aparecen como candidatos y no admiten horas nuevas" if by_status.get(5) else ""), "D147")

    # ── Estados y actividades ──────────────────────────────────────────────────────────────
    rep.section("Estados y actividades")
    st, body, _ = rm.get("/issue_statuses.json")
    statuses = body.get("issue_statuses", []) if st == 200 else []
    shape("issue_statuses", statuses)
    closed_ids = {s["id"] for s in statuses if s.get("is_closed")}
    n_true = sum(1 for s in statuses if s.get("is_closed") is True)
    n_false = sum(1 for s in statuses if s.get("is_closed") is False)
    n_missing = sum(1 for s in statuses if "is_closed" not in s)
    rep.add("R08", OK if st == 200 and statuses and n_missing == 0 else FAIL,
            "`/issue_statuses.json` trae `is_closed` booleano en todos los estados (el traductor lo exige)",
            f"HTTP {st}; {len(statuses)} estados: true {n_true}, false {n_false}, sin la clave {n_missing}"
            + (": el traductor rechaza la respuesta y la sincronización de tareas falla" if n_missing else ""), "D146")
    st, body, _ = rm.get("/enumerations/time_entry_activities.json")
    acts = body.get("time_entry_activities", []) if st == 200 else []
    shape("time_entry_activities", acts)
    defaults = [x for x in acts if x.get("is_default") and x.get("active", True)]
    default_id = defaults[0]["id"] if len(defaults) == 1 else None
    rep.add("R09", OK if len(defaults) == 1 else FAIL, "Hay exactamente una actividad predeterminada activa (Forge no envía `activity_id`)",
            f"HTTP {st}; {len(acts)} actividades, {len(defaults)} predeterminada(s)", "D87")

    # ── Proyectos a fondo ──────────────────────────────────────────────────────────────────
    since = today - dt.timedelta(days=60)
    st, mine, _ = rm.all("/time_entries.json", "time_entries",
                         window(since, today) + [("f[]", "user_id"), ("op[user_id]", "="), ("v[user_id][]", "me")])
    other_users = {e["user"]["id"] for e in mine if e["user"]["id"] != my_id}
    out_window = [e for e in mine if not (since.isoformat() <= e["spent_on"] <= today.isoformat())]
    rep.section("Horas propias")
    rep.add("R10", OK if st == 200 and not other_users and not out_window else FAIL,
            "El filtro `f[]=user_id … v[user_id][]=me` + ventana de fechas solo devuelve horas propias en la ventana",
            f"HTTP {st}; {len(mine)} entradas en 60 días; de otras personas: {len(other_users)}; fuera de la ventana: {len(out_window)}", "D148")
    shape("time_entries (propias)", mine)
    _, loose, _ = rm.get("/time_entries.json", [("user_id", "me"), ("from", since.isoformat()), ("to", today.isoformat()), ("limit", 1)])
    rep.add("R11", INFO, "Los filtros sueltos (`user_id`, `from`, `to`) se ignoran (por eso Forge usa `f[]`)",
            f"con filtros sueltos: total_count={(loose or {}).get('total_count')} frente a {len(mine)} con `f[]`", "D148")

    by_ident = {p.get("identifier"): p["id"] for p in projects}
    deep = []
    for ref in a.project:
        pid = int(ref) if ref.isdigit() else by_ident.get(ref)
        if pid is None:
            rep.add("R12", WARN, "Proyecto pedido con --project", f"`{ref}` no está entre los proyectos visibles con esta clave", "")
        else:
            deep.append(pid)
    if not deep:
        count = {}
        for e in mine:
            count[e["project"]["id"]] = count.get(e["project"]["id"], 0) + 1
        deep = [pid for pid, _ in sorted(count.items(), key=lambda x: -x[1])[:DEEP_MAX]]
    if not deep:
        rep.add("R12", WARN, "Proyectos a fondo", "la clave no tiene horas en 60 días: pasa --project <id>", "")
    for n, pid in enumerate(deep, 1):
        tag = f"P{n}"
        p = by_id.get(pid, {})
        role = ("con hijos" if pid in children_of else "hoja") + (", con padre" if p.get("parent") else ", raíz")
        rep.section(f"Proyecto {tag} (id {pid}, {role}, solo en consola)")
        rep.add(f"{tag}-J", INFO, "Lugar en la jerarquía", role + f"; profundidad {depth(p)}", "D80")
        probe_project(rm, rep, tag, pid, my_id, closed_ids, default_id, today)

    # ── Subproyectos: lo que Forge lee de un proyecto con hijos ───────────────────────────
    parents = []
    for pid in deep:
        for cand in ([pid] if pid in children_of else []) + ([by_id[pid]["parent"]["id"]] if by_id.get(pid, {}).get("parent") else []):
            if cand in by_id and cand in children_of and cand not in parents:
                parents.append(cand)
    if not parents and children_of:
        parents = sorted(children_of, key=lambda x: -len(children_of[x]))[:1]
    for n, pid in enumerate(parents[:DEEP_MAX], 1):
        rep.section(f"Proyecto con hijos S{n} (id {pid}, {len(children_of[pid])} hijos visibles, solo en consola)")
        probe_parent(rm, rep, f"S{n}", pid, today)

    # ── Tareas inexistentes ────────────────────────────────────────────────────────────────
    rep.section("Tareas inexistentes")
    st, _, _ = rm.get("/issues/999999999.json")
    rep.add("R30", OK if st == 404 else FAIL, "Una tarea inexistente da 404 (Forge la marca borrada)", f"HTTP {st}", "D119")

    if a.write:
        write_cycle(rm, rep, a.write, a.day or today.isoformat(), my_id, default_id)
    print(f"\n{rm.calls} peticiones.")
    return finish(rep, a, today)


def probe_project(rm, rep, tag, pid, my_id, closed_ids, default_id, today):
    st, project, _ = rm.get(f"/projects/{pid}.json", [("include", "time_entry_activities")])
    if st != 200:
        rep.add(f"{tag}-A", FAIL, "El proyecto es legible con esta clave", f"HTTP {st}", "")
        return
    acts = project["project"].get("time_entry_activities")
    if acts is None:
        rep.add(f"{tag}-A", WARN, "La actividad predeterminada está habilitada en el proyecto",
                "Redmine no devuelve `time_entry_activities` (versión antigua): no se puede comprobar", "D87")
    else:
        enabled = {x["id"] for x in acts}
        rep.add(f"{tag}-A", OK if default_id in enabled else FAIL, "La actividad predeterminada está habilitada en el proyecto",
                f"{len(enabled)} actividades habilitadas; predeterminada {'sí' if default_id in enabled else 'NO'} incluida"
                + ("" if default_id in enabled else ": un POST sin `activity_id` fallaría"), "D87")

    st, members, _ = rm.all(f"/projects/{pid}/memberships.json", "memberships")
    shape("memberships", members)
    users = {m["user"]["id"] for m in members if "user" in m}
    groups = {m["group"]["id"] for m in members if "group" in m}
    rep.add(f"{tag}-M", OK if st == 200 and not groups else (WARN if st == 200 else FAIL),
            "Los miembros son usuarios (Forge descarta los grupos)",
            f"HTTP {st}; {len(users)} usuarios, {len(groups)} grupos" + (
                ": quien es miembro solo por un grupo no cuenta como miembro (elección de clave D52, personas del proyecto)" if groups else ""), "D52")
    rep.add(f"{tag}-M2", OK if my_id in users else WARN, "Quien ejecuta la sonda figura como miembro directo",
            "sí" if my_id in users else "no (puede serlo por un grupo)", "D52")

    st, issues, meta = rm.all("/issues.json", "issues",
                              [("project_id", pid), ("subproject_id", "!*"), ("status_id", "*"), ("sort", "id")])
    foreign = [i for i in issues if i["project"]["id"] != pid]
    rep.add(f"{tag}-T", OK if st == 200 and not foreign else FAIL,
            "`issues.json?project_id&subproject_id=!*&status_id=*` solo trae tareas del proyecto",
            f"HTTP {st}; {len(issues)} tareas (total_count={meta.get('total_count')}); de otros proyectos: {len(foreign)}", "D80")
    shape("issues", issues)
    _, op, _ = rm.get("/issues.json", [("project_id", pid), ("subproject_id", "!*"), ("status_id", "open"), ("limit", 1)])
    _, cl, _ = rm.get("/issues.json", [("project_id", pid), ("subproject_id", "!*"), ("status_id", "closed"), ("limit", 1)])
    n_open, n_closed = (op or {}).get("total_count"), (cl or {}).get("total_count")
    strict = [("project_id", pid), ("set_filter", 1), ("f[]", "subproject_id"), ("op[subproject_id]", "!*"), ("f[]", "status_id")]
    _, fa, _ = rm.get("/issues.json", strict + [("op[status_id]", "*"), ("limit", 1)])
    _, fc, _ = rm.get("/issues.json", strict + [("op[status_id]", "c"), ("limit", 1)])
    f_all, f_closed = (fa or {}).get("total_count"), (fc or {}).get("total_count")
    got_closed = sum(1 for i in issues if i["status"].get("is_closed", i["status"]["id"] in closed_ids))
    loose_ignored = n_open == n_closed == len(issues)
    rep.add(f"{tag}-T2", OK if f_all == len(issues) and f_closed == got_closed else FAIL,
            "Forge recibe todas las tareas, abiertas y cerradas (comparado con la sintaxis `f[]`)",
            f"Forge recibe {len(issues)} ({got_closed} cerradas); con `f[]`: {f_all} ({f_closed} cerradas); "
            f"`status_id` suelto {'ignorado' if loose_ignored else 'respetado'} (open {n_open}, closed {n_closed})", "D67")
    no_flag = [i for i in issues if "is_closed" not in i.get("status", {})]
    mismatch = [i for i in issues if "is_closed" in i["status"] and i["status"]["is_closed"] != (i["status"]["id"] in closed_ids)]
    rep.add(f"{tag}-T3", OK if not mismatch else FAIL, "`status.is_closed` coincide con `/issue_statuses.json`",
            f"sin `is_closed`: {len(no_flag)} (Redmine < 5.1 → se usa la lista de estados); discrepancias: {len(mismatch)}", "D146")
    to_group = [i for i in issues if i.get("assigned_to") and (i["assigned_to"]["id"] in groups or i["assigned_to"]["id"] not in users)]
    rep.add(f"{tag}-T4", OK if not to_group else WARN, "Las tareas se asignan a personas miembro",
            f"{len(to_group)} tareas asignadas a un grupo o a alguien que no es miembro directo (Forge lo guarda como usuario)", "")
    with_est = sum(1 for i in issues if i.get("estimated_hours") is not None)
    rep.add(f"{tag}-T5", INFO, "Tareas con horas estimadas", f"{with_est} de {len(issues)}", "D90")
    st_one, one, _ = (rm.get(f"/issues/{issues[0]['id']}.json") if issues else (None, None, None))
    if issues:
        rep.add(f"{tag}-T6", OK if st_one == 200 and one["issue"]["project"]["id"] == pid else FAIL,
                "`/issues/{id}.json` es legible", f"HTTP {st_one}", "D119")

    first = today.replace(day=1)
    prev = (first - dt.timedelta(days=1)).replace(day=1)
    st, entries, meta = rm.all("/time_entries.json", "time_entries", [("project_id", pid)] + window(prev, today))
    shape("time_entries (proyecto)", entries)
    foreign = [e for e in entries if e["project"]["id"] != pid]
    outside = [e for e in entries if not (prev.isoformat() <= e["spent_on"] <= today.isoformat())]
    people = {e["user"]["id"] for e in entries}
    rep.add(f"{tag}-H", OK if st == 200 and not foreign and not outside else FAIL,
            "Horas del proyecto (mes actual y anterior): `project_id` y la ventana `f[]=spent_on` se respetan",
            f"HTTP {st}; {len(entries)} entradas; de otros proyectos: {len(foreign)}; fuera de la ventana: {len(outside)}", "D146, D148")
    only_me = people <= {my_id}
    if not entries:
        rep.add(f"{tag}-H2", INFO, "La clave de un miembro ve las horas de todo el proyecto",
                "sin horas en la ventana: no se puede comprobar", "D52")
    else:
        rep.add(f"{tag}-H2", OK if not only_me or len(users) <= 1 else WARN,
                "La clave de un miembro ve las horas de todo el proyecto",
                  f"{len(people)} personas distintas con horas; {len(users)} miembros" + (
                    ": solo se ven las propias, revisa el permiso «Ver tiempo dedicado» del rol" if only_me and len(users) > 1 else ""), "D52")
    no_issue = sum(1 for e in entries if not e.get("issue"))
    odd = sum(1 for e in entries if round(e["hours"], 2) != e["hours"])
    rep.add(f"{tag}-H3", INFO, "Forma de las horas",
            f"sin tarea: {no_issue} de {len(entries)}; con más de 2 decimales: {odd} (Forge redondea a 2)", "")
    _, loose, _ = rm.get("/time_entries.json", [("project_id", pid), ("from", today.isoformat()), ("to", today.isoformat()), ("limit", 1)])
    _, strict, _ = rm.get("/time_entries.json", [("project_id", pid)] + window(today, today) + [("limit", 1)])
    rep.add(f"{tag}-H4", INFO, "`from`/`to` sueltos frente a `f[]=spent_on` (solo hoy)",
            f"sueltos: total_count={(loose or {}).get('total_count')}; f[]: total_count={(strict or {}).get('total_count')}", "D148")


def probe_parent(rm, rep, tag, pid, today):
    """Con las consultas de Forge, ¿un proyecto con hijos trae tareas u horas de sus hijos?"""
    st, issues, _ = rm.all("/issues.json", "issues",
                           [("project_id", pid), ("subproject_id", "!*"), ("status_id", "*"), ("sort", "id")])
    foreign = sum(1 for i in issues if i["project"]["id"] != pid)
    _, strict, _ = rm.get("/issues.json", [("project_id", pid), ("set_filter", 1), ("f[]", "subproject_id"),
                                           ("op[subproject_id]", "!*"), ("f[]", "status_id"), ("op[status_id]", "*"), ("limit", 1)])
    _, every, _ = rm.get("/issues.json", [("project_id", pid), ("set_filter", 1), ("f[]", "status_id"), ("op[status_id]", "*"), ("limit", 1)])
    rep.add(f"{tag}-T", OK if st == 200 and foreign == 0 else FAIL,
            "Con `subproject_id=!*` suelto (lo que usaba Forge hasta el 2026-12-14) las tareas son solo del proyecto",
            f"HTTP {st}; {len(issues)} tareas, {foreign} de subproyectos; con `f[]` sin hijos: {(strict or {}).get('total_count')}; "
            f"con hijos: {(every or {}).get('total_count')}", "D80")
    first = today.replace(day=1)
    prev = (first - dt.timedelta(days=1)).replace(day=1)
    st, entries, _ = rm.all("/time_entries.json", "time_entries", [("project_id", pid)] + window(prev, today))
    foreign = sum(1 for e in entries if e["project"]["id"] != pid)
    rep.add(f"{tag}-H", OK if st == 200 and foreign == 0 else FAIL,
            "Sin filtro de subproyectos (lo que usaba Forge hasta el 2026-12-14) las horas son solo del proyecto",
            f"HTTP {st}; {len(entries)} entradas, {foreign} de subproyectos", "D52, D80")
    strict = [("project_id", pid)] + window(prev, today) + [("f[]", "subproject_id"), ("op[subproject_id]", "!*")]
    st, own, _ = rm.all("/time_entries.json", "time_entries", strict)
    foreign_strict = sum(1 for e in own if e["project"]["id"] != pid)
    rep.add(f"{tag}-H2", OK if st == 200 and foreign_strict == 0 else FAIL,
            "Con `f[]=subproject_id op=!*` (lo que usa Forge) las horas son solo del proyecto",
            f"HTTP {st}; {len(own)} entradas, {foreign_strict} de subproyectos", "D52, D80")


def non_member_hours(rm, other, rep, ref, today):
    """Las horas de un proyecto, pedidas como Forge, con la clave de un miembro y con la de quien no lo es."""
    st, project, _ = rm.get(f"/projects/{urllib.parse.quote(ref, safe='')}.json")
    if st != 200:
        rep.add("N1", FAIL, "El proyecto es legible con la clave del miembro", f"HTTP {st}", "D52")
        return
    pid = project["project"]["id"]
    st, members, _ = rm.all(f"/projects/{pid}/memberships.json", "memberships")
    users = {m["user"]["id"] for m in members if "user" in m}
    who = [k.get("/users/current.json") for k in (rm, other)]
    if st != 200 or any(s != 200 for s, _, _ in who):
        rep.add("N1", FAIL, "Las dos claves valen y se leen los miembros",
                f"miembros: HTTP {st}; claves: HTTP {', '.join(str(s) for s, _, _ in who)}", "D52")
        return
    mine, theirs = (body["user"] for _, body, _ in who)
    fits = mine["id"] in users and theirs["id"] not in users and not theirs.get("admin")
    rep.add("N1", OK if fits else FAIL, "Una clave es de un miembro y la otra de quien no lo es (ni es administrador)",
            f"la primera {'es' if mine['id'] in users else 'NO es'} de un miembro; la segunda "
            f"{'es de un miembro' if theirs['id'] in users else 'no lo es'}{' y es de administrador' if theirs.get('admin') else ''}", "D52")
    if not fits:
        return
    prev = (today.replace(day=1) - dt.timedelta(days=1)).replace(day=1)
    query = [("project_id", pid)] + window(prev, today) + [("f[]", "subproject_id"), ("op[subproject_id]", "!*")]
    st, full, _ = rm.all("/time_entries.json", "time_entries", query)
    st_other, seen, _ = other.all("/time_entries.json", "time_entries", query)
    if st != 200:
        rep.add("N2", FAIL, "El miembro lee las horas del proyecto", f"HTTP {st}", "D52")
        return
    if st_other in (403, 404):
        rep.add("N2", INFO, "Qué horas devuelve la clave de quien no es miembro",
                f"HTTP {st_other}: no las lee, y Forge prueba la siguiente clave", "D52")
        return
    if st_other != 200 or not full:
        rep.add("N2", WARN, "Qué horas devuelve la clave de quien no es miembro",
                f"HTTP {st_other}; el miembro ve {len(full)} entradas: no se puede comparar", "D52")
        return
    ids = {e["id"] for e in seen}
    missing = [e for e in full if e["id"] not in ids]
    rep.add("N2", INFO, "Qué horas devuelve la clave de quien no es miembro",
            f"HTTP 200; ve {len(full) - len(missing)} de las {len(full)} entradas que ve el miembro "
            f"({len({e['user']['id'] for e in seen})} de {len({e['user']['id'] for e in full})} personas)"
            + (": incompletas, no puede dar ninguna por borrada" if missing else ": las mismas en este proyecto"), "D52")


def te_field_values(entries):
    """Campo personalizado de las horas → {valor: veces} ('(vacío)' si no tiene valor)."""
    out = {}
    for e in entries:
        for f in e.get("custom_fields", []):
            v = f.get("value")
            v = ", ".join(map(str, v)) if isinstance(v, list) else v
            key = str(v) if v not in (None, "") else "(vacío)"
            out.setdefault(f.get("name"), {}).setdefault(key, 0)
            out[f.get("name")][key] += 1
    return out


def hierarchy(rm, today):
    """Qué son los proyectos padre: nombres, identificadores, estados, campos personalizados y
    dónde están las tareas y las horas. Lleva nombres de proyectos y valores de campos: es para
    decidir en la conversación, no se copia al repo (público)."""
    print("⚠️  Esta salida lleva nombres de proyectos y valores de campos personalizados: no la pegues en el repo.\n")
    st, projects, _ = rm.all("/projects.json", "projects")
    if st != 200:
        sys.exit(f"/projects.json: HTTP {st}")
    by_id = {p["id"]: p for p in projects}
    kids = {}
    for p in projects:
        if p.get("parent"):
            kids.setdefault(p["parent"]["id"], []).append(p)
    names = {1: "activo", 5: "cerrado", 9: "archivado"}
    since = today - dt.timedelta(days=60)
    no_sub = [("f[]", "subproject_id"), ("op[subproject_id]", "!*")]

    def count(path, query):
        _, body, _ = rm.get(path, list(query) + [("limit", 1)])
        return (body or {}).get("total_count")

    def activity(pid):
        own_i = count("/issues.json", [("project_id", pid), ("set_filter", 1), ("f[]", "status_id"), ("op[status_id]", "*")] + no_sub)
        own_h = count("/time_entries.json", [("project_id", pid)] + window(since, today) + no_sub)
        all_h = count("/time_entries.json", [("project_id", pid)] + window(since, today))
        return own_i, own_h, all_h

    print("── Raíces (proyectos sin padre) " + "─" * 40)
    for r in sorted((p for p in projects if not p.get("parent")), key=lambda p: -len(kids.get(p["id"], []))):
        ch = kids.get(r["id"], [])
        own_i, own_h, all_h = activity(r["id"])
        act = sum(1 for c in ch if c.get("status") == 1)
        print(f"{r['name']}  [{r['identifier']}]  {names.get(r.get('status'), r.get('status'))}")
        print(f"    hijos: {len(ch)} ({act} activos, {len(ch) - act} cerrados); tareas propias: {own_i}; "
              f"horas 60 días propias: {own_h}, con hijos: {all_h}")
        if ch:
            prefixes = {}
            for c in ch:
                prefixes.setdefault(c["identifier"].split("-")[0], []).append(c)
            print(f"    prefijos de identificador de los hijos: {len(prefixes)} distintos")
            for c in sorted(ch, key=lambda c: c["identifier"]):
                print(f"      - {c['name']}  [{c['identifier']}]  {names.get(c.get('status'), c.get('status'))}")

    print("\n── Campos personalizados de los proyectos " + "─" * 30)
    fields = {}
    for p in projects:
        for f in p.get("custom_fields", []):
            v = f.get("value")
            vals = v if isinstance(v, list) else [v]
            d = fields.setdefault(f.get("name"), {"filled": 0, "values": {}})
            vals = [x for x in vals if x not in (None, "")]
            if vals:
                d["filled"] += 1
            for x in vals:
                d["values"][str(x)] = d["values"].get(str(x), 0) + 1
    if not fields:
        print("(ninguno visible)")
    for name, d in fields.items():
        print(f"{name}: relleno en {d['filled']} de {len(projects)} proyectos; {len(d['values'])} valores distintos")
        for v, n in sorted(d["values"].items(), key=lambda x: -x[1])[:40]:
            print(f"    {n:>3} × {v}")

    print("\n── Campos personalizados de tareas y horas (solo nombres) " + "─" * 14)
    _, mine, _ = rm.get("/time_entries.json", window(since, today)
                        + [("f[]", "user_id"), ("op[user_id]", "="), ("v[user_id][]", "me"), ("limit", 100)])
    te = {f.get("name") for e in (mine or {}).get("time_entries", []) for f in e.get("custom_fields", [])}
    dist = te_field_values((mine or {}).get("time_entries", []))
    issue_ids = {e["issue"]["id"] for e in (mine or {}).get("time_entries", []) if e.get("issue")}
    iss = set()
    for iid in list(issue_ids)[:20]:
        _, body, _ = rm.get(f"/issues/{iid}.json")
        iss |= {f.get("name") for f in (body or {}).get("issue", {}).get("custom_fields", [])}
    print(f"horas: {sorted(te) or '(ninguno)'}")
    print(f"tareas: {sorted(iss) or '(ninguno)'}")
    print("\nValores de los campos de tus horas (60 días), por campo:")
    for name, vals in dist.items():
        print(f"  {name}: " + ", ".join(f"{v} × {n}" for v, n in sorted(vals.items(), key=lambda x: -x[1])))
    print(f"\n{rm.calls} peticiones.")
    return 0


def write_cycle(rm, rep, issue_id, day, my_id, default_id):
    rep.section("Escritura (D70, D87)")
    print(f"Se va a crear UNA entrada de 0,25 h el {day} en la tarea {issue_id} con el comentario "
          "«[Forge] sonda», modificarla a 0,5 h y borrarla.")
    if input("Escribe «si» para continuar: ").strip().lower() not in ("si", "sí"):
        rep.add("W0", INFO, "Ciclo de escritura", "omitido por quien ejecuta", "")
        return
    st, body, _ = rm.req("POST", "/time_entries.json",
                         body={"time_entry": {"issue_id": int(issue_id), "spent_on": day, "hours": 0.25, "comments": "[Forge] sonda"}})
    if st != 201:
        errors = (body or {}).get("errors", [])
        rep.add("W1", FAIL, "`POST /time_entries.json` sin `activity_id` crea la entrada",
                f"HTTP {st}; errores: {errors}", "D87")
        return
    te = body["time_entry"]
    tid = te["id"]
    try:
        act = te.get("activity", {}).get("id")
        _, full, _ = rm.get(f"/time_entries/{tid}.json")
        created_fields = te_field_values([(full or {}).get("time_entry", te)])
        since = dt.date.fromisoformat(day) - dt.timedelta(days=60)
        _, mine, _ = rm.get("/time_entries.json", window(since, dt.date.fromisoformat(day))
                            + [("f[]", "user_id"), ("op[user_id]", "="), ("v[user_id][]", "me"), ("limit", 100)])
        usual = te_field_values([e for e in (mine or {}).get("time_entries", []) if e["id"] != tid])
        empty = [n for n, vals in created_fields.items() if "(vacío)" in vals]
        detail = "; ".join(
            f"{n}: Forge → {next(iter(vals))}, tus horas → "
            + ", ".join(f"{v} × {c}" for v, c in sorted(usual.get(n, {}).items(), key=lambda x: -x[1]))
            for n, vals in created_fields.items()) or "la entrada no trae campos personalizados"
        rep.add("W1b", WARN if empty else OK,
                "Sin enviar campos personalizados, la entrada queda como las que crea la persona a mano",
                detail + (". Campos vacíos: revisar si los informes de Redmine los usan" if empty else ""), "D87")
        rep.add("W1", OK if act == default_id else WARN, "`POST` sin `activity_id` crea la entrada con la actividad predeterminada",
                f"HTTP 201; actividad {'= predeterminada' if act == default_id else f'{act} ≠ predeterminada {default_id}'}", "D87")
        st, found, _ = rm.all("/time_entries.json", "time_entries",
                              window(dt.date.fromisoformat(day), dt.date.fromisoformat(day))
                              + [("f[]", "user_id"), ("op[user_id]", "="), ("v[user_id][]", "me"),
                                 ("f[]", "issue_id"), ("op[issue_id]", "="), ("v[issue_id][]", issue_id)])
        hit = [e for e in found if e["id"] == tid]
        others = [e for e in found if e.get("issue", {}).get("id") != int(issue_id)]
        rep.add("W2", OK if hit and hit[0].get("comments", "").startswith("[Forge]") and not others else FAIL,
                "La reconciliación encuentra la entrada (persona + día + tarea, comentario `[Forge]`)",
                f"HTTP {st}; {len(found)} entradas; la creada {'sí' if hit else 'NO'} aparece; de otras tareas: {len(others)}", "D70")
        st, _, _ = rm.req("PUT", f"/time_entries/{tid}.json", body={"time_entry": {"hours": 0.5}})
        _, after, _ = rm.get(f"/time_entries/{tid}.json")
        after = (after or {}).get("time_entry", {})
        rep.add("W3", OK if st in (200, 204) and after.get("hours") == 0.5 and after.get("activity", {}).get("id") == act else FAIL,
                "`PUT` sin actividad cambia las horas y conserva la actividad",
                f"HTTP {st}; horas {after.get('hours')}; actividad {'igual' if after.get('activity', {}).get('id') == act else 'cambiada'}", "04 § Redmine")
    finally:
        st, _, _ = rm.req("DELETE", f"/time_entries/{tid}.json")
        gone, _, _ = rm.get(f"/time_entries/{tid}.json")
        rep.add("W4", OK if st in (200, 204) and gone == 404 else FAIL, "`DELETE` borra la entrada",
                f"HTTP {st}; después GET → {gone}" + ("" if gone == 404 else f". BÓRRALA A MANO: entrada {tid}"), "D70")


def finish(rep, a, today):
    print_shapes()
    md = rep.markdown(today.isoformat())
    print("\n── Informe (para docs/research/redmine-probes.md) " + "─" * 22 + "\n")
    print(md)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(md + "\n")
        print(f"\nGuardado en {a.out}")
    fails = sum(1 for r in rep.rows if r[1] == FAIL)
    print(f"\n{fails} fallos, {sum(1 for r in rep.rows if r[1] == WARN)} avisos.")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
