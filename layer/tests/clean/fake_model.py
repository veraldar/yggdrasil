#!/usr/bin/env python3
"""A made-up model server for the clean-machine walk: OpenAI-shaped /v1, no key, loopback.

A user message that holds the word ASK-OWNER is answered with a QUESTION: line, every other one
with a short "done". `ASK-OWNER:<text>` asks exactly <text>."""
import argparse
import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ASK = re.compile(r"ASK-OWNER(?::([^\n\"\\]*))?")


def text_of(content):
    if isinstance(content, str):
        return content
    return " ".join(p.get("text", "") for p in content or [] if isinstance(p, dict))


def answer(messages):
    last = next((m for m in reversed(messages) if m.get("role") == "user"), {})
    found = ASK.search(text_of(last.get("content")))
    if not found:
        return "done"
    question = (found.group(1) or "").strip() or "Keep the blue drawer? I suggest yes"
    return f"Looked at it.\nQUESTION: {question}"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, status, body, kind="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send(200, json.dumps({"object": "list", "data": [{"id": "pretend-1", "object": "model"}]}).encode())

    def do_POST(self):
        try:
            asked = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
        except ValueError:
            return self.send(400, b"{}")
        reply = answer(asked.get("messages") or [])
        with open(self.server.log, "a", encoding="utf-8") as f:
            f.write(json.dumps({"at": int(time.time()), "path": self.path, "reply": reply[:80]}) + "\n")
        base = {"id": "c1", "created": int(time.time()), "model": asked.get("model") or "pretend-1"}
        usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        if not asked.get("stream"):
            message = {"role": "assistant", "content": reply}
            body = dict(base, object="chat.completion", usage=usage,
                        choices=[{"index": 0, "message": message, "finish_reason": "stop"}])
            return self.send(200, json.dumps(body).encode())
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        for delta, finish in (({"role": "assistant", "content": reply}, None), ({}, "stop")):
            chunk = dict(base, object="chat.completion.chunk", choices=[{"index": 0, "delta": delta, "finish_reason": finish}])
            if finish:
                chunk["usage"] = usage
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")
        self.close_connection = True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=11555)
    parser.add_argument("--log", default="/tmp/fake-model.log")
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.log = args.log
    server.serve_forever()


if __name__ == "__main__":
    main()
