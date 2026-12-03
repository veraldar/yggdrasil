#!/usr/bin/env python3
"""model.py MOCK PORT — the walk's scripted model (root/mock/mock_upstream.py, unchanged) served on every address of
its box: it binds 127.0.0.1 by itself, but in the walk the model is OUTSIDE the computer (model.walk.test), like a
real provider."""
import http.server
import runpy
import sys

_Base = http.server.ThreadingHTTPServer


class _AnyAddress(_Base):
    def __init__(self, addr, handler):
        _Base.__init__(self, ("0.0.0.0", addr[1]), handler)


http.server.ThreadingHTTPServer = _AnyAddress
mock, port = sys.argv[1], sys.argv[2]
sys.argv = [mock, port]
runpy.run_path(mock, run_name="__main__")
