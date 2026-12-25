"""A virtual mouse on a test compositor (wlr-virtual-pointer), so that clicks
are delivered: a headless seat has no pointer of its own. Speaks just enough of
the Wayland wire protocol, with the standard library only."""

import socket
import struct
import time

MANAGER = "zwlr_virtual_pointer_manager_v1"
BUTTONS = {"left": 0x110, "right": 0x111, "middle": 0x112}


def _text(value):
    data = value.encode() + b"\0"
    return struct.pack("<I", len(data)) + data + b"\0" * (-len(data) % 4)


class Pointer:
    def __init__(self, path, size):
        self.size = size
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(5)
        self.sock.connect(str(path))
        self._send(1, 1, struct.pack("<I", 2))  # wl_display.get_registry
        name, version = self._find(MANAGER)
        self._send(2, 0, struct.pack("<I", name) + _text(MANAGER) + struct.pack("<II", 1, 3))
        self._send(3, 0, struct.pack("<II", 0, 4))  # create_virtual_pointer, any seat

    def _send(self, obj, opcode, body=b""):
        self.sock.sendall(struct.pack("<II", obj, (8 + len(body)) << 16 | opcode) + body)

    def _find(self, wanted):
        data = b""
        while True:
            data += self.sock.recv(4096)
            while len(data) >= 8:
                obj, word = struct.unpack_from("<II", data)
                size, opcode = word >> 16, word & 0xFFFF
                if len(data) < size:
                    break
                body, data = data[8:size], data[size:]
                if obj == 2 and opcode == 0:  # wl_registry.global
                    name, length = struct.unpack_from("<II", body)
                    if body[8:8 + length - 1].decode() == wanted:
                        return name, struct.unpack_from("<I", body, 8 + (length + 3 & ~3))[0]

    def _time(self):
        return int(time.monotonic() * 1000) & 0xFFFFFFFF

    def move(self, x, y):
        self._send(4, 1, struct.pack("<IIIII", self._time(), int(x), int(y), *self.size))
        self._send(4, 4)  # frame

    def click(self, x, y, button="left"):
        self.move(x, y)
        time.sleep(0.15)
        for pressed in (1, 0):
            self._send(4, 2, struct.pack("<III", self._time(), BUTTONS[button], pressed))
            self._send(4, 4)
            time.sleep(0.05)

    def close(self):
        self.sock.close()
