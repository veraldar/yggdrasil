#!/usr/bin/env python3
"""speech_gate.py — one door to the speech server for every root of a voice-sim stack.

The Mac's speech server runs ONE generation at a time and a second /audio/speech_stream resets
the one in flight; each app serializes its own TTS, but two simulated roots on this box are two
apps. This pass-through puts their streams in ONE FIFO (a stream holds the slot until its body
has been fully relayed, like the app's own lock) and forwards everything else (STT for the
agents) untouched. Loopback only.

    speech_gate.py --upstream http://<speech-server>/v1 --port 4180 [--dump DIR]

--pcm-door MODEL: the upstream has no /audio/speech_stream (a plain speaches, e.g. this box's own on
:8000 — so a sim never queues behind the Mac the live voice speaks with): a speech_stream ask is
sent as /audio/speech {response_format: pcm, stream: true} on MODEL (a Kokoro), its voice kept when
it is a Kokoro voice (French: ff_siwis), and answered as the Mac door answers: raw int16 PCM with
X-Sample-Rate 24000.

--dump DIR: every transcription the agents ask for is kept — the audio segment exactly as the box's
STT received it (NNNN.wav) and its answer (NNNN.json): a lost word is then either in the audio
(the voice path cut it) or in the answer (the STT engine dropped it).
"""
import argparse, http.server, itertools, json, os, socketserver, sys, threading, time, urllib.request, urllib.error

LOCK = threading.Lock()
HOLD = None
DUMP = None
PCM_DOOR = None
SEQ = itertools.count(1)


def pcm_ask(body):
    """a speech_stream body (the app's) as a speaches /audio/speech body (raw PCM, streamed)"""
    j = json.loads(body or b"{}")
    fr = str(j.get("lang_code") or "").lower().startswith("f")
    v = str(j.get("voice") or "")
    voice = "ff_siwis" if fr else (v if v[:3] in ("af_", "am_", "bf_", "bm_") else "af_heart")
    return json.dumps({"model": PCM_DOOR, "voice": voice, "input": j.get("input", ""), "response_format": "pcm",
                       "stream": True, "speed": j.get("speed", 1.0)}).encode()


def hold_for(path, body):
    """seconds to hold this speech request back: the file {"starts": text, "s": seconds} names one sentence; read once, then gone"""
    try:
        with open(path) as f:
            h = json.load(f)
        if not str(json.loads(body).get("input", "")).startswith(h["starts"]):
            return 0.0
        os.remove(path)
        return float(h["s"])
    except (OSError, TypeError, ValueError, KeyError, AttributeError):
        return 0.0


def dump_stt(body, ctype, answer, ms):
    """the uploaded file part of a multipart/form-data body, and the STT's answer"""
    try:
        b = ctype.split("boundary=", 1)[1].strip().strip('"').encode()
        for part in body.split(b"--" + b):
            if b'name="file"' in part:
                audio = part.split(b"\r\n\r\n", 1)[1].rsplit(b"\r\n", 1)[0]
                n = next(SEQ)
                open(os.path.join(DUMP, f"{n:04d}.wav"), "wb").write(audio)
                try:
                    text = json.loads(answer).get("text")
                except ValueError:
                    text = answer[:500].decode(errors="replace")
                json.dump({"t": time.time(), "ms": ms, "bytes": len(audio), "text": text}, open(os.path.join(DUMP, f"{n:04d}.json"), "w"))
                return
    except Exception as e:  # noqa: BLE001 — the dump never breaks the relay
        sys.stderr.write(f"stt dump failed: {e}\n")


class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    upstream = ""

    def log_message(self, fmt, *a):
        sys.stderr.write(time.strftime("%H:%M:%S ") + (fmt % a) + "\n")

    def _relay(self, method):
        n = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(n) if n else None
        path = self.path[3:] if self.path.startswith("/v1/") else self.path
        url = self.upstream + self.path  # the upstream's origin + the same path
        hdr = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "content-length", "connection")}
        stream = path.startswith("/audio/speech_stream")
        if stream and PCM_DOOR:
            body = pcm_ask(body)
            url = self.upstream + "/v1/audio/speech"
        t_req = time.time()
        if stream:
            t = time.time()
            LOCK.acquire()
            q = time.time() - t
            if q > 0.5:
                self.log_message("speech_stream queued %.1fs", q)
            h = hold_for(HOLD, body) if HOLD else 0.0
            if h:
                self.log_message("speech_stream held %.1fs (the rig's case asks for it)", h)
                time.sleep(h)
        try:
            req = urllib.request.Request(url, data=body, method=method, headers=hdr)
            try:
                up = urllib.request.urlopen(req, timeout=600)
            except urllib.error.HTTPError as e:
                up = e
            self.send_response(up.status if hasattr(up, "status") else up.code)
            for k, v in up.headers.items():
                if k.lower() not in ("transfer-encoding", "connection", "content-length"):
                    self.send_header(k, v)
            if stream and PCM_DOOR:
                self.send_header("X-Sample-Rate", "24000")
            self.send_header("transfer-encoding", "chunked")
            self.end_headers()
            stt = DUMP and path.startswith("/audio/transcriptions")
            got = b""
            while True:
                chunk = up.read1(65536) if hasattr(up, "read1") else up.read(65536)
                if not chunk:
                    break
                if stt:
                    got += chunk
                self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                self.wfile.flush()
            self.wfile.write(b"0\r\n\r\n")
            if stt:
                dump_stt(body or b"", self.headers.get("content-type", ""), got, int((time.time() - t_req) * 1000))
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            if stream:
                LOCK.release()

    def do_GET(self):
        self._relay("GET")

    def do_POST(self):
        self._relay("POST")


class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--upstream", required=True)
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--dump")
    ap.add_argument("--pcm-door")
    ap.add_argument("--hold", help="a file that, when present, holds one named sentence's speech back (see hold_for)")
    a = ap.parse_args()
    HOLD = a.hold
    PCM_DOOR = a.pcm_door
    if a.dump:
        os.makedirs(a.dump, exist_ok=True)
        DUMP = a.dump
    up = a.upstream.rstrip("/")
    H.upstream = up[:-3] if up.endswith("/v1") else up
    S(("127.0.0.1", a.port), H).serve_forever()
