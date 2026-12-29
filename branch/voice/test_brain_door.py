"""Every brain call of the voice agent goes through the door (door_headers()): without it the brain
takes the agent for a local script, and an incognito root vanishes from what it reads. Reads the
source (no packages needed), so a new call without the header fails here.
    python3 test_brain_door.py
"""
import ast
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
# who may be handed the brain's address: they keep it as self._base, which is checked below
TAKES_THE_BASE = {"OpenCodeLLM", "RootList"}


def _name(call: ast.Call) -> str:
    f = call.func
    return f.attr if isinstance(f, ast.Attribute) else getattr(f, "id", "")


def _door(node: ast.AST) -> bool:
    return any(isinstance(n, ast.Call) and _name(n) == "door_headers" for n in ast.walk(node))


def _headers_door(call: ast.Call) -> bool:
    return any(k.arg == "headers" and _door(k.value) for k in call.keywords)


def _is_base(node: ast.AST) -> bool:
    if isinstance(node, ast.Name) and node.id == "OPENCODE_URL":
        return isinstance(node.ctx, ast.Load)
    return (isinstance(node, ast.Attribute) and node.attr == "_base"
            and isinstance(node.ctx, ast.Load))


def doorless(file: str, source: str) -> list[str]:
    tree = ast.parse(source)
    parent = {c: p for p in ast.walk(tree) for c in ast.iter_child_nodes(p)}
    wrong: list[str] = []

    def up(node, kind):
        while node in parent:
            node = parent[node]
            if isinstance(node, kind):
                yield node

    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and node.value == "OPENCODE_URL":
            outer = next(up(node, ast.Assign), None)
            if not (outer and [getattr(t, "id", "") for t in outer.targets] == ["OPENCODE_URL"]):
                wrong.append(f"{file}:{node.lineno} reads OPENCODE_URL itself")
        if not _is_base(node):
            continue
        call = next(up(node, ast.Call), None)
        if call is None:
            wrong.append(f"{file}:{node.lineno} hands the brain's address on outside a call")
            continue
        if _name(call) in TAKES_THE_BASE or _headers_door(call):
            continue
        # or the client it is called on was made with the door
        on = call.func.value if isinstance(call.func, ast.Attribute) else None
        made = [
            item.context_expr
            for block in up(call, (ast.With, ast.AsyncWith))
            for item in block.items
            if isinstance(on, ast.Name) and getattr(item.optional_vars, "id", None) == on.id
        ]
        if not (made and isinstance(made[0], ast.Call) and _headers_door(made[0])):
            wrong.append(f"{file}:{node.lineno} calls the brain without door_headers()")
    return wrong


def _catches() -> None:
    bad = [
        "async def f(self):\n    async with httpx.AsyncClient() as c:\n        await c.get(f'{self._base}/root')\n",
        "async def f(self):\n    async with httpx.AsyncClient(headers={'a': 'b'}) as c:\n        await c.get(f'{self._base}/root')\n",
        "async def f(self):\n    async with A(headers=door_headers()) as a, B() as c:\n        await c.get(f'{self._base}/root')\n",
        "def f():\n    urlopen(OPENCODE_URL + '/root')\n",
        "def f():\n    base = os.environ.get('OPENCODE_URL', '')\n",
        "def f(self):\n    url = f'{self._base}/root'\n",
    ]
    for src in bad:
        assert doorless("new.py", src), f"not caught: {src!r}"
    good = [
        "async def f(self):\n    async with httpx.AsyncClient(headers=door_headers()) as c:\n        await c.get(f'{self._base}/root')\n",
        "async def f(self, c):\n    await c.post(f'{self._base}/x', headers={'A': 'b', **door_headers()})\n",
    ]
    for src in good:
        assert not doorless("new.py", src), f"caught wrongly: {src!r}"


if __name__ == "__main__":
    _catches()
    files = [p for p in sorted(HERE.glob("*.py")) if not p.name.startswith("test_")]
    wrong = [w for p in files for w in doorless(p.name, p.read_text())]
    if not any("self._base" in p.read_text() for p in files):
        wrong.append("no brain call found: is this looking at the agent?")
    if wrong:
        print("\n".join(wrong))
        sys.exit(1)
    print("ok test_brain_door")
