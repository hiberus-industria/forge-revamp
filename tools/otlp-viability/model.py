"""Modelo simulado para probar los harnesses sin cuentas ni coste: APIs de Anthropic (Messages) y OpenAI
(Chat Completions y Responses) en streaming. Cada llamada declara tokens distintos, con lectura y escritura de
caché (total = nuevos + leídos + escritos), y queda anotada con ellos: es la verdad con la que se compara lo que
llega por OpenTelemetry. La clave de API identifica el caso.

Lo que hace lo mandan palabras del último mensaje de la persona:
  HERRAMIENTA   pide el shell una vez y después contesta; HERRAMIENTA=3, tres veces seguidas
                (con DORMIR, `sleep 20`; con CARPETA, `cd sub`)
  LENTO         pide tres veces un comando que tarda 4 s: una sesión larga con varias llamadas
  SUBAGENTE     lanza un subagente (con WORKTREE, en el suyo, si la herramienta sabe; con ANIDADO, que lanza otro) y después contesta
  TOKENS=95000  la entrada total que declara, para provocar la compactación automática
  ERR500 ERR429 falla siempre; ERR500x2, dos veces, y después contesta
  LARGO         tarda 12 s en empezar a contestar; GOTEO, se queda 12 s a media respuesta
  RESUMENLENTO  en cualquier mensaje de la sesión: su resumen tarda 8 s; con RESUMENERR500 falla siempre, y
                con RESUMENROTO contesta sin la plantilla: gasta, pero no vale
  CREDITOS      en cualquier mensaje de la sesión: dice los créditos de cada llamada, como la API de Copilot
Una petición de resumen (compactación) recibe uno con la plantilla que espera cada herramienta.

  model.py <puerto> <fichero de llamadas>
"""
import http.server
import itertools
import json
import re
import sys
import threading
import time

COUNT, LOCK, FAILS, ASKED = itertools.count(1), threading.Lock(), {}, {}
SUMMARY = ("<analysis>TEXTO-CENTINELA-ANALISIS</analysis>\n<summary>\n## Objective\n- TEXTO-CENTINELA-RESUMEN\n\n## Decisions\n- (none)\n\n## Work State\n### Completed\n- (none)\n"
           "### Active\n- (none)\n### Blocked\n- (none)\n\n## Next Move\n1. (none)\n\n## Relevant Files\n(none)\n\n## Important Context\n- (none)\n</summary>")
SUMMARY_ASK = ("create a detailed summary", "CONTEXT CHECKPOINT COMPACTION", "MUST summarize the conversation", "Update the existing checkpoint", "detailed summary of the conversation",
               "summary of our conversation", "handoff summary", "conversation history summary", "create a comprehensive", "CRITICAL: Respond with TEXT ONLY")
SHELL = ("Bash", "bash", "shell", "exec_command", "shell_command", "local_shell", "powershell")
AGENT = ("Agent", "Task", "task", "subagent", "spawn_agent", "agent")

KEYWORD = re.compile(r"HERRAMIENTA|LENTO|SUBAGENTE|TOKENS=|ERR\d|LARGO|GOTEO|SUBTAREA|Responde")


def last_ask(content):
    """El último bloque de texto que pide algo: algunas herramientas juntan en un mensaje lo cancelado y lo nuevo."""
    blocks = [content] if isinstance(content, str) else [b.get("text") or "" for b in content or [] if isinstance(b, dict) and b.get("type") in ("text", "input_text")]
    return next((t for t in reversed(blocks) if any(a in t for a in SUMMARY_ASK) or KEYWORD.search(t)), "")


def last_user(req):
    """(texto del último mensaje de usuario, resultados de herramienta que van detrás)"""
    msgs, text, tools = req.get("messages") or req.get("input") or [], "", 0
    if isinstance(msgs, str):
        return msgs, 0
    for m in msgs:
        kind, content = m.get("type"), m.get("content")
        ask = last_ask(content) if m.get("role") == "user" else ""
        if ask:
            text, tools = ask, 0
        elif m.get("role") == "tool" or kind in ("function_call_output", "custom_tool_call_output") or (isinstance(content, list) and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content)):
            tools += 1
    return text, tools


def ask_id(text):
    """La petición sin lo que la herramienta le ponga alrededor (tras compactar, la mete dentro de otro texto)."""
    return (re.findall(r"Responde solo:[^\n\"<]*", text) or [text])[-1]


def tool_defs(req):
    for t in req.get("tools") or []:
        for x in t.get("tools") or [t]:  # Codex agrupa algunas en un `namespace`
            f = x.get("function") or x
            yield f.get("name"), f.get("parameters") or f.get("input_schema") or {}, t.get("name") if t.get("type") == "namespace" else None


def args_for(schema, values):
    """Rellena lo obligatorio del esquema de la herramienta, para que valga en cualquiera y en cualquier versión."""
    out, props = {}, schema.get("properties") or {}
    for k, p in props.items():
        if k in values:
            out[k] = values[k]
        elif k in (schema.get("required") or []):
            out[k] = p["enum"][0] if p.get("enum") else {"boolean": False, "integer": 1, "number": 1, "array": [], "object": {}}.get(p.get("type"), "TEXTO-CENTINELA-ARG")
    return out


def pick_tool(req, key, text, done):
    """(nombre, argumentos, namespace) o None. Una compactación a mitad borra los resultados: por eso hay tope por texto."""
    m, slow = re.search(r"HERRAMIENTA(?:=(\d))?", text), re.search(r"\bLENTO", text)
    times = 3 if slow else int(m[1] or 1) if m else 0
    if done < times and ASKED.get((key, ask_id(text)), 0) < times:
        for n, s, space in tool_defs(req):
            if n in SHELL:
                cmd = "sleep 4" if slow else "sleep 20" if "DORMIR" in text else "cd sub" if "CARPETA" in text else f"echo TEXTO-CENTINELA-SALIDA-{done}"
                v = {"command": cmd, "cmd": cmd, "description": "TEXTO-CENTINELA-DESCRIPCION"}
                ASKED[key, ask_id(text)] = ASKED.get((key, ask_id(text)), 0) + 1
                return n, args_for(s, v), space
    if "SUBAGENTE" in text and not done:
        for n, s, space in tool_defs(req):
            if n in AGENT:
                sub = f"Responde solo: SUBTAREA {'SUBAGENTE' if 'ANIDADO' in text else 'HERRAMIENTA'}{' CREDITOS' if 'CREDITOS' in text else ''} TEXTO-CENTINELA-SUBPREGUNTA"
                own = {"isolation": "worktree"} if "WORKTREE" in text else {}
                return n, args_for(s, {**own, "prompt": sub, "message": sub, "task": sub, "description": "TEXTO-CENTINELA-DESCRIPCION", "subagent_type": "general" if n in ("task", "subagent") else "general-purpose",
                                       "agent_type": "general-purpose" if n == "task" else "default", "agent": "general", "name": "centinela", "task_name": "centinela"}), space
    return None


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, code, body, kind="application/json", headers=None, drip=0):
        self.send_response(code)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command == "HEAD":
            return
        if drip:  # media respuesta, una pausa y el resto: para cancelar a mitad de la respuesta
            cut = body.rfind(b"data:", 0, len(body) * 2 // 3)
            self.wfile.write(body[:cut])
            self.wfile.flush()
            time.sleep(drip)
            body = body[cut:]
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200, b'{"object":"list","data":[{"id":"mock","object":"model"}],"models":[]}')

    def do_HEAD(self):
        self.reply(200, b"")

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length", 0)))
        req = json.loads(raw or b"{}") if self.headers.get("content-encoding") is None else {}
        api = next((k for k in ("/v1/messages", "/chat/completions", "/responses") if k in self.path), None)
        key = (self.headers.get("x-api-key") or self.headers.get("authorization") or "").replace("Bearer ", "")
        if "count_tokens" in self.path:
            return self.reply(200, b'{"input_tokens":10}')
        if not api:
            return self.reply(404, b"{}")
        text, done = last_user(req)
        summary = any(a in text for a in SUMMARY_ASK)
        with LOCK:
            i = next(COUNT)
        if not summary:
            if "LARGO" in text:
                time.sleep(12)
            if m := re.search(r"\bERR(\d{3})(?:x(\d))?", text):
                with LOCK:
                    n = FAILS[key, text] = FAILS.get((key, text), 0) + 1
                if not m[2] or n <= int(m[2]):
                    self.note(key, i, "error", int(m[1]))
                    err = {"type": "error", "error": {"type": {"500": "api_error", "429": "rate_limit_error"}.get(m[1], "invalid_request_error"), "message": "TEXTO-CENTINELA-ERROR", "code": m[1]}}
                    return self.reply(int(m[1]), json.dumps(err).encode(), headers={"request-id": f"req_probe{i:05d}", "x-request-id": f"req_probe{i:05d}", "retry-after": "1"})
        if summary and b"RESUMENLENTO" in raw:
            time.sleep(8)
        if summary and (m := re.search(rb"RESUMENERR(\d{3})", raw)):
            self.note(key, i, "error", int(m[1]))
            return self.reply(int(m[1]), b'{"error":{"type":"api_error","message":"TEXTO-CENTINELA-ERROR"}}')
        m = None if summary else re.search(r"TOKENS=(\d+)", text)
        total, out, model, rid = int(m[1]) if m else 1000 + i, 10 + i, req.get("model") or "mock", f"req_probe{i:05d}"
        read, write, think = 300 + i, 50 + i, 5
        call = None if summary else pick_tool(req, key, text, done)
        answer = "TEXTO-CENTINELA-RESPUESTA" if not summary or b"RESUMENROTO" in raw else SUMMARY
        nano = 54_000_000 + i if b"CREDITOS" in raw else None
        self.note(key, i, "summary" if summary else "tool" if call else "answer", 200, {"total": total, "read": read, "write": write, "out": out, "reasoning": think, "model": model, **({"nano": nano} if nano else {})})
        h = {"request-id": rid, "x-request-id": rid}
        cid = f"call_{rid}"
        drip = 12 if "GOTEO" in text and not summary else 0
        if api == "/v1/messages":
            usage = {"input_tokens": total - read - write, "output_tokens": out, "cache_creation_input_tokens": write, "cache_read_input_tokens": read,
                     "cache_creation": {"ephemeral_5m_input_tokens": write - 20, "ephemeral_1h_input_tokens": 20}, "service_tier": "standard"}
            msg = {"id": f"msg_{rid}", "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None}
            block = {"type": "tool_use", "id": f"toolu_{rid}", "name": call[0], "input": {}} if call else {"type": "text", "text": ""}
            delta = {"type": "input_json_delta", "partial_json": json.dumps(call[1])} if call else {"type": "text_delta", "text": answer}
            stop = "tool_use" if call else "end_turn"
            if not req.get("stream"):
                full = {**block, "input": call[1]} if call else {"type": "text", "text": answer}
                return self.reply(200, json.dumps({**msg, "content": [full], "stop_reason": stop, "usage": usage}).encode(), headers=h)
            ev = [("message_start", {"message": {**msg, "usage": {**usage, "output_tokens": 1}}}), ("content_block_start", {"index": 0, "content_block": block}),
                  ("content_block_delta", {"index": 0, "delta": delta}), ("content_block_stop", {"index": 0}),
                  ("message_delta", {"delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": out}}), ("message_stop", {})]
        elif api == "/responses":
            item = ({"id": f"fc_{rid}", "type": "function_call", "status": "completed", "call_id": cid, "name": call[0], "arguments": json.dumps(call[1]), **({"namespace": call[2]} if call[2] else {})} if call else
                    {"id": f"msg_{rid}", "type": "message", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": answer, "annotations": []}]})
            base = {"id": f"resp_{rid}", "object": "response", "model": model, "created_at": int(time.time())}
            usage = {"input_tokens": total, "input_tokens_details": {"cached_tokens": read, "cache_write_tokens": write}, "output_tokens": out, "output_tokens_details": {"reasoning_tokens": think}, "total_tokens": total + out}
            done_ = {**base, "status": "completed", "output": [item], "usage": usage}
            if not req.get("stream"):
                return self.reply(200, json.dumps(done_).encode(), headers=h)
            start = {**item, "status": "in_progress", **({"arguments": ""} if call else {"content": []})}
            mid = ([("response.function_call_arguments.done", {"output_index": 0, "item_id": item["id"], "arguments": item["arguments"]})] if call else
                   [("response.content_part.added", {"output_index": 0, "content_index": 0, "item_id": item["id"], "part": {"type": "output_text", "text": "", "annotations": []}}),
                    ("response.output_text.delta", {"output_index": 0, "content_index": 0, "item_id": item["id"], "delta": answer}),
                    ("response.output_text.done", {"output_index": 0, "content_index": 0, "item_id": item["id"], "text": answer})])
            ev = [("response.created", {"response": {**base, "status": "in_progress", "output": []}}), ("response.output_item.added", {"output_index": 0, "item": start}), *mid,
                  ("response.output_item.done", {"output_index": 0, "item": item}), ("response.completed", {"response": done_})]
        else:
            usage = {"prompt_tokens": total, "completion_tokens": out, "total_tokens": total + out, "prompt_tokens_details": {"cached_tokens": read, "cache_write_tokens": write},
                     "completion_tokens_details": {"reasoning_tokens": think}}
            cost = {"copilot_usage": {"total_nano_aiu": nano, "token_details": []}} if nano else {}
            base = {"id": rid, "object": "chat.completion.chunk", "created": 1, "model": model}
            tc = call and {"index": 0, "id": cid, "type": "function", "function": {"name": call[0], "arguments": json.dumps(call[1])}}
            message = {"role": "assistant", "content": None, "tool_calls": [tc]} if call else {"role": "assistant", "content": answer}
            stop = "tool_calls" if call else "stop"
            if not req.get("stream"):
                return self.reply(200, json.dumps({**base, "object": "chat.completion", "choices": [{"index": 0, "message": message, "finish_reason": stop}], "usage": usage, **cost}).encode(), headers=h)
            chunks = [{**base, "choices": [{"index": 0, "delta": message, "finish_reason": None}]}, {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": stop}]}, {**base, "choices": [], "usage": usage, **cost}]
            return self.reply(200, ("".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n").encode(), "text/event-stream", h, drip)
        self.reply(200, "".join(f"event: {t}\ndata: {json.dumps({'type': t, **d})}\n\n" for t, d in ev).encode(), "text/event-stream", h, drip)

    def note(self, key, i, what, code, usage=None):
        with LOCK, open(sys.argv[2], "a") as f:
            f.write(json.dumps({"key": key, "id": f"req_probe{i:05d}", "what": what, "code": code, **(usage or {})}) + "\n")


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):  # un cliente que se cierra no es un fallo de la prueba
        pass


if __name__ == "__main__":  # model.py <puerto> <fichero de llamadas>
    Server(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
