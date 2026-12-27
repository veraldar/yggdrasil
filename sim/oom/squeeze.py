#!/usr/bin/python3
"""Takes memory until more than 92 % of memory and of swap is used, keeps it there for 12 s, and says how long it was over
90 % of both: what systemd-oomd's swap rule looks at."""
import time


def used():
    m = {l.split(":")[0]: int(l.split()[1]) for l in open("/proc/meminfo")}
    return 100 * (1 - m["MemAvailable"] / m["MemTotal"]), 100 * (1 - m["SwapFree"] / m["SwapTotal"])


b, over, last, end, top = [], 0.0, time.time(), time.time() + 150, (0, 0)
said = 0
while time.time() < end and over < 12:
    m, s = used()
    now = time.time()
    if now - said > 5:
        said = now
        print(f"  … memory {m:.0f} %, swap {s:.0f} %, {len(b) * 16} MB", flush=True)
    if m > 90 and s > 90:
        over += now - last
        top = max(top, (s, m))
    last = now
    if m < 92 or s < 92.5:  # (memory is full long before the swap: only more of it makes the kernel swap)
        b.append(b"x" * (16 << 20))  # (nothing here compresses: no zram, no zswap)
    else:
        time.sleep(0.1)
print(f"  {'held' if over >= 10 else 'NOT HELD'}: {over:.0f} s over 90 % of both (memory {top[1]:.0f} %, swap {top[0]:.0f} %), took {len(b) * 16} MB", flush=True)
