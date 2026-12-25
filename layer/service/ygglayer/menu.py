"""The rows in the user's omarchy-menu.jsonc. The layer owns one marked block and nothing else:
comments and foreign entries stay byte for byte, a file that does not parse is left alone."""
import json
import os
import re
import shlex

from .config import write_atomic

BEGIN = "// >>> yggdrasil layer"
BLOCK = re.compile(r"\n  // >>> yggdrasil layer[^\n]*\n(?:  [^\n]*\n)*?  // <<< yggdrasil layer(?: \+nl\n|(?=\r?\n|$))")
SKELETON = "{\n}\n"


def _strip(raw):
    """What Omarchy does before JSON.parse (shell/plugins/menu/MenuModel.js stripJsonc)."""
    raw = re.sub(r"^\s*//[^\n]*(\n|$)", "", raw, flags=re.M)
    return re.sub(r",(\s*[}\]])", r"\1", raw)


def _refuse(value):
    raise ValueError(value)


def parse(raw):
    """The menu's entries, or None when Omarchy would not read the file."""
    stripped = _strip(raw)
    if not stripped.strip():
        return {}
    try:
        data = json.loads(stripped, parse_constant=_refuse)
    except (ValueError, RecursionError):
        return None
    if not isinstance(data, dict):
        return None
    return data["items"] if isinstance(data.get("items"), dict) else data


def without_block(raw):
    """The file as it was before the layer's rows; None when the markers are broken."""
    out = BLOCK.sub("", raw)
    return None if re.search(r"^\s*// (>>>|<<<) yggdrasil layer", out, re.M) else out


def _insertion_point(raw):
    """Just after the brace that opens the entries (comment lines do not count)."""
    masked = re.sub(r"^[ \t]*//[^\n]*", lambda m: " " * len(m.group()), raw, flags=re.M)
    nested = isinstance(json.loads(_strip(raw)).get("items"), dict)
    found = re.search(r'"items"\s*:\s*\{' if nested else r"\{", masked)
    return found.end() if found else None


def with_block(raw, rows):
    """`raw` with exactly these rows as the layer's block; None when the file must be left alone."""
    base = without_block(raw)
    if base is None:
        return None
    before = parse(base)
    if before is None or not _strip(base).strip():
        return None
    at = _insertion_point(base)
    if at is None:
        return None
    lines = [f"  {BEGIN} (ygg-layer keeps these rows; edits inside are lost)"]
    lines += [f"  {json.dumps(i)}: {json.dumps(v, ensure_ascii=False)}," for i, v in rows]
    block = "\n" + "\n".join(lines) + "\n  // <<< yggdrasil layer"
    if base[at : at + 1] not in ("\n", "\r"):
        block += " +nl\n"
    new = base[:at] + block + base[at:]
    after = parse(new)
    ours = {i for i, _ in rows}
    if after is None or any(after.get(k) != v for k, v in before.items() if k not in ours):
        return None
    return new


def _read(path):
    try:
        with open(path, encoding="utf-8", newline="") as f:
            return f.read()
    except FileNotFoundError:
        return None


def _mode(path):
    try:
        return os.stat(path).st_mode & 0o777
    except OSError:
        return 0o644


def _replace(path, raw, new):
    """Write `new` over `raw`; False when the user's editor saved in between."""
    return write_atomic(path, new.encode("utf-8"), _mode(path), still=lambda: _read(path) == raw)


def write_rows(path, rows):
    """Put the rows in the file, writing only when something changes. -> (ok, note)"""
    try:
        for _ in range(3):
            raw = _read(path)
            new = with_block(SKELETON if raw is None else raw, rows)
            if new is None:
                return False, "the menu file does not parse; left alone"
            if new == raw or _replace(path, raw, new):
                return True, ""
        return False, "the menu file keeps changing; left for later"
    except (OSError, UnicodeError) as e:
        return False, f"cannot write the menu file: {type(e).__name__}"


def remove_rows(path, created=False):
    """Take the block out again. `created`: the layer made the file, so it goes when nothing is left."""
    for _ in range(3):
        raw = _read(path)
        if raw is None:
            return True
        new = without_block(raw)
        if new is None:
            return False
        if created and new == SKELETON:
            os.unlink(path)
            return True
        if new == raw or _replace(path, raw, new):
            return True
    return False


def check(path):
    """Health: does the menu still parse? (None: no file at all)"""
    try:
        raw = _read(path)
    except (OSError, UnicodeError):
        return False, "cannot read the menu file"
    if raw is None:
        return None, "no menu file"
    if parse(raw) is None or without_block(raw) is None:
        return False, "the menu file does not parse; left alone"
    return True, ""


def rows_for(snapshot, page):
    """Root names are data: they only ever reach a label (drawn as plain text); every command is
    xdg-open on an address the layer built from the configured door and checked ids."""

    def entry(label, url, icon=""):
        return {"icon": icon, "label": label, "action": "xdg-open " + shlex.quote(url)}

    rows = [("yggdrasil", {"icon": "󰘬", "label": "Yggdrasil"})]
    roots = (snapshot or {}).get("roots") or []
    for r in roots:
        if r["home"] and r["main_url"]:
            rows.append(("yggdrasil.main", entry(f"{r['name']} — open MAIN", r["main_url"])))
    for r in roots:
        n, url = r["questions_total"], r["url"]
        if n:
            url = r["questions"][0]["url"] if n == 1 and r["questions"] else url
            label = f"{r['name']} — {n} question{'s' if n > 1 else ''} waiting"
        elif n is None and r.get("reachable"):
            label = f"{r['name']} — questions not known"
        else:
            continue
        rows.append(("yggdrasil.ask-" + r["id"].replace(".", "-"), entry(label, url, "")))
    links = (snapshot or {}).get("links") or {}
    rows.append(("yggdrasil.page", entry("Browser layer page", page)))
    if links.get("trunk"):
        rows.append(("yggdrasil.trunk", entry("Open trunk — tree walk", links["trunk"])))
    if links.get("relay"):
        rows.append(("yggdrasil.relay", entry("Open trunk — relay shell", links["relay"])))
    health = (snapshot or {}).get("health") or {}
    if any(c["ok"] is not None for c in health.get("checks", [])):
        rows.append(("yggdrasil.health", entry(f"Layer health — {health['ok']}/{health['total']} checks", page + "/trunk", "")))
    return rows
