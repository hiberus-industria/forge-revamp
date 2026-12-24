#!/usr/bin/env python3
"""¿A quién hace caso cada harness si Forge no es el único que le dice adónde enviar su telemetría?

La política de la empresa y las variables de la persona, frente a la configuración que pone Forge. Harnesses
reales, sin cuentas, contra el modelo simulado. Escribe en /etc, así que solo se ejecuta como root en un
contenedor desechable con los harnesses instalados, como el del trabajo «configuration» de otlp-viability.yml:

  FORGE_POLICY=1 python3 tools/otlp-viability/policy.py                 # todo
  FORGE_POLICY=1 python3 tools/otlp-viability/policy.py codex-policy-off   # uno

El resultado se copia a docs/research/harness-probes.md.
"""
import http.server
import json
import os
import shutil
import subprocess
import sys
import threading
import time

import suite as s

FILES = {"claude": "/etc/claude-code/managed-settings.json", "claude.d": "/etc/claude-code/managed-settings.d/10-otel.json", "codex": "/etc/codex/managed_config.toml"}


class Sink:
    """Un destino de telemetría: apunta las rutas que le llegan."""

    def __init__(self):
        self.paths = paths = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                paths.append(self.path)
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *_):
                pass

        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.srv.server_port}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()


def claude_env(url):
    return {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_METRICS_EXPORTER": "none", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json", "OTEL_EXPORTER_OTLP_ENDPOINT": url}


def claude(name, settings, env=None, raw=None):
    home = os.path.join(s.ROOT, name)
    os.makedirs(home + "/cfg")
    with open(home + "/cfg/settings.json", "w") as f:
        f.write(raw or json.dumps(settings))
    e = {**s.clean_env(), "ANTHROPIC_BASE_URL": s.MODEL, "ANTHROPIC_API_KEY": name, "CLAUDE_CONFIG_DIR": home + "/cfg", "DISABLE_AUTOUPDATER": "1", **(env or {})}
    return s.run(["claude", "-p", "--model", "haiku", "Responde solo: 1"], e, home)


def codex_otel(url):
    return ('[otel]\nlog_user_prompt = false\nmetrics_exporter = "none"\ntool_result = { max_bytes = 0 }\n'
            + "".join(f'{k} = {{ otlp-http = {{ endpoint = "{url}/v1/{p}", protocol = "json" }} }}\n' for k, p in (("exporter", "logs"), ("trace_exporter", "traces"))))


def codex(name, otel, bom=""):
    home = os.path.join(s.ROOT, name)
    os.makedirs(home + "/w")
    with open(home + "/config.toml", "w", encoding="utf-8") as f:
        f.write(f'{bom}model = "mock"\nmodel_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "{s.MODEL}/v1"\nenv_key = "PROBE_KEY"\nwire_api = "responses"\n[analytics]\nenabled = false\n{otel}')
    return s.run(["codex", "exec", "--skip-git-repo-check", "Responde solo: 1"], {**s.clean_env(), "CODEX_HOME": home, "PROBE_KEY": name}, home + "/w")


def copilot(name, env):
    home = os.path.join(s.ROOT, name)
    os.makedirs(home + "/cfg")
    e = {**s.clean_env(), "COPILOT_HOME": home + "/cfg", "COPILOT_PROVIDER_BASE_URL": s.MODEL + "/v1", "COPILOT_PROVIDER_API_KEY": name, "COPILOT_MODEL": "gpt-5.4", "COPILOT_OFFLINE": "true", **env}
    return s.run(["copilot", "-p", "Responde solo: 1", "--allow-all-tools", "-s", "--no-auto-update"], e, home)


def opencode(name, service, env, start=True):
    home = os.path.join(s.ROOT, name)
    e = {**s.clean_env(), **{f"XDG_{k}_HOME": os.path.join(home, k.lower()) for k in ("CONFIG", "STATE", "DATA", "CACHE")}, "OPENCODE_DISABLE_AUTOUPDATE": "1", **env}
    os.makedirs(home + "/config/opencode")
    with open(home + "/config/opencode/opencode.json", "w") as f:
        json.dump({"provider": {"mock": {"npm": "@ai-sdk/openai-compatible", "name": "mock", "options": {"baseURL": s.MODEL + "/v1", "apiKey": name}, "models": {"m": {"name": "m", "limit": {"context": 100000, "output": 1000}}}}}}, f)
    if service:
        s.run(["opencode", "service", "set", "env", "OTEL_EXPORTER_OTLP_ENDPOINT", service], e, home)
    if start:
        s.run(["opencode", "service", "start"], e, home)
    r = s.run(["opencode", "run", "-m", "mock/m", "--title", "t", "Responde solo: 1"], e, home)
    time.sleep(6)
    s.run(["opencode", "service", "stop"], e, home)
    return r


def policy(tool, text):
    os.makedirs(os.path.dirname(FILES[tool]), exist_ok=True)
    with open(FILES[tool], "w") as f:
        f.write(text)


# Cada caso recibe el destino de Forge y el ajeno, y dice quién tiene que recibir algo.
def claude_policy_destination(name, forge, other):
    policy("claude", json.dumps({"env": claude_env(other.url)}))
    return claude(name, {"env": claude_env(forge.url)}), "other"


def claude_policy_directory(name, forge, other):
    policy("claude.d", json.dumps({"env": claude_env(other.url)}))
    return claude(name, {"env": claude_env(forge.url)}), "other"


def claude_policy_off(name, forge, _):
    policy("claude", json.dumps({"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "0"}}))
    return claude(name, {"env": claude_env(forge.url)}), ""


def claude_policy_silent(name, forge, _):
    policy("claude", json.dumps({"env": {"FOO": "1"}}))
    return claude(name, {"env": claude_env(forge.url)}), "forge"


def claude_shell_loses(name, forge, other):
    return claude(name, {"env": claude_env(forge.url)}, claude_env(other.url)), "forge"


def claude_signal_wins(name, forge, other):
    return claude(name, {"env": claude_env(forge.url)}, {"OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": other.url + "/v1/logs"}), "other"


def claude_trailing_comma(name, forge, _):
    return claude(name, None, raw=json.dumps({"env": claude_env(forge.url)})[:-1] + ",}"), ""


def claude_comment(name, forge, _):
    return claude(name, None, raw="// mío\n" + json.dumps({"env": claude_env(forge.url)})), ""


def codex_policy_destination(name, forge, other):
    policy("codex", codex_otel(other.url))
    return codex(name, codex_otel(forge.url)), "other"


def codex_policy_off(name, forge, _):
    policy("codex", '[otel]\nexporter = "none"\ntrace_exporter = "none"\n')
    return codex(name, codex_otel(forge.url)), ""


def codex_policy_silent(name, forge, _):
    policy("codex", 'approval_policy = "on-request"\n')
    return codex(name, codex_otel(forge.url)), "forge"


def codex_bom(name, forge, _):
    return codex(name, codex_otel(forge.url), bom="\ufeff"), "forge"


def copilot_two_destinations(name, _, other):
    """¿Envía a los dos, al fichero de Forge y a la variable estándar ajena?"""
    out = os.path.join(s.ROOT, name + ".jsonl")
    r = copilot(name, {"OTEL_EXPORTER_OTLP_ENDPOINT": other.url, "COPILOT_OTEL_FILE_EXPORTER_PATH": out})
    print("   fichero:", os.path.exists(out) and os.path.getsize(out))
    return r, ""


def copilot_other_destination(name, _, other):
    return copilot(name, {"OTEL_EXPORTER_OTLP_ENDPOINT": other.url}), "other"


def opencode_shell(name, _, other):
    return opencode(name, None, {"OTEL_EXPORTER_OTLP_ENDPOINT": other.url}), "other"


def opencode_both(name, forge, other):
    """El servicio, que es quien informa del uso, hace caso a su configuración; quien lo llama, a su entorno."""
    return opencode(name, forge.url, {"OTEL_EXPORTER_OTLP_ENDPOINT": other.url}), "forge other"


def opencode_run_without_service(name, forge, _):
    """Con el servicio parado, `opencode run` va por su cuenta y no lee la configuración del servicio."""
    return opencode(name, forge.url, {}, start=False), ""


CASES = {f.__name__.replace("_", "-"): f for f in (
    claude_policy_destination, claude_policy_directory, claude_policy_off, claude_policy_silent, claude_shell_loses, claude_signal_wins, claude_trailing_comma, claude_comment,
    codex_policy_destination, codex_policy_off, codex_policy_silent, codex_bom,
    copilot_two_destinations, copilot_other_destination, opencode_shell, opencode_both, opencode_run_without_service)}


def main(argv):
    if os.environ.get("FORGE_POLICY") != "1" or os.getuid() or not os.path.exists("/.dockerenv"):
        sys.exit("Escribe en /etc: solo como root en un contenedor desechable, con FORGE_POLICY=1.")
    model = subprocess.Popen([sys.executable, os.path.join(s.HERE, "model.py"), s.MODEL.rsplit(":", 1)[1], s.CALLS])
    time.sleep(1)
    bad = 0
    try:
        for name, case in CASES.items():
            tool = name.split("-")[0]
            if (argv and name not in argv) or not shutil.which(tool):
                continue
            forge, other = Sink(), Sink()
            r, want = case(name, forge, other)
            time.sleep(2)
            got = " ".join(k for k, x in (("forge", forge), ("other", other)) if x.paths)
            ok = got == want and s.served(name)
            bad += not ok
            print("✅" if ok else "❌", name, f"· recibe: {got or 'nadie'} · llamadas {len(s.served(name))}", "" if ok else f"· se esperaba: {want or 'nadie'} · {(r.stderr or r.stdout)[-300:]}", flush=True)
            for p in FILES.values():
                if os.path.exists(p):
                    os.remove(p)
    finally:
        model.terminate()
        shutil.rmtree(s.ROOT, ignore_errors=True)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
