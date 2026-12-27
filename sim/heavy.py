"""Heavy jobs run one at a time, each inside a memory limit (scripts/heavy.sh; R1227-9).

    import heavy; heavy.alone()        first thing in a python gate's main: goes on under scripts/heavy.sh
    [..., *heavy.unit_args(), ...]     in a `systemd-run --user` the gate makes: its unit counts in the same limit
    with heavy.alone_here():           where the process cannot be replaced (a pytest fixture): the same one-at-a-time lock,
                                       and what it starts goes through heavy.capped(cmd) for the limit
"""
import contextlib, fcntl, os, shutil, sys, time

HEAVY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "heavy.sh")


def alone():
    if not os.environ.get("YGG_HEAVY"):
        os.execv(HEAVY, [HEAVY, "-n", os.path.basename(sys.argv[0]), "--", sys.executable, *sys.argv])


def unit_args():
    return ["--slice=app-heavy.slice"] if os.environ.get("YGG_HEAVY") else []


def capped(cmd, mem="4G", swap="512M"):
    """`cmd` in a scope of its own with a memory limit; as it is where there is no user systemd, or inside a heavy job"""
    if os.environ.get("YGG_HEAVY") or not shutil.which("systemd-run") or not os.path.isdir(f"/run/user/{os.getuid()}/systemd"):
        return cmd
    return ["systemd-run", "--user", "--scope", "-q", "--collect", "--slice=app-heavy.slice", "-p", f"MemoryMax={mem}", "-p", f"MemorySwapMax={swap}", *cmd]


@contextlib.contextmanager
def alone_here(name):
    run = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    if os.environ.get("YGG_HEAVY") or not os.path.isdir(run):
        yield
        return
    with open(os.path.join(run, "ygg-heavy.lock"), "a") as f:  # scripts/heavy.sh's
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            by = open(f.name + ".by").read().strip() if os.path.exists(f.name + ".by") else "unknown"
            print(f"heavy: {name} waits: one heavy job at a time. Running now: {by}", file=sys.__stderr__, flush=True)
            fcntl.flock(f, fcntl.LOCK_EX)
        with open(f.name + ".by", "w") as by:
            by.write(f"{name}, pid {os.getpid()}, since {time.strftime('%H:%M:%S')}\n")
        yield
