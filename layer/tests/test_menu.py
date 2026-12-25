"""The menu file: the layer's block only, everything else byte for byte."""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from ygglayer import menu

MODEL_JS = Path("/usr/share/omarchy/shell/plugins/menu/MenuModel.js")

MINE = [("yggdrasil", {"icon": "Y", "label": "Yggdrasil"}), ("yggdrasil.page", {"label": "Page", "action": "xdg-open https://x.example/layer"})]

FILES = {
    "comments and foreign entries": '{\n  // my own rows, keep the   spacing\n  "personal": {"icon":"","label":"Personal"},\n\n'
    '  // "commented": {"label":"out"},\n  "personal.notes": {"label":"Notes","action":"echo \\"{ } // not a comment\\""}\n}\n',
    "only comments inside": "{\n  // Extend the menu.\n  // {braces} in a comment\n}\n",
    "braces in a leading comment": '// head { not this one\n{\n  "a": {"label":"A"},\n}\n',
    "one line": '{"a":{"label":"A"}}',
    "empty object": "{}",
    "empty object with newline": "{}\n",
    "crlf": '{\r\n  "a": {"label":"A"}\r\n}\r\n',
    "items form": '{\n  "items": {\n    "a": {"label":"A"}\n  }\n}\n',
    "no final newline, tabs, unicode": '{\n\t"é": {"label":"Fußgänger 󰘬"}\n}',
}


def omarchy_reads(text):
    """The entry ids Omarchy's own parser finds, or None when it would not read the file."""
    program = (
        "const src=require('fs').readFileSync(process.argv[1],'utf8').replace(/^\\.pragma.*$|^\\.import.*$/gm,'');"
        "const read=new Function(src+';return readMenuJsonc')();"
        "const out=read(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify(out&&out.map(i=>i.id)))"
    )
    out = subprocess.run(["node", "-e", program, str(MODEL_JS)], input=text, capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.parametrize("name", list(FILES))
def test_add_update_remove_is_byte_for_byte(tmp_path, name):
    path = tmp_path / "omarchy-menu.jsonc"
    original = FILES[name].encode()
    path.write_bytes(original)
    os.chmod(path, 0o640)
    before = menu.parse(FILES[name])

    assert menu.write_rows(path, MINE) == (True, "")
    text = path.read_bytes().decode()
    entries = menu.parse(text)
    assert set(entries) == set(before) | {"yggdrasil", "yggdrasil.page"}
    assert all(entries[k] == before[k] for k in before)
    block = menu.BLOCK.search(text).group()
    assert text.replace(block, "", 1).encode() == original  # one block inserted, nothing else moved

    newer = [("yggdrasil", {"label": "Yggdrasil 2"})]
    assert menu.write_rows(path, newer)[0]
    assert "yggdrasil.page" not in menu.parse(path.read_bytes().decode())
    stamp = path.stat().st_mtime_ns
    assert menu.write_rows(path, newer)[0] and path.stat().st_mtime_ns == stamp  # no rewrite without a change

    if shutil.which("node") and MODEL_JS.is_file():
        assert set(omarchy_reads(path.read_bytes().decode())) == set(before) | {"yggdrasil"}

    assert menu.remove_rows(path)
    assert path.read_bytes() == original
    assert path.stat().st_mode & 0o777 == 0o640


@pytest.mark.parametrize("broken", [
    '{\n  "a": {"label":"A"} // trailing comment: Omarchy cannot read this\n}\n',
    '{\n  "a": {"label":\n',
    "[1, 2]\n",
    '{\n  /* block comment */\n}\n',
    "",
    "// nothing but a comment\n",
    '{\n  // >>> yggdrasil layer (half a block)\n  "yggdrasil": {},\n}\n',
])
def test_a_file_that_does_not_parse_is_left_alone(tmp_path, broken):
    path = tmp_path / "m.jsonc"
    path.write_text(broken)
    ok, note = menu.write_rows(path, MINE)
    assert not ok and note and path.read_text() == broken
    menu.remove_rows(path)
    assert path.read_text() == broken
    if broken.strip() and not broken.startswith("//"):
        assert menu.check(path)[0] is False


def test_a_missing_file_is_made_and_taken_away(tmp_path):
    path = tmp_path / "extensions/omarchy-menu.jsonc"
    assert menu.check(path)[0] is None
    assert menu.write_rows(path, MINE)[0]
    assert set(menu.parse(path.read_text())) == {"yggdrasil", "yggdrasil.page"}
    assert menu.remove_rows(path, created=True) and not path.exists()
    # but not when the user added something of their own meanwhile
    menu.write_rows(path, MINE)
    path.write_text(path.read_text().replace("\n}", '\n  "mine": {}\n}'))
    assert menu.remove_rows(path, created=True) and path.read_text() == '{\n  "mine": {}\n}\n'


def test_a_linked_file_stays_a_link(tmp_path):
    real = tmp_path / "dotfiles/menu.jsonc"
    real.parent.mkdir()
    real.write_text("{\n}\n")
    link = tmp_path / "omarchy-menu.jsonc"
    link.symlink_to(real)
    menu.write_rows(link, MINE)
    assert link.is_symlink() and "yggdrasil.page" in real.read_text()


def test_root_names_never_reach_a_command():
    nasty = "x'; rm -rf ~ \"$(id)\" `id`\n// <<< yggdrasil layer"
    url = "https://home.example/roots/ash"
    snapshot = {"roots": [{"id": "a.b", "name": nasty, "home": False, "questions_total": 2, "questions": [], "url": url, "main_url": None}],
                "links": {"trunk": "https://home.example/trunk", "relay": None}}
    rows = dict(menu.rows_for(snapshot, "http://127.0.0.1:4330/layer"))
    assert "yggdrasil.ask-a-b" in rows  # a dot would make a submenu
    for row in rows.values():
        assert "action" not in row or (row["action"].startswith("xdg-open ") and "rm -rf" not in row["action"])
    text = menu.with_block("{\n}\n", list(rows.items()))
    assert menu.without_block(text) == "{\n}\n"


def test_a_save_of_the_users_at_the_same_moment_is_not_lost(tmp_path, monkeypatch):
    path = tmp_path / "omarchy-menu.jsonc"
    path.write_text('{\n  "a": {"label":"A"}\n}\n')
    real, saves = tempfile.mkstemp, []

    def mkstemp(*a, **kw):  # the editor saves while the new file is being written
        if not saves:
            saves.append(1)
            path.write_text('{\n  "a": {"label":"A"},\n  "b": {"label":"B"}\n}\n')
        return real(*a, **kw)

    monkeypatch.setattr(tempfile, "mkstemp", mkstemp)
    assert menu.write_rows(path, MINE) == (True, "")
    assert set(menu.parse(path.read_text())) == {"a", "b", "yggdrasil", "yggdrasil.page"}
    saves.clear()
    assert menu.remove_rows(path)
    assert set(menu.parse(path.read_text())) == {"a", "b"}
    assert not list(tmp_path.glob(".omarchy-menu*"))
