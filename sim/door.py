"""The door's secret for the rigs (root/src/door.rs): the brain counts a send key / voice mark as the
owner's only on a call that carries `x-ygg-door`. A rig that posts an owner turn straight to a
brain (not through the app, which sends it itself — branch/lib/oc.ts) adds `door_headers()`.
Same lookup as the brain: YGG_DOOR_TOKEN, YGG_DOOR_TOKEN_FILE, ~/.config/yggdrasil/door-token —
made here when no brain has made it yet (a rig's brain started under the same HOME reads it).
A brain from sim/brain-up.sh keeps its door in ~/.cache/root-sim/NAME/door-token: point
YGG_DOOR_TOKEN_FILE there."""
import os, uuid


def door_headers() -> dict:
    tok = os.environ.get("YGG_DOOR_TOKEN", "").strip()
    if not tok:
        path = os.environ.get("YGG_DOOR_TOKEN_FILE") or os.path.join(os.path.expanduser("~"), ".config", "yggdrasil", "door-token")
        try:
            tok = open(path).read().strip()
        except OSError:
            tok = ""
        if not tok:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            try:
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w") as f:
                    f.write("door-" + uuid.uuid4().hex + uuid.uuid4().hex + "\n")
            except FileExistsError:
                pass
            tok = open(path).read().strip()
    return {"x-ygg-door": tok}
