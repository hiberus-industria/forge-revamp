"""Modelo simulado para probar los harnesses sin cuentas ni coste: APIs de Anthropic (Messages) y OpenAI
(Chat Completions y Responses) en streaming. Cada llamada tiene tokens distintos y queda anotada en CALLS:
es la verdad con la que se compara lo que llega por OpenTelemetry. La clave de API identifica el caso."""
import http.server
import itertools
import json
import os
import sys
import threading
import time

COUNT, LOCK = itertools.count(1), threading.Lock()


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, code, body, kind="application/json", headers=None):
        self.send_response(code)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        self.reply(200, b'{"object":"list","data":[{"id":"mock","object":"model"}],"models":[]}')

    def do_HEAD(self):
        self.reply(200, b"")

    def do_POST(self):
        size = int(self.headers.get("content-length", 0))
        req = json.loads(self.rfile.read(size) or b"{}") if self.headers.get("content-encoding") is None else {}
        api = next((k for k in ("/v1/messages", "/chat/completions", "/responses") if k in self.path), None)
        if "count_tokens" in self.path:
            return self.reply(200, b'{"input_tokens":10}')
        if not api:
            return self.reply(404, b"{}")
        if "LARGO" in json.dumps(req):  # mensaje largo: la herramienta empieza a enviar señales antes de tener los tokens
            time.sleep(12)
        i = next(COUNT)
        inp, out, model, rid = 1000 + i, 10 + i, req.get("model") or "mock", f"req_probe{i:05d}"
        key = (self.headers.get("x-api-key") or self.headers.get("authorization") or "").replace("Bearer ", "")
        with LOCK, open(sys.argv[2], "a") as f:
            f.write(json.dumps({"key": key, "id": rid, "in": inp, "out": out}) + "\n")
        h = {"request-id": rid, "x-request-id": rid}
        if api == "/v1/messages":
            usage = {"input_tokens": inp, "output_tokens": out, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
            msg = {"id": f"msg_{rid}", "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None}
            if not req.get("stream"):
                return self.reply(200, json.dumps({**msg, "content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn", "usage": usage}).encode(), headers=h)
            ev = [("message_start", {"message": {**msg, "usage": {**usage, "output_tokens": 1}}}),
                  ("content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}}),
                  ("content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": "ok"}}), ("content_block_stop", {"index": 0}),
                  ("message_delta", {"delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": out}}), ("message_stop", {})]
        elif api == "/responses":
            item = {"id": f"msg_{rid}", "type": "message", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": "ok", "annotations": []}]}
            base = {"id": f"resp_{rid}", "object": "response", "model": model}
            usage = {"input_tokens": inp, "input_tokens_details": {"cached_tokens": 0}, "output_tokens": out, "output_tokens_details": {"reasoning_tokens": 0}, "total_tokens": inp + out}
            ev = [("response.created", {"response": {**base, "status": "in_progress", "output": []}}), ("response.output_item.added", {"output_index": 0, "item": {**item, "status": "in_progress", "content": []}}),
                  ("response.output_item.done", {"output_index": 0, "item": item}), ("response.completed", {"response": {**base, "status": "completed", "output": [item], "usage": usage}})]
        else:
            # LENTO: el modelo pide un comando que tarda, tres veces, para tener una sesión larga con varias llamadas
            msgs = req.get("messages", [])
            steps = sum(m.get("role") == "tool" for m in msgs)
            shell = next((t["function"]["name"] for t in req.get("tools") or [] if t.get("function", {}).get("name") in ("bash", "powershell")), None)
            slow = shell and steps < 3 and any(m.get("role") == "user" and "LENTO" in json.dumps(m) for m in msgs)
            base, usage = {"id": rid, "object": "chat.completion.chunk", "created": 1, "model": model}, {"prompt_tokens": inp, "completion_tokens": out, "total_tokens": inp + out}
            if not req.get("stream"):
                return self.reply(200, json.dumps({**base, "object": "chat.completion", "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}], "usage": usage}).encode(), headers=h)
            chunks = [{**base, "choices": [{"index": 0, "delta": {"role": "assistant", "content": "ok"}, "finish_reason": None}]},
                      {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}, {**base, "choices": [], "usage": usage}]
            if slow:
                call = {"index": 0, "id": f"call_{rid}", "type": "function", "function": {"name": shell, "arguments": json.dumps({"command": "sleep 4", "description": "espera"})}}
                chunks[:2] = [{**base, "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": [call]}, "finish_reason": None}]}, {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}]
            return self.reply(200, ("".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n").encode(), "text/event-stream", h)
        self.reply(200, "".join(f"event: {t}\ndata: {json.dumps({'type': t, **d})}\n\n" for t, d in ev).encode(), "text/event-stream", h)


class Server(http.server.ThreadingHTTPServer):
    def handle_error(self, request, client_address):  # un cliente que se cierra no es un fallo de la prueba
        pass


if __name__ == "__main__":  # model.py <puerto> <fichero de llamadas>
    Server(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
