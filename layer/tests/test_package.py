"""The release files (package.sh) and the one command (omarchy-layer.sh): built from a scratch git
repository, signed with a throwaway key, served on loopback, installed into a scratch home."""
import functools
import os
import shutil
import subprocess
import tarfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from conftest import LAYER, child_env, script
from test_install import files, user_home
from ygglayer import VERSION

REPO = LAYER.parent
NAME = f"omarchy-layer-{VERSION}"


def sh(*command, env=None, ok=True, cwd=None):
    out = subprocess.run([str(c) for c in command], capture_output=True, text=True, timeout=120, env=env or child_env(), cwd=cwd)
    assert (out.returncode == 0) is ok, f"{command}\n{out.stdout}{out.stderr}"
    return out.stdout + out.stderr


def git(repo, *args):
    return sh("git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", *args)


@pytest.fixture
def repo(tmp_path):
    tree = tmp_path / "repo"
    shutil.copytree(LAYER, tree / "layer", ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copytree(REPO / "docs/brand", tree / "docs/brand")
    (tree / "branch/components").mkdir(parents=True)
    shutil.copy(REPO / "branch/components/ygg.tsx", tree / "branch/components/ygg.tsx")
    shutil.copy(REPO / "LICENSE", tree / "LICENSE")
    git(tree, "init", "-q")
    git(tree, "add", "-A")
    git(tree, "commit", "-q", "-m", "layer")
    return tree


def sign(folder, key):
    (folder / "SHA256SUMS.sig").unlink(missing_ok=True)
    sh("ssh-keygen", "-q", "-Y", "sign", "-f", key, "-n", "yggdrasil-release", folder / "SHA256SUMS")


@pytest.fixture
def release(repo, tmp_path):
    """(the folder of a signed test release, its signers file, the key)."""
    key = tmp_path / "throwaway"
    sh("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", key)
    signers = tmp_path / "signers"
    signers.write_text(f'release@yggdrasil namespaces="yggdrasil-release" {key.with_suffix(".pub").read_text()}')
    out = tmp_path / "release"
    sh(repo / "layer/package.sh", "--test", "--out", out)
    sign(out, key)
    return out, signers, key


@pytest.fixture
def served():
    """served(folder) -> its address on loopback."""
    servers = []

    class Quiet(SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

    def go(folder):
        server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(folder)))
        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        servers.append(server)
        return f"http://127.0.0.1:{server.server_address[1]}"

    yield go
    for server in servers:
        server.shutdown()
        server.server_close()


def environment(signers, address):
    return child_env(YGG_RELEASE_TEST_SIGNERS=signers, YGG_LAYER_RELEASES=address, PYTHONDONTWRITEBYTECODE="1")


def test_the_same_commit_gives_the_same_bytes(repo, tmp_path):
    one, two = tmp_path / "one", tmp_path / "two"
    sh(repo / "layer/package.sh", "--out", one)
    os.utime(repo / "layer/install.sh", (1, 1))  # the working tree's times are not packed
    sh(repo / "layer/package.sh", "--out", two)
    names = [f"{NAME}.tar.gz", "SHA256SUMS", "omarchy-layer.sh"]
    assert sorted(p.name for p in one.iterdir()) == sorted(names)
    assert all((one / n).read_bytes() == (two / n).read_bytes() for n in names)
    sh("sha256sum", "-c", "SHA256SUMS", cwd=one)
    stamped = (one / "omarchy-layer.sh").read_text()
    assert f"LAYER_RELEASE='{VERSION}'" in stamped and "LAYER_TEST=''" in stamped
    with tarfile.open(one / f"{NAME}.tar.gz") as tar:
        inside = {m.name.removeprefix(f"{NAME}/") for m in tar.getmembers()}
        assert {(m.uid, m.gid) for m in tar.getmembers()} == {(0, 0)}
    assert {"install.sh", "mark.svg", "tree.svg", "VERSION", "COMMIT", "LICENSE", "README.md",
            "service/ygg-layer", "service/ygglayer/discover.py", "tokens/tokens.py", "omarchy/plugin/manifest.json"} <= inside
    assert not [n for n in inside if "test" in n.lower() or "__pycache__" in n or n.startswith("contract")], inside


def test_what_is_not_committed_is_not_packed(repo, tmp_path):
    (repo / "layer/service/ygglayer/new.py").write_text("x = 1\n")
    out = sh(repo / "layer/package.sh", "--out", tmp_path / "out", ok=False)
    assert "uncommitted" in out and not (tmp_path / "out").exists()


def test_one_command_installs_updates_and_removes(release, served, isolated, fake, tmp_path):
    folder, signers, _ = release
    user_home(isolated)
    before = files(isolated)
    env = environment(signers, served(folder))
    command = shutil.copy(folder / "omarchy-layer.sh", tmp_path / "omarchy-layer.sh")
    root = ["--root", isolated, "--brain", fake.url, "--app", fake.url]
    out = sh("bash", command, *root, env=env)
    assert "signature OK" in out and f"installed {VERSION}" in out, out
    current = isolated / ".local/share/yggdrasil/layer/current"
    assert (current / "mark.svg").read_bytes() == (folder.parent / "repo/docs/brand").joinpath(
        f"{(folder.parent / 'repo/docs/brand/MARK').read_text().strip()}-16-mono.svg").read_bytes()
    assert (current / "tree.svg").is_file() and (current / "COMMIT").is_file()
    sh("bash", command, *root, env=env)  # again: an update
    gone = dict(env, YGG_LAYER_RELEASES=DEAD)  # rollback and uninstall need no download
    assert "back on release" in sh("bash", command, "rollback", "--root", isolated, env=gone)
    assert "removed" in sh("bash", command, "uninstall", "--root", isolated, env=gone)
    assert files(isolated) == before
    assert "not installed here. Nothing was changed." in sh("bash", command, "uninstall", "--root", isolated, env=gone, ok=False)


DEAD = "http://127.0.0.1:1"


@pytest.mark.parametrize("case, says", [
    ("another package", "does not match SHA256SUMS"),
    ("another key", "NOT signed by the yggdrasil release key"),
    ("changed sums", "NOT signed by the yggdrasil release key"),
    ("no signature", "has no signature"),
    ("another script", "is not the one release"),
    ("real key only", "NOT signed by the yggdrasil release key"),
    ("no server", "cannot download"),
])
def test_what_was_not_signed_is_not_installed(release, served, isolated, fake, tmp_path, case, says):
    folder, signers, _ = release
    user_home(isolated)
    before = files(isolated)
    command = Path(shutil.copy(folder / "omarchy-layer.sh", tmp_path / "omarchy-layer.sh"))
    env = environment(signers, served(folder))
    if case == "another package":
        (folder / f"{NAME}.tar.gz").write_bytes((folder / f"{NAME}.tar.gz").read_bytes() + b"x")
    elif case == "another key":
        other = tmp_path / "other"
        sh("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", other)
        sign(folder, other)
    elif case == "changed sums":
        with (folder / "SHA256SUMS").open("a") as f:
            f.write("0" * 64 + "  extra\n")
    elif case == "no signature":
        (folder / "SHA256SUMS.sig").unlink()
    elif case == "another script":
        command.write_text(command.read_text() + "# changed\n")
    elif case == "real key only":
        del env["YGG_RELEASE_TEST_SIGNERS"]
    else:
        env["YGG_LAYER_RELEASES"] = DEAD
    out = sh("bash", command, "--root", isolated, "--brain", fake.url, "--app", fake.url, env=env, ok=False)
    assert says in out, out
    assert files(isolated) == before


def test_a_real_release_takes_no_other_signer(repo, tmp_path, isolated):
    sh(repo / "layer/package.sh", "--out", tmp_path / "real")
    out = sh("bash", tmp_path / "real/omarchy-layer.sh", "--root", isolated, ok=False,
             env=child_env(YGG_RELEASE_TEST_SIGNERS="/dev/null", YGG_LAYER_RELEASES=DEAD))
    assert "trusts only the yggdrasil release key" in out


def test_the_built_in_key_is_the_repositorys(repo):
    signer = next(l for l in (REPO / "allowed_signers").read_text().splitlines() if l.startswith("release@yggdrasil "))
    assert f"YGG_SIGNER='{signer}'" in (repo / "layer/omarchy-layer.sh").read_text()


@pytest.mark.parametrize("case, says", [("as root", "do not run this as root"), ("no omarchy", "omarchy-shell was not found")])
def test_the_one_command_refuses_before_any_download(release, isolated, tmp_path, case, says):
    folder, signers, _ = release
    tools = tmp_path / "only"
    tools.mkdir()
    for name in ("bash", "sh", "env", "id", "curl", "ssh-keygen", "sha256sum", "tar", "gzip", "python3", "mktemp", "rm", "sed",
                 "grep", "cut", "cat", "head", "dirname", "readlink", "mkdir"):
        (tools / name).symlink_to(shutil.which(name))
    if case == "as root":
        (tools / "id").unlink()
        script(tools / "id", "echo 0\n")
    user_home(isolated)
    before = files(isolated)
    out = sh(tools / "bash", folder / "omarchy-layer.sh", "--root", isolated, ok=False,
             env=dict(environment(signers, DEAD), PATH=str(tools)))
    assert says in out and "Nothing was changed" in out and "release:" not in out, out
    assert files(isolated) == before


def test_the_one_command_removes_what_the_roots_uninstall_left(release, served, isolated, fake, tmp_path):
    folder, signers, _ = release
    user_home(isolated)
    before = files(isolated)
    env = environment(signers, served(folder))
    command = shutil.copy(folder / "omarchy-layer.sh", tmp_path / "omarchy-layer.sh")
    sh("bash", command, "--root", isolated, "--brain", fake.url, "--app", fake.url, env=env)
    gone = lambda: [shutil.rmtree(isolated / rel, ignore_errors=True) for rel in (".config/yggdrasil", ".local/share/yggdrasil")]
    mine = lambda state: {k: v for k, v in state.items() if not k.startswith((".local/share/yggdrasil", ".config/yggdrasil"))}
    gone()
    assert "removed" in sh("bash", command, "uninstall", "--root", isolated, env=dict(env, YGG_LAYER_RELEASES=DEAD))
    assert mine(files(isolated)) == mine(before)
    # a record with no program left beside it: the release's own undoes it
    sh("bash", command, "--root", isolated, "--brain", fake.url, "--app", fake.url, env=env)
    gone()
    shutil.rmtree(isolated / ".local/state/yggdrasil/layer-install/program")
    assert "cannot download" in sh("bash", command, "uninstall", "--root", isolated, env=dict(env, YGG_LAYER_RELEASES=DEAD), ok=False)
    assert "removed" in sh("bash", command, "uninstall", "--root", isolated, env=env)
    assert mine(files(isolated)) == mine(before)


# ---------------------------------------------------------------- nothing of the folder it runs in, or of the runner

def test_a_script_cut_off_on_its_way_runs_nothing(release, isolated, tmp_path):
    """`curl … | bash -s uninstall` that loses its end must not become another command."""
    folder, signers, _ = release
    user_home(isolated)
    before = files(isolated)
    whole = (folder / "omarchy-layer.sh").read_bytes()
    env = environment(signers, DEAD)  # whatever would run would stop at the download
    for lost in range(2, 40):
        out = subprocess.run(["bash", "-s", "--", "uninstall", "--root", str(isolated)], input=whole[:-lost],
                             capture_output=True, timeout=60, env=env)
        said = (out.stdout + out.stderr).decode()
        assert "==>" not in said and "Nothing was changed" not in said, f"{lost} bytes lost: {said}"
    out = subprocess.run(["bash", "-s", "--", "uninstall", "--root", str(isolated)], input=whole, capture_output=True, timeout=60, env=env)
    assert b"not installed here" in out.stderr  # whole, it runs the command it was given
    assert files(isolated) == before


def repacked(folder, key, change):
    """The release with its package's files changed, summed and signed again."""
    top = folder.parent / "repack"
    with tarfile.open(folder / f"{NAME}.tar.gz") as tar:
        tar.extractall(top, filter="data")
    change(top / NAME)
    with tarfile.open(folder / f"{NAME}.tar.gz", "w:gz") as tar:
        tar.add(top / NAME, arcname=NAME)
    sh("bash", "-c", f"sha256sum {NAME}.tar.gz omarchy-layer.sh > SHA256SUMS", cwd=folder)
    sign(folder, key)


@pytest.mark.parametrize("case, says", [
    ("ok", f"installed {VERSION}"),
    ("another version inside", f"holds another release than {VERSION}"),
    ("no package in the sums", f"the release has no {NAME}.tar.gz"),
])
def test_what_is_inside_is_checked_and_nothing_stays_behind(release, served, isolated, fake, tmp_path, case, says):
    folder, signers, key = release
    user_home(isolated)
    before = files(isolated)
    if case == "another version inside":
        repacked(folder, key, lambda top: (top / "VERSION").write_text("0.0.1\n"))
    elif case == "no package in the sums":
        sums = folder / "SHA256SUMS"
        sums.write_text("".join(l for l in sums.read_text().splitlines(True) if ".tar.gz" not in l))
        sign(folder, key)
    scratch = tmp_path / "tmp"
    scratch.mkdir()
    out = sh("bash", folder / "omarchy-layer.sh", "--root", isolated, "--brain", fake.url, "--app", fake.url,
             ok=case == "ok", env=dict(environment(signers, served(folder)), TMPDIR=str(scratch)))
    assert says in out, out
    assert not list(scratch.iterdir()), list(scratch.rglob("*"))
    if case != "ok":
        assert files(isolated) == before


def test_a_download_that_breaks_off_installs_nothing(release, isolated, fake, tmp_path):
    folder, signers, _ = release
    user_home(isolated)
    before = files(isolated)

    class Short(SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            data = (folder / self.path.lstrip("/")).read_bytes()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data[: len(data) // 2] if self.path.endswith(".tar.gz") else data)
            self.close_connection = True

    server = ThreadingHTTPServer(("127.0.0.1", 0), Short)
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    scratch = tmp_path / "tmp"
    scratch.mkdir()
    try:
        out = sh("bash", folder / "omarchy-layer.sh", "--root", isolated, "--brain", fake.url, "--app", fake.url, ok=False,
                 env=dict(environment(signers, f"http://127.0.0.1:{server.server_address[1]}"), TMPDIR=str(scratch)))
    finally:
        server.shutdown()
        server.server_close()
    assert "cannot download" in out and "Nothing was changed" in out, out
    assert files(isolated) == before and not list(scratch.iterdir())


def planted(folder, marker):
    """Python files a download folder might hold, each leaving a mark when it is run."""
    body = f"open({str(marker)!r}, 'a').write(__name__ + '\\n')\n"
    for rel in ("argparse.py", "json.py", "ygglayer/__init__.py", "ygglayer/install.py", "ygglayer/page.py"):
        (folder / rel).parent.mkdir(parents=True, exist_ok=True)
        (folder / rel).write_text(body)


def test_nothing_in_the_folder_it_is_run_from_is_ever_run(release, served, repo, isolated, fake, tmp_path):
    folder, signers, _ = release
    user_home(isolated)
    downloads, marker = tmp_path / "Downloads", tmp_path / "ran"
    downloads.mkdir()
    planted(downloads, marker)
    env = environment(signers, served(folder))
    command = shutil.copy(folder / "omarchy-layer.sh", downloads / "omarchy-layer.sh")
    root = ["--root", isolated, "--brain", fake.url, "--app", fake.url]
    sh("bash", command, *root, env=env, cwd=downloads)
    sh(isolated / ".local/bin/ygg-layer", "version", env=child_env(HOME=isolated, PYTHONPATH=".", PYTHONDONTWRITEBYTECODE="1"), cwd=downloads)
    sh("bash", command, "uninstall", "--root", isolated, env=env, cwd=downloads)
    sh(repo / "layer/install.sh", "install", *root, cwd=downloads)
    sh(repo / "layer/install.sh", "uninstall", "--root", isolated, cwd=downloads)
    sh(repo / "layer/package.sh", "--out", tmp_path / "again", cwd=downloads)
    assert not marker.exists(), marker.read_text()


def test_a_program_started_by_a_test_has_none_of_the_runners_folders(monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", "/made/up")
    monkeypatch.setenv("XDG_DATA_HOME", "/made/up")
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/made/up")
    out = sh("env")
    assert "XDG_" not in out and "DBUS_" not in out
