#!/usr/bin/env bash
# voice-wheels.sh DIR — the walk's offline "PyPI": every wheel the voice step installs (the speech server's and the
# voice agent's dependencies, plus pip/setuptools/wheel and get-pip.py), fetched once on a machine WITH internet,
# in a Debian 12 container (the computer's own python 3.11, x86_64), so the walk's computer — which has no way out —
# installs them with PIP_FIND_LINKS/PIP_NO_INDEX exactly as a person with a mirror would.
set -euo pipefail
OUT=${1:?usage: voice-wheels.sh DIR}
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=${WALK_REPO:-$(cd "$HERE/../.." && pwd)}
[ -s "$OUT/.complete" ] && exit 0
mkdir -p "$OUT"
cat >"$OUT/.inner.sh" <<'INNER'
set -e; export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null; apt-get install -y -qq python3 python3-venv curl ca-certificates >/dev/null 2>&1
python3 -m venv /v && /v/bin/pip install -q -U pip >/dev/null
# the agent's dependencies exactly as root.sh reads them from pyproject.toml (minus the unused turn-detector plugin)
sed -n '/^dependencies = \[/,/^\]/p' /pyproject.toml | sed -n 's/^ *"\(.*\)",\{0,1\}$/\1/p' | sed 's/,turn-detector//; s/\[turn-detector,/[/' >/tmp/agent-deps.txt
/v/bin/pip download -q --only-binary=:all: -d /out pip setuptools wheel -r /edge-requirements.txt -r /tmp/agent-deps.txt
curl -fsSL -o /out/get-pip.py https://bootstrap.pypa.io/get-pip.py
touch /out/.complete
INNER
docker run --rm -v "$OUT:/out" -v "$ROOT/edge/requirements.txt:/edge-requirements.txt:ro" -v "$ROOT/branch/voice/pyproject.toml:/pyproject.toml:ro" \
  debian:12 bash /out/.inner.sh
rm -f "$OUT/.inner.sh"
du -sh "$OUT" | cut -f1
