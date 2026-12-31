#!/usr/bin/env bash
# sim/hub-switch-real.sh — the switch rehearsal on REAL programs with a COPY of the live hub's config and state
# (spec §11; the approved plan's step 4, 12-14). G4.4 proves hub-units.sh's mechanics on stand-ins; this runs the
# same path the window runs, on this box, without touching anything live:
#
#   · "the VPS": a real v0.9 edge (`trunk ap`), a real v1 trunk (`trunk trunk`), trunk/deploy/sni-443.py v2 in front,
#     on 127.0.0.1 — the real ap.veraldar.org is never dialed (the bridge unit gets a hosts file, curl --resolve)
#   · "omarchy": 8 throwaway units hubrr-* from HUB_HOME/HUB_CONF/HUB_PV/HUB_SIM/HUB_ART under $STATE, R0 = the live
#     hub's current release (read-only), R1 = a release built from this tree (hub-units.sh release)
#   · config: the live $CONF files COPIED and rewritten (every live port and path; the model → the mock; LiveKit →
#     the rehearsal's own, never the live one); state: devices.json, roots.json, bridge-dtls.json … COPIED
#
# Steps: v0.9 baseline health → phase-1 prepare → import-v0 of the REAL roots.json (minus --drop ids) → phase-2
# prepare with the line import-v0 printed → route flip → switch-v1 (v1 health, the trunk sees omarchy online) →
# route back → rollback-v0 (v0.9 health, state byte for byte). At exit: every hubrr-* unit and process gone, the
# copied secrets deleted (logs kept, scrubbed of nothing — they hold no secrets).
#
#   sim/hub-switch-real.sh [--drop ID …]      exit 0 = every step PASS · 1 = a step failed · 2 = setup failed
# Ports 19171–19199 (OPS range, C7; G4.4 uses 19101–19126). Run with no ladder running (load).
set -uo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
DROP=()
while [ $# -gt 0 ]; do case $1 in --drop) DROP+=("$2"); shift 2 ;; *) echo "unknown $1"; exit 2 ;; esac; done

LIVE_CONF=$HOME/.config/yggdrasil/hub
LIVE_HUB=$HOME/.local/share/yggdrasil/hub
R0_DIR=$(readlink -f "$LIVE_HUB/current")
STATE=$HOME/.cache/trunk-v1/tmp/ops/real-$(date +%Y%m%d-%H%M%S)
P=hubrr
BRAIN_PORT=19171 LIB_PORT=19172 CCLIVE_PORT=19173 PUBLIC_PORT=19174 TAILNET_PORT=19175 VOICE_PORT=19176
BR_HTTP=19177 BR_RL=19178 BR_MEDIA=19179 WG_HTTP=19180 WG_UDP=19181 WG_RELAY=19182
LK_HTTP=19183 LK_TCP=19184 LK_UDP=19185 DOOR=19186 V0_AP=19187 V0_ICE=19188 V1_HTTP=19189 V1_TLS=19190 V1_ICE=19191
SITE=19192 MOCK=19193
for p in $(seq 19171 19193); do
  if ss -Hltn "sport = :$p" | grep -q . || ss -Hlun "sport = :$p" | grep -q .; then echo "port $p is taken — nothing started"; exit 2; fi
done
systemctl --user list-units --no-legend "$P-*" | grep -q . && { echo "$P-* units exist — nothing started"; exit 2; }

umask 077
mkdir -p "$STATE"/{vps/v0/tls,vps/v1/tls,vps/v1/cred,hub/state,hub/releases,conf,pv/data,pv/work,sim/stage,art,units} && chmod 700 "$STATE"
HUB=$STATE/hub CONF=$STATE/conf PV=$STATE/pv SIM=$STATE/sim ART=$STATE/art
UNITS=${XDG_RUNTIME_DIR:?}/systemd/user
LOG=$STATE/run.log
export HUB_HOME=$HUB HUB_CONF=$CONF HUB_UNITS=$UNITS HUB_PREFIX=$P HUB_PV=$PV HUB_SIM=$SIM HUB_ART=$ART
export HUB_BRAIN_PORT=$BRAIN_PORT HUB_LIBRARIAN_PORT=$LIB_PORT HUB_CCLIVE_PORT=$CCLIVE_PORT HUB_PUBLIC_PORT=$PUBLIC_PORT
export HUB_TAILNET_PORT=$TAILNET_PORT HUB_VOICE_PORT=$VOICE_PORT HUB_WG_HTTP=$WG_HTTP HUB_WG_UDP=$WG_UDP HUB_WG_RELAY=$WG_RELAY
export HUB_BACKUP=$STATE/backup.sh HUB_AP_URL=https://ap.veraldar.org:$DOOR HUB_RESOLVE="ap.veraldar.org:$DOOR:127.0.0.1"
# both: this box asks systemd-resolved before /etc/hosts (nsswitch `resolve [!UNAVAIL=return] files`), so a
# hosts file alone still sends the bridge to the real VPS (12-14 run 3: connect … timeout)
export HUB_BRIDGE_BINDS="$STATE/hosts:/etc/hosts $STATE/nsswitch.conf:/etc/nsswitch.conf" CURL_CA_BUNDLE=$STATE/ca-bundle.pem HUB_TEST_SKIP_GATE=1
HU=$ROOT/scripts/hub-units.sh
PIDS=()
PASS=0 FAIL=0
say() { printf '\n== %s\n' "$*" | tee -a "$LOG"; }
ok() { local l; if [ "$1" = 0 ]; then PASS=$((PASS + 1)); l="PASS $2"; else FAIL=$((FAIL + 1)); l="FAIL $2${3:+  [$3]}"; fi; echo "$l" | tee -a "$LOG"; }
run_hu() { "$@" >"$STATE/last" 2>&1; local rc=$?; cat "$STATE/last" >>"$LOG"; return $rc; }

cleanup() {
  local u
  for u in $(systemctl --user list-units --all --no-legend --plain "$P-*" 2>/dev/null | awk '{print $1}'); do
    systemctl --user disable --now "$u" >/dev/null 2>&1; systemctl --user stop "$u" >/dev/null 2>&1; rm -f "$UNITS/$u"
  done
  rm -f "$UNITS/$P-"*; systemctl --user daemon-reload >/dev/null 2>&1
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; wait 2>/dev/null
  # the copied secrets go; logs, gate-style results and the import output stay
  rm -rf "$CONF" "$HUB/state" "$STATE/vps/v1/cred" "$STATE/vps/v0/tls/key.pem" "$STATE/vps/v1/tls/key.pem" "$SIM/cc-live.token" 2>/dev/null
  find "$STATE" -name 'backup-v0-*' -o -name 'undone-v1-*' | xargs -r rm -rf
  echo "cleanup: units $(systemctl --user list-units --no-legend "$P-*" | wc -l) left · state $STATE (secrets removed)" | tee -a "$LOG"
}
trap cleanup EXIT

# ── 0. the release built from this tree (R1) and the live one (R0, read-only) ─────────────────────────────────
say "0. releases: R0 = live $(basename "$R0_DIR"), R1 = $(git -C "$ROOT" rev-parse --short=8 HEAD) built here"
ln -s "$R0_DIR" "$HUB/releases/R0"
R1=$("$HU" release 2>>"$LOG" | tail -n 1) || { echo "release failed (log $LOG)"; exit 2; }
[ -x "$HUB/releases/$R1/bin/trunk" ] || { echo "no R1 ($R1)"; exit 2; }
BIN=$HUB/releases/$R1/bin/trunk
ln -sfn "$HUB/releases/R0" "$HUB/current"

# ── 1. "the VPS": LiveKit (the rehearsal's own), v0.9 edge, v1 trunk, sni-443 v2 ─────────────────────────────
say "1. the VPS on 127.0.0.1: LiveKit, the v0.9 edge, the v1 trunk, sni-443 (route ap. → v0.9)"
printf '127.0.0.1 localhost\n::1 localhost\n127.0.0.1 ap.veraldar.org\n' >"$STATE/hosts"; chmod 644 "$STATE/hosts"
sed 's/^hosts:.*/hosts: files myhostname/' /etc/nsswitch.conf >"$STATE/nsswitch.conf"; chmod 644 "$STATE/nsswitch.conf"
LK_KEY=rehearsal$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n') LK_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
cat >"$STATE/vps/livekit.yaml" <<YAML
port: $LK_HTTP
bind_addresses: [127.0.0.1]
rtc: { tcp_port: $LK_TCP, udp_port: $LK_UDP, use_external_ip: false, node_ip: 127.0.0.1 }
keys: { $LK_KEY: $LK_SECRET }
logging: { level: warn }
YAML
"$HOME/.cache/trunk-rtc/livekit-server" --config "$STATE/vps/livekit.yaml" >"$STATE/vps/livekit.log" 2>&1 & PIDS+=($!)
V0_PIN=$("$BIN" ap-cert "$STATE/vps/v0/tls" ap.veraldar.org 127.0.0.1 | sed -n 's/^pin = "\([^"]*\)".*/\1/p')
TOKO=$("$BIN" ap-token); V0_TOK=$(sed -n 's/^token = "\([^"]*\)".*/\1/p' <<<"$TOKO"); V0_HASH=$(sed -n 's/^bridge_token_sha256 = "\([^"]*\)".*/\1/p' <<<"$TOKO")
cat >"$STATE/vps/v0/ap.toml" <<TOML
[ap]
listen = "127.0.0.1:$V0_AP"
cert_path = "$STATE/vps/v0/tls/cert.pem"
key_path = "$STATE/vps/v0/tls/key.pem"
bridge_token_sha256 = "$V0_HASH"
proxy_protocol = true

[[ap.tcp]]
name = "livekit-ice"
listen = "127.0.0.1:$V0_ICE"
TOML
"$BIN" ap -c "$STATE/vps/v0/ap.toml" >"$STATE/vps/v0/ap.log" 2>&1 & PIDS+=($!)
V1_PIN=$("$BIN" ap-cert "$STATE/vps/v1/tls" ap.veraldar.org 127.0.0.1 | sed -n 's/^pin = "\([^"]*\)".*/\1/p')
"$BIN" trunk-kek "$STATE/vps/v1/cred/trunk-kek" >/dev/null
cat >"$STATE/vps/v1/trunk.toml" <<TOML
public_url = "https://ap.veraldar.org:$DOOR"
listen_http = "127.0.0.1:$V1_HTTP"
listen_tls = "127.0.0.1:$V1_TLS"
cert_path = "$STATE/vps/v1/tls/cert.pem"
key_path = "$STATE/vps/v1/tls/key.pem"
proxy_protocol = true
listen_ice = "127.0.0.1:$V1_ICE"
trusted_proxies = ["127.0.0.1/32"]
db = "$STATE/vps/v1/trunk.db"
state_dir = "$STATE/vps/v1"
cred_dir = "$STATE/vps/v1/cred"
ctl_socket = "$STATE/vps/v1/ctl.sock"
rp_id = "veraldar.org"
origins = ["https://ap.veraldar.org:$DOOR"]
ice_owner_from = ["127.0.0.1/32"]
TOML
TRUNK_TEST_FAST=1 "$BIN" trunk -c "$STATE/vps/v1/trunk.toml" >"$STATE/vps/v1/trunk.log" 2>&1 & PIDS+=($!)
cat "$STATE/vps/v0/tls/cert.pem" "$STATE/vps/v1/tls/cert.pem" >"$STATE/ca-bundle.pem"
sni_conf() { # v0 | v1
  if [ "$1" = v0 ]; then
    printf 'listen 127.0.0.1:%s\nroute ap.veraldar.org 127.0.0.1:%s proxy\nice 127.0.0.1:%s\ndefault 127.0.0.1:%s\n' $DOOR $V0_AP $V0_ICE $SITE
  else
    printf 'listen 127.0.0.1:%s\nroute ap.veraldar.org 127.0.0.1:%s proxy\nice 127.0.0.1:%s\nice_owner http://127.0.0.1:%s/t/ice/owner 127.0.0.1:%s 200ms\ndefault 127.0.0.1:%s\n' \
      $DOOR $V1_TLS $V0_ICE $V1_HTTP $V1_ICE $SITE
  fi >"$STATE/vps/sni-443.conf"
}
sni_conf v0
SNI443_STATS=off python3 -u "$ROOT/trunk/deploy/sni-443.py" -c "$STATE/vps/sni-443.conf" >"$STATE/vps/sni-443.log" 2>&1 & SNI=$!; PIDS+=($SNI)
python3 "$ROOT/root/mock/mock_upstream.py" $MOCK >"$STATE/mock.log" 2>&1 & PIDS+=($!)
for _ in $(seq 50); do curl -sf -m 1 "http://127.0.0.1:$V1_HTTP/t/state" >/dev/null && break; sleep 0.2; done
curl -sf -m 2 "http://127.0.0.1:$V1_HTTP/t/state" | grep -q '"claimed":false' || { echo "v1 trunk did not start (log $STATE/vps/v1/trunk.log)"; exit 2; }
ok 0 "the VPS is up: v1 trunk fresh, v0.9 edge, sni-443 v2, LiveKit (keys of its own)"

# ── 2. "omarchy": the live config and state, copied and rewritten ─────────────────────────────────────────────
say "2. omarchy's config + state copied from the live hub, every live port and path rewritten"
for f in app-public.env app-tailnet.env brain.env bridge-public.toml voice-agent.env wg-hub.toml wg-hub.key wg-hub.key.pub peer-token admin-token; do
  [ -f "$LIVE_CONF/$f" ] && cp "$LIVE_CONF/$f" "$CONF/$f"
done
for f in devices.json devices-tailnet.json roots.json bridge-dtls.json .console.json joins-pending.json; do
  [ -f "$LIVE_HUB/state/$f" ] && cp "$LIVE_HUB/state/$f" "$HUB/state/$f"
done
ln -s "$LIVE_HUB/state/voice-venv" "$HUB/state/voice-venv"     # read-only: the venv the live agent runs
[ -f "$HOME/.cache/root-sim/stage/yggdrasil-profiles.json" ] && cp "$HOME/.cache/root-sim/stage/yggdrasil-profiles.json" "$SIM/stage/"
[ -f "$HOME/.cache/root-sim/preview/agents.json" ] && cp "$HOME/.cache/root-sim/preview/agents.json" "$PV/agents.json"
CCT=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'); printf '%s\n' "$CCT" >"$SIM/cc-live.token"
python3 - "$CONF" "$STATE" "$HOME" "$LK_KEY" "$LK_SECRET" "$V0_PIN" "$V0_TOK" "$CCT" <<'PY' >>"$LOG" 2>&1 || { echo "config rewrite failed (log $LOG)"; exit 2; }
import os, re, sys
conf, state, home, lk_key, lk_secret, v0_pin, v0_tok, cct = sys.argv[1:]
hub, pv, sim, art = (os.path.join(state, d) for d in ("hub", "pv", "sim", "art"))
port = {4101: 19171, 4310: 19172, 4320: 19173, 4502: 19174, 8101: 19175, 18084: 19176, 4503: 19177, 4504: 19178,
        4505: 19179, 4506: 19180, 4507: 19181, 4508: 19182, 7880: 19183, 7881: 19184}
paths = [(f"{home}/.config/yggdrasil/hub", conf), (f"{home}/.local/share/yggdrasil/hub", hub),
         (f"{home}/.cache/root-sim/preview", pv), (f"{home}/Work/root-coord-pwa/artifacts", art)]
def sub(t):
    for a, b in paths:
        t = t.replace(a, b)
    t = re.sub(re.escape(home) + r"/\.cache/root-sim/(?!_venv)", sim + "/", t)
    t = t.replace("192.168.50.2", "127.0.0.1")
    t = re.sub(r"(127\.0\.0\.1:)(\d+)\b", lambda m: m.group(1) + str(port.get(int(m.group(2)), m.group(2))), t)
    t = re.sub(r"(https|wss)://ap\.veraldar\.org(?![:\w.])", r"\1://ap.veraldar.org:19186", t)
    t = re.sub(r"wss://omarchy\.[\w.-]+/livekit", "ws://127.0.0.1:19183", t)
    return t
def setkv(t, k, v):
    line = f"{k}={v}"
    return re.sub(rf"^{k}=.*$", line, t, flags=re.M) if re.search(rf"^{k}=", t, re.M) else t.rstrip("\n") + "\n" + line + "\n"
for f in ("app-public.env", "app-tailnet.env", "voice-agent.env", "brain.env", "bridge-public.toml", "wg-hub.toml"):
    p = os.path.join(conf, f)
    t = sub(open(p).read())
    if f.endswith(".env"):
        for k in ("LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"):
            if re.search(rf"^{k}=", t, re.M):
                t = setkv(t, k, lk_key if k.endswith("KEY") else lk_secret)
        # bare ports (12-14: PORT=4502 slipped through and the rehearsal app tried the live port)
        kv = {"app-public.env": ("PORT", 19174), "app-tailnet.env": ("PORT", 19175), "voice-agent.env": ("AGENT_HTTP_PORT", 19176)}.get(f)
        if kv:
            t = setkv(t, *kv)
        if re.search(r"^CC_LIVE_TOKEN_FILE=", t, re.M):
            t = setkv(t, "CC_LIVE_TOKEN_FILE", os.path.join(sim, "cc-live.token"))
    if f == "brain.env":      # the model: the mock, never the paid API; the brain's own dirs under $STATE
        for k, v in (("YGG_UPSTREAM_BASE_URL", "http://127.0.0.1:19193"), ("YGG_UPSTREAM_API_KEY", "mock"), ("YGG_UPSTREAM_MODEL", "mock"),
                     ("YGG_UPSTREAM_STYLE", "anthropic"), ("YGG_MODELS", "mock"), ("YGG_VISION_MODELS", "mock"),
                     ("YGG_OPENCODE_XDG_DATA", os.path.join(pv, "xdg-data")), ("YGG_OPENCODE_XDG_CONFIG", os.path.join(pv, "xdg-config")),
                     ("YGG_HARNESS_HELPER_TOKEN", cct), ("YGG_PROFILES", os.path.join(pv, "agents.json")),
                     ("YGG_ROOT_NOTE", '"the switch rehearsal (sim/hub-switch-real.sh): a copy of omarchy, nothing live"')):
            t = setkv(t, k, v)
    if f == "bridge-public.toml":   # the rehearsal edge's pin and token, never the live ones
        t = re.sub(r'(?m)^(\s*pin\s*=\s*)"[^"]*"', rf'\1"{v0_pin}"', t)
        t = re.sub(r'(?m)^(\s*token\s*=\s*)"[^"]*"', rf'\1"{v0_tok}"', t)
    open(p, "w").write(t)
# nothing may still name a live port or a live writable path
bad = []
live_ports = "|".join(str(p) for p in port)
for f in os.listdir(conf):
    p = os.path.join(conf, f)
    if not os.path.isfile(p) or f.endswith((".key", ".pub")) or f in ("peer-token", "admin-token"):
        continue
    for n, line in enumerate(open(p), 1):
        if re.search(rf"(127\.0\.0\.1|localhost|192\.168\.50\.2|0\.0\.0\.0):({live_ports})\b", line) or \
           re.search(rf"^\s*[A-Za-z_]+\s*=\s*\"?({live_ports})\"?\s*$", line) or \
           re.search(r"/\.config/yggdrasil/hub|/\.local/share/yggdrasil/hub|root-sim/preview|root-coord-pwa/artifacts|wss://omarchy\.|api\.z\.ai", line) or \
           re.search(r"(https|wss)://ap\.veraldar\.org(?![:\w.])", line):
            bad.append(f"{f}:{n}")
print("rewrite: leaks", bad)
sys.exit(1 if bad else 0)
PY
ok 0 "config copied; no file names a live port, a live path, the live LiveKit or the paid model (rewrite: leaks [])"
mkdir -p "$PV/xdg-data" "$PV/xdg-config"
cat >"$STATE/backup.sh" <<EOF
#!/usr/bin/env bash
b="$STATE/data-backups/\$(date +%Y%m%d-%H%M%S)-\$\$"; mkdir -p "\$b" && tar -C "$PV" -czf "\$b/data.tgz" data && echo "backup: \$b (rehearsal)"
EOF
chmod 700 "$STATE/backup.sh"
STATE_V0_SHA=$(cd "$HUB/state" && find . -maxdepth 1 -type f | LC_ALL=C sort | xargs -r sha256sum)

# ── 3. the v0.9 baseline: today's health on the copied config ────────────────────────────────────────────────
say "3. v0.9 baseline: 8 $P-* units on R0 (the live release) with the copied config"
run_hu "$HU" render || { echo "render failed (log $LOG)"; exit 2; }
for u in brain librarian cclive voice-agent app app-tailnet bridge wg; do systemctl --user enable -q --now "$P-$u.service" >>"$LOG" 2>&1; done
systemctl --user disable -q --now "$P-trunk-report.timer" "$P-trunk-watch.timer" "$P-release-plan.timer" 2>/dev/null
# the live hub's [MAIN] lives in its data; the copy starts on scratch data, so it gets one the way the app makes it
for _ in $(seq 1 30); do curl -sf -m 2 -o /dev/null http://127.0.0.1:19171/root && break; sleep 1; done
curl -sf -m 10 -o /dev/null -H 'content-type: application/json' -d '{"title":"[MAIN]"}' http://127.0.0.1:19171/session || echo "  (could not seed [MAIN])"
run_hu env HUB_HEALTH=v0 "$HU" health; rc=$?
ok $rc "v0.9 health on the live release + the copied config (ap. / → 200 through the real bridge and edge)" "$(grep FAIL "$STATE/last" | tr '\n' ' ')"

# ── 4. the window: claim, phase-1 prepare, import, phase-2 prepare, flip, switch ─────────────────────────────
say "4. claim → prepare (phase 1) → import-v0 (the REAL roots.json${DROP[*]:+ minus ${DROP[*]}}) → prepare (phase 2) → flip → switch-v1"
TRUNK_TEST_FAST=1 "$BIN" trunk-rig seed-admin -c "$STATE/vps/v1/trunk.toml" --device dev_rehearsal >>"$LOG" 2>&1
CTL() { "$BIN" trunk-ctl -c "$STATE/vps/v1/trunk.toml" "$@"; }
ok "$(CTL state | grep -q '"claimed":true'; echo $?)" "the v1 trunk is claimed (rig admin; the owner's real claim is V11-5 / the storyboard)"
run_hu "$HU" switch-v1 --prepare "$R1"; rc=$?
ok "$([ $rc = 0 ] && [ -s "$CONF/v1/root.key.pub" ] && [ ! -e "$CONF/v1/bridge-public.toml" ]; echo $?)" "phase 1: omarchy's root key + the import inputs, nothing rendered"
WG_PUB=$(cat "$CONF/wg-hub.key.pub") ROOT_PUB=$(cat "$CONF/v1/root.key.pub")
PEER_SHA=$(sed -n 's/^YGG_PEER_TOKEN=//p' "$CONF/brain.env" | tail -1 | tr -d '\n' | sha256sum | cut -d' ' -f1)
python3 - "$HUB/state/roots.json" "$STATE/vps/roots-import.json" "${DROP[@]}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); drop = set(sys.argv[3:])
d["roots"] = [r for r in d["roots"] if r.get("id") not in drop]
json.dump(d, open(sys.argv[2], "w"))
PY
CTL import-v0 --roots "$STATE/vps/roots-import.json" --dtls "$HUB/state/bridge-dtls.json" --hub-name omarchy --hub-wg-pub "$WG_PUB" \
  --hub-root-pub "$ROOT_PUB" --hub-peer-token-sha256 "$PEER_SHA" >"$STATE/import.out" 2>&1; rc=$?
cat "$STATE/import.out" | tee -a "$LOG"
ok "$([ $rc = 0 ] && grep -q '^imported: omarchy' "$STATE/import.out"; echo $?)" "import-v0 of the real roots.json: $(grep -o '+ [0-9]* v0.9 joined root(s)[^;]*' "$STATE/import.out")"
LINE=$(sed -n 's/.*hub-units.sh switch-v1 --prepare <v1-release> //p' "$STATE/import.out")
# shellcheck disable=SC2086
run_hu "$HU" switch-v1 --prepare "$R1" $LINE; rc=$?
# the rehearsal's trunk has a self-signed certificate: the bridge pins it (ap.veraldar.org has a CA's)
python3 - "$CONF/v1/bridge-public.toml" "$V1_PIN" <<'PY'
import re, sys
p, pin = sys.argv[1:]; t = open(p).read()
t = re.sub(r'(?m)^(\[trunk\]\n)', rf'\1pin = "{pin}"\n', t, count=1); open(p, "w").write(t)
PY
ok "$([ $rc = 0 ] && grep -q '^\[trunk\]' "$CONF/v1/bridge-public.toml" && grep -qx 'BIFROST_AUTH=trunk' "$CONF/v1/app-public.env" && [ "$(cat "$CONF/v1/root.key.pub")" = "$ROOT_PUB" ]; echo $?)" "phase 2 with the line import-v0 printed: \$CONF/v1 rendered, the root key the import named"
sni_conf v1; kill -HUP "$SNI"; sleep 0.5
ok "$(curl -s --resolve ap.veraldar.org:$DOOR:127.0.0.1 "https://ap.veraldar.org:$DOOR/t/state" | grep -q '"claimed":true'; echo $?)" "the flip: ap. → the v1 trunk (SIGHUP)"
run_hu "$HU" switch-v1 "$R1"; rc=$?
ok $rc "switch-v1 on the real release: v1 health (ap. /t/state claimed, / → /login, the bridge's trunk link up)" "$(grep -E 'FAIL|failed' "$STATE/last" | head -5 | tr '\n' ' ')"
ok "$(CTL roots list | python3 -c 'import json,sys; r=[json.loads(l) for l in sys.stdin if l.strip()]; sys.exit(0 if any(x.get("id")=="omarchy" and x.get("online") for x in r) else 1)'; echo $?)" "the trunk: omarchy online with its new key"
CTL roots list >"$STATE/roots-after.jsonl" 2>&1
WAITING=$(python3 -c 'import json,sys; print(",".join(x["id"] for x in (json.loads(l) for l in open(sys.argv[1]) if l.strip()) if x["id"]!="omarchy" and not x.get("online") and not x.get("revoked_at")))' "$STATE/roots-after.jsonl")
ok "$([ -n "$WAITING" ]; echo $?)" "the joined roots are in, offline until each rebinds: $WAITING"
STATE_V1_SHA=$(cd "$HUB/state" && find . -maxdepth 1 -type f ! -name trunk-state.json | LC_ALL=C sort | xargs -r sha256sum)
ok "$([ "$STATE_V0_SHA" = "$STATE_V1_SHA" ]; echo $?)" "v0.9 state files untouched in v1 (devices.json, roots.json, bridge-dtls.json …)"

# ── 5. rollback: the route first, then rollback-v0 ──────────────────────────────────────────────────────────
say "5. rollback: route back → rollback-v0 to R0 → today's health"
BK=$(ls -d "$CONF"/backup-v0-* 2>/dev/null | tail -n 1)
sni_conf v0; kill -HUP "$SNI"; sleep 0.5
run_hu "$HU" rollback-v0 R0 "$BK"; rc=$?
ok $rc "rollback-v0 R0: today's v0.9 health on the live release again" "$(grep -E 'FAIL|!!' "$STATE/last" | head -5 | tr '\n' ' ')"
STATE_BACK_SHA=$(cd "$HUB/state" && find . -maxdepth 1 -type f | LC_ALL=C sort | xargs -r sha256sum)
ok "$([ "$STATE_V0_SHA" = "$STATE_BACK_SHA" ]; echo $?)" "state/ byte for byte as before the switch"

printf '\nREAL-SWITCH: %s passed, %s failed · %s\n' "$PASS" "$FAIL" "$STATE" | tee -a "$LOG"
[ "$FAIL" = 0 ]
