#!/usr/bin/env python3
"""role-prompt-hashes.py — the BUILTIN_PROMPT_HASHES table of root/src/profiles.rs, from git history.

Every text a built-in role's `prompt` / `prompt_lite` has ever shipped with (the *_PROMPT / *_LITE
constants of root/src/profiles.rs in every commit that touched it, plus the working tree), as the
brain hashes it (`prompt_hash`): the runtime text (Rust `\\` line joins, escapes), trimmed, without
the " The artifacts folder: <dir>/" suffix review and marketer add at run time; sha256, first 16 hex.

    scripts/role-prompt-hashes.py [REPO]     prints the Rust table body to paste

An agents file holding one of these texts holds no choice of the owner's (the agent editor used to
save a role's whole entry): the brain drops it on load and the role reads the current built-in.
"""
import hashlib, re, subprocess, sys

REPO = sys.argv[1] if len(sys.argv) > 1 else "."
FILE = "root/src/profiles.rs"
ROLE = {
    "COORDINATOR_PROMPT": ("coordinator", "prompt"), "COORDINATOR_LITE": ("coordinator", "prompt_lite"),
    "LEAD_PROMPT": ("lead", "prompt"), "LEAD_LITE": ("lead", "prompt_lite"),
    "LEAD_TOOLS_PROMPT": ("lead", "prompt"), "LEAD_TOOLS_LITE": ("lead", "prompt_lite"),
    "BUILD_PROMPT": ("build", "prompt"), "BUILD_LITE": ("build", "prompt_lite"),
    "FIX_PROMPT": ("fix", "prompt"), "FIX_LITE": ("fix", "prompt_lite"),
    "RESEARCH_PROMPT": ("research", "prompt"), "REVIEW_PROMPT": ("review", "prompt"),
    "INTEGRATOR_PROMPT": ("integrator", "prompt"), "INTEGRATOR_LITE": ("integrator", "prompt_lite"),
    "MARKETER_PROMPT": ("marketer", "prompt"), "MARKETER_LITE": ("marketer", "prompt_lite"),
}


def runtime(body):
    body = re.sub(r"\\\n[ \t]*", "", body)
    return re.sub(r'\\(["\\n])', lambda m: {"n": "\n"}.get(m.group(1), m.group(1)), body)


def key(text):
    return re.sub(r" The artifacts folder: [^\n]*/$", "", text.strip())


def git(*a):
    return subprocess.run(["git", "-C", REPO, *a], capture_output=True, text=True, check=True).stdout


revs = git("log", "--format=%h", "--follow", "--", FILE).split()
sources = [git("show", f"{h}:{FILE}") for h in revs] + [open(f"{REPO}/{FILE}").read()]
seen = {}
for src in sources:
    for m in re.finditer(r'pub const ([A-Z_]+): &str = "(.*?)";\n', src, re.S):
        if m.group(1) in ROLE:
            h = hashlib.sha256(key(runtime(m.group(2))).encode()).hexdigest()[:16]
            seen.setdefault((*ROLE[m.group(1)], h), True)
    # a text that is another one by name (`X_LITE: &str = X_PROMPT;`)
    for m in re.finditer(r'pub const ([A-Z_]+): &str = ([A-Z_]+);\n', src):
        of = re.search(rf'pub const {m.group(2)}: &str = "(.*?)";\n', src, re.S)
        if m.group(1) in ROLE and of:
            seen.setdefault((*ROLE[m.group(1)], hashlib.sha256(key(runtime(of.group(1))).encode()).hexdigest()[:16]), True)
for role, k, h in sorted(seen):
    print(f'    ("{role}", "{k}", "{h}"),')
