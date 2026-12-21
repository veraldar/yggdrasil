#!/usr/bin/env bash
# no-zai-test.sh — z.ai must not be a default upstream, vision or voice model (12-21 R1221-2: the plan is gone,
# 1210 errors). Two parts:
#   A. sim/brain-up.sh's resolved upstream (SIM_DRY=1, nothing started): the real upstream (no
#      SIM_UPSTREAM_BASE_URL) is the Mac oMLX qwen4 over the openai dialect, with no z.ai / glm in it; a mock
#      (SIM_UPSTREAM_BASE_URL set) keeps the old anthropic/glm defaults, so the mock-driven sims are unaffected.
#   B. a root's files (default: the home root's ~/.config/yggdrasil): brain.env YGG_UPSTREAM_BASE_URL/MODEL/
#      YGG_MODELS/YGG_VISION_MODELS, voice-agent.env VOICE_MODEL, providers.json (no z.ai provider, no glm
#      fallback). NOZAI_HUB=<dir with brain.env + voice-agent.env> NOZAI_PROVIDERS=<providers.json> to point it
#      elsewhere; NOZAI_SKIP_LIVE=1 skips B (a machine that is not the home root).
# Exit 0 = all pass. Needs the sim's ~/.config/yggdrasil/yggdrasil.env (brain-up.sh sources it).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); fail=0
ok()  { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }
re='z\.ai|zai|glm'
N=nozai-defaults-$$; D="$HOME/.cache/root-sim/$N"; trap 'rm -rf "$D"' EXIT
dry() { env -u SIM_UPSTREAM_BASE_URL -u SIM_UPSTREAM_STYLE -u SIM_UPSTREAM_KEY_FILE -u SIM_MODEL -u SIM_MODELS -u SIM_VISION "$@" SIM_DRY=1 "$HERE/brain-up.sh" "$N" 1 /bin/true 2>&1; }
a=$(dry)
echo "$a" | grep -q '^base=http://.*:8000/v1$'      && ok "A real upstream = oMLX (:8000/v1)" || bad "A real upstream base: $a"
echo "$a" | grep -q '^style=openai$'                 && ok "A real upstream speaks openai"      || bad "A style: $a"
echo "$a" | grep -q '^model=qwen4-35b-uncensored$'   && ok "A default model qwen4"              || bad "A model: $a"
echo "$a" | grep -q '^vision=qwen4-35b-uncensored$'  && ok "A vision model qwen4"               || bad "A vision: $a"
echo "$a" | grep -qiE "$re"                          && bad "A names z.ai/glm: $a"              || ok "A no z.ai / glm in the real-upstream defaults"
m=$(dry SIM_UPSTREAM_BASE_URL=http://127.0.0.1:9)
# a mock keeps what the script did before: the style yggdrasil.env names (anthropic if none) and the glm-* names
fs=$(set +u; set -a; . "$HOME/.config/yggdrasil/yggdrasil.env" 2>/dev/null; echo "${YGG_UPSTREAM_STYLE:-anthropic}")
echo "$m" | grep -q "^style=$fs\$" && echo "$m" | grep -q '^model=glm-5.3-flash$' && ok "A a mock upstream keeps the old defaults (style $fs from yggdrasil.env, glm names)" || bad "A mock arm (want style $fs): $m"
if [ "${NOZAI_SKIP_LIVE:-0}" != 1 ]; then
  H=${NOZAI_HUB:-$HOME/.config/yggdrasil/hub}; P=${NOZAI_PROVIDERS:-$HOME/.config/yggdrasil/providers.json}
  val() { grep -E "^$2=" "$1" 2>/dev/null | tail -1 | cut -d= -f2-; }
  for k in YGG_UPSTREAM_BASE_URL YGG_UPSTREAM_MODEL YGG_MODELS YGG_VISION_MODELS; do
    v=$(val "$H/brain.env" $k); [ -n "$v" ] || { bad "B brain.env $k is not set"; continue; }
    echo "$v" | grep -qiE "$re" && bad "B brain.env $k=$v is on z.ai/glm" || ok "B brain.env $k=$v"
  done
  v=$(val "$H/voice-agent.env" VOICE_MODEL); [ -n "$v" ] || bad "B voice-agent.env VOICE_MODEL is not set"
  echo "$v" | grep -qiE "$re" && bad "B voice-agent.env VOICE_MODEL=$v is on z.ai/glm" || ok "B voice-agent.env VOICE_MODEL=$v"
  if [ -f "$P" ]; then
    python3 -I - "$P" <<'PY' && ok "B providers.json: no z.ai provider, no glm fallback" || bad "B providers.json names z.ai/glm"
import json,re,sys
d=json.load(open(sys.argv[1])); r=re.compile(r"z\.ai|zai|glm",re.I)
hit=[k for k,v in d.get("provider",{}).items() if r.search(k) or r.search(json.dumps(v))]+[f for f in d.get("fallback",[]) if r.search(f)]
sys.exit(1 if hit else 0)
PY
  fi
fi
[ $fail = 0 ] && echo "PASS" || echo "FAILED"; exit $fail
