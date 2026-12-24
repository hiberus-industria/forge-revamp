#!/usr/bin/env python3
"""Comportamientos de los harnesses que el diseño de la telemetría da por hechos.

Igual que suite.py: harnesses reales, con configuración aislada y sin cuentas, contra el modelo simulado.
El resultado se copia a docs/research/harness-probes.md.

  python3 tools/otlp-viability/behavior.py                  # todo lo instalado
  python3 tools/otlp-viability/behavior.py opencode-totals  # uno
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time

import suite as s


def check(name, ok, detail=""):
    print(f"  {'✅' if ok else '❌'} {name}" + (f" ({detail})" if detail else ""), flush=True)
    return ok


def spans(rx):
    val = lambda v: next(iter(v.values()), None)
    for line in open(rx.out, encoding="utf-8"):
        for r in json.loads(line)["body"].get("resourceSpans", []):
            for x in [x for sc in r["scopeSpans"] for x in sc["spans"]]:
                yield {"name": x["name"], "id": x["spanId"], "parent": x.get("parentSpanId"), "a": {a["key"]: val(a["value"]) for a in x.get("attributes", [])}}


def claude_sequence(rx):
    """`event.sequence`: de qué es el correlativo, y qué pasa con /clear y al reanudar."""
    c, sids = s.Claude("claude-sequence", rx), []
    for text in ("Responde solo: 1", "/clear", "Responde solo: 2", "/context"):
        c.p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n")
        c.p.stdin.flush()
        for line in c.p.stdout:
            d = json.loads(line)
            if d.get("session_id") and d["session_id"] not in sids:
                sids.append(d["session_id"])
            if d.get("type") == "result":
                break
    c.close()
    time.sleep(2)
    first = [a for _, _, a in rx.records()]
    home = os.path.join(s.ROOT, "claude-sequence")
    env = {**s.clean_env(), "ANTHROPIC_BASE_URL": s.MODEL, "ANTHROPIC_API_KEY": "claude-sequence", "CLAUDE_CONFIG_DIR": home + "/cfg", "DISABLE_AUTOUPDATER": "1"}
    s.run(["claude", "-p", "--resume", sids[-1], "--model", "haiku", "Responde solo: 3"], env, home)
    time.sleep(2)
    seq = lambda rows: [int(a["event.sequence"]) for a in rows]
    again = [a for _, _, a in rx.records()][len(first):]
    names = sorted({a["event.name"] for a in first})
    count = lambda name: sum(a["event.name"] == name for a in first)
    return [check("un comando local envía user_prompt, pero no assistant_response", count("user_prompt") > count("assistant_response") == count("api_request") == 2),
            check("lo llevan todos los eventos, no solo api_request", seq(first) == list(range(len(first))) and len(names) > 1, ", ".join(names)),
            check("/clear abre otra sesión y sigue la cuenta", len({a["session.id"] for a in first}) == 2),
            check("reanudar en otro proceso la empieza en 0, con la misma sesión", seq(again) == list(range(len(again))) and {a["session.id"] for a in again} == {sids[-1]})]


def opencode_restart(rx):
    """`service set env` y `unset env` paran el servicio; `session.active` dice si está respondiendo."""
    o = s.Opencode("opencode-restart", rx)
    key, status = "OTEL_EXPORTER_OTLP_ENDPOINT", lambda: o.oc("service", "status").stdout.strip()
    active = lambda: json.loads(o.oc("api", "session.active").stdout)["data"]
    out = [check("get env da el valor sin parar el servicio", o.oc("service", "get", "env", key).stdout.strip() == rx.url and status().startswith("http")),
           check("libre: session.active, vacío", active() == {})]
    res = {}
    t = threading.Thread(target=lambda: res.update(code=o.oc("run", "-m", "mock/m", "--title", "x", "Responde solo: LARGO").returncode))
    t.start()
    time.sleep(6)
    out.append(check("respondiendo: session.active trae la sesión", len(active()) == 1))
    o.oc("service", "set", "env", key, rx.url)
    out.append(check("set env con el mismo valor para el servicio", status() == "stopped"))
    t.join()
    out.append(check("y corta la respuesta en curso", res["code"] != 0))
    o.oc("service", "start")
    o.oc("service", "unset", "env", "OTEL_EXPORTER_OTLP_HEADERS")
    out.append(check("unset env también lo para", status() == "stopped"))
    o.close()
    return out


def opencode_totals(rx):
    """Compactación = total de la sesión − lo ya contado. Con y sin compactar, dos veces, a mano y automática."""
    o, out = s.Opencode("opencode-totals", rx), []
    data = lambda r: (lambda d: d.get("data") or d)(json.loads(r.stdout))
    o.oc("run", "-m", "mock/m", "--title", "uno", "Responde solo: 1")
    sid = next(x["id"] for x in data(o.oc("api", "session.list")) if x.get("title") == "uno")

    def state():
        time.sleep(6)
        al = list(spans(rx))
        comp = [x for x in al if x["name"] == "SessionCompaction.compact"]
        real = [x for x in comp if any(k["parent"] == x["id"] and k["name"] == "LLM.compile" for k in al)]
        got = sum(int(x["a"]["gen_ai.usage.input_tokens"]) for x in al if x["name"] == "SessionStep.attempt" and "gen_ai.usage.input_tokens" in x["a"])
        t = data(o.oc("api", "session.get", "--param", f"sessionID={sid}"))["tokens"]  # su entrada va sin la caché
        return len(comp), len(real), t["input"] + t["cache"]["read"] + t["cache"]["write"] - got

    n, real, rest = state()
    created = data(o.oc("api", "session.get", "--param", f"sessionID={sid}"))["time"]["created"]
    out.append(check("session.get da la hora de creación", abs(time.time() - created / 1000) < 60))
    out.append(check("SessionCompaction.compact sale en un mensaje sin compactar, sin LLM.compile dentro", n == 1 and real == 0 and rest == 0))
    before = 0
    for i in (1, 2):
        done = len(s.served("opencode-totals"))
        o.oc("api", "session.compact", "--param", f"sessionID={sid}", "-d", "{}")
        o.oc("api", "POST", f"/api/experimental/session/{sid}/wait")
        _, real, rest = state()
        spent = sum(c[0] for c in s.served("opencode-totals")[done:])
        out.append(check(f"compactación {i}: lleva LLM.compile dentro, y total − llamadas − compactaciones anteriores = su gasto", real == i and rest - before == spent > 0, f"{rest - before}"))
        before = rest
        o.oc("run", "-m", "mock/m", "-s", sid, f"Responde solo: {i + 1}")
    o.close()
    return out


def opencode_window(rx):
    """El servicio lo arranca una ventana. ¿Sigue en marcha al cerrarla? De eso depende que llegue lo de `opencode run`,
    que con él parado va por su cuenta y no lee su configuración."""
    import pty  # Linux o macOS
    o = s.Opencode("opencode-window", rx)
    status = lambda: o.oc("service", "status").stdout.strip()
    used = lambda: sum(s.Opencode.usage(n, a) is not None for _, n, a in rx.records())
    run = lambda n: (o.oc("run", "-m", "mock/m", "--title", "x", f"Responde solo: {n}"), time.sleep(8))
    o.oc("service", "stop")
    run(1)
    out = [check("con el servicio parado, el uso de opencode run no llega, y no lo arranca", used() == 0 and status() == "stopped")]
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(o.home)
        os.execve(shutil.which("opencode"), ["opencode"], {**o.env, "TERM": "xterm-256color"})

    def drain():
        try:
            while os.read(fd, 65536):
                pass
        except OSError:
            pass
    threading.Thread(target=drain, daemon=True).start()
    for _ in range(60):
        if status().startswith("http"):
            break
        time.sleep(.5)
    out.append(check("una ventana lo arranca", status().startswith("http")))
    time.sleep(3)
    os.kill(pid, signal.SIGHUP)  # cerrar el terminal
    os.waitpid(pid, 0)
    os.close(fd)
    minutes = int(os.environ.get("OPENCODE_WINDOW_MINUTES", "2"))
    alive = 0
    for _ in range(minutes):
        time.sleep(60)
        alive += status().startswith("http")
    out.append(check("al cerrarla sigue en marcha", alive == minutes, f"{minutes} min después"))
    run(2)
    out.append(check("y el uso de opencode run llega", used() > 0))
    o.close()
    return out


CASES = {"claude-sequence": claude_sequence, "opencode-restart": opencode_restart, "opencode-totals": opencode_totals, "opencode-window": opencode_window}


def main(argv):
    subprocess.run(["go", "build", "-o", s.RX, "."], cwd=os.path.join(s.HERE, "rx"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)
    model = subprocess.Popen([sys.executable, os.path.join(s.HERE, "model.py"), s.MODEL.rsplit(":", 1)[1], s.CALLS])
    ok = []
    try:
        for name, case in CASES.items():
            tool = name.split("-")[0]
            if (argv and name not in argv) or not shutil.which(tool):
                continue
            print(f"\n## {name} · {s.OS} · {s.run([tool, '--version']).stdout.strip().splitlines()[0]}", flush=True)
            rx = s.Receiver(name, "own")
            time.sleep(1)
            try:
                ok += case(rx)
            except Exception as e:  # un caso roto no para los demás
                ok.append(check("escenario ejecutado", False, repr(e)))
            finally:
                rx.close()
    finally:
        model.terminate()
        shutil.rmtree(s.ROOT, ignore_errors=True)
    return 0 if ok and all(ok) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
