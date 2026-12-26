#!/usr/bin/env bash
# mac-gpu.sh <outdir>: the emotion scenes on a real GPU, in a headless Chrome on another machine that opens THIS rig's app through a tunnel.
# Polite by rule (skin lead 12-26): headless=new only, one browser, ≤ 10 minutes in total, waits until the machine's models and speech are
# quiet, stops at once when one starts, its own folder and its own PID, nothing asked of the machine's own services.
#   env: SLOT RIG PW as for emotions.cjs · MAC=mac-hub · PACK_VANTA, YGG_SKIN · UNTIL=<epoch s, give up waiting> · CELLS="skin:look:mode …"
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); OUT=${1:?outdir}; MAC=${MAC:-mac-hub}; SLOT=${SLOT:-0}
APP_P=$((8300 + 100 * SLOT)); LK_P=$((4303 + 100 * SLOT)); LKT_P=$((4306 + 100 * SLOT)); DBG=$((19222 + SLOT)); CAP=${CAP:-540}
UNTIL=${UNTIL:-$(($(date +%s) + 3600))}
CELLS=${CELLS:-"blob::text vanta::text vanta:silver:text blob::free vanta::free vanta:silver:free"}
mkdir -p "$OUT"; say() { echo "$(date +%T) $*"; }
# busy = the GPU is drawn on or the model server / a speech process works (ps -o pcpu on macOS decays over a few seconds)
probe='for i in 1 2 3 4 5 6; do g=$(ioreg -r -d 1 -c IOAccelerator | grep -o "\"Device Utilization %\"=[0-9]*" | cut -d= -f2 | head -1); m=$(ps -axo pcpu,command | grep -E "omlx-server|speech|whisper|tts|kokoro|mlx" | grep -v grep | awk "{s+=\$1} END {print int(s)}"); echo "$g ${m:-0}"; sleep 2; done'
quiet=0
while [ $quiet -lt 3 ]; do
  [ "$(date +%s)" -lt "$UNTIL" ] || { say "NOT MEASURED: that machine was never quiet"; exit 3; }
  r=$(timeout 40 ssh -o ConnectTimeout=8 "$MAC" "$probe" 2>/dev/null) || r=""
  if [ -n "$r" ] && echo "$r" | awk '$1>20||$2>25{b=1} END{exit b}'; then quiet=$((quiet + 1)); say "quiet $quiet/3"; else [ $quiet -gt 0 ] && say "busy again"; quiet=0; echo "$r" | tail -1 > "$OUT/last-busy"; sleep 45; fi
done
python3 - "$OUT/silence.wav" <<'P'
import sys, wave
w = wave.open(sys.argv[1], 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(48000); w.writeframes(b'\0' * 96000); w.close()
P
ssh "$MAC" 'mkdir -p ~/ygg-emotions-gpu' && scp -q "$OUT/silence.wav" "$MAC:ygg-emotions-gpu/silence.wav" || { say "NOT MEASURED: no way in"; exit 3; }
# the browser lives as long as this ssh: its shell starts it, prints its PID, watches the machine and stops that PID — on a model, on the cap, or when we go
ssh -o ExitOnForwardFailure=yes -L $DBG:127.0.0.1:$DBG -R $APP_P:127.0.0.1:$APP_P -R $LK_P:127.0.0.1:$LK_P -R $LKT_P:127.0.0.1:$LKT_P "$MAC" "bash -s" > "$OUT/mac.log" 2>&1 <<M &
exe="\$(ls -d ~/Library/Caches/ms-playwright/chromium-1259/chrome-mac*/*.app)/Contents/MacOS/Google Chrome for Testing"
"\$exe" --headless=new --remote-debugging-port=$DBG --user-data-dir=\$HOME/ygg-emotions-gpu/profile --no-first-run --no-default-browser-check --ignore-gpu-blocklist --enable-gpu-rasterization \
  --autoplay-policy=no-user-gesture-required --use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=\$HOME/ygg-emotions-gpu/silence.wav --enable-precise-memory-info about:blank >/dev/null 2>&1 &
pid=\$!; trap 'kill \$pid 2>/dev/null' EXIT HUP TERM; echo "chrome pid \$pid"; hot=0; t0=\$(date +%s)
while kill -0 \$pid 2>/dev/null; do
  m=\$(ps -axo pcpu,command | grep -E "omlx-server|speech|whisper|tts|kokoro|mlx" | grep -v grep | awk '{s+=\$1} END {print int(s)}')
  [ "\${m:-0}" -gt 40 ] && hot=\$((hot+1)) || hot=0
  [ \$hot -ge 2 ] && { echo "a model works (\$m %): stopped"; kill \$pid; break; }
  [ \$((\$(date +%s) - t0)) -ge $CAP ] && { echo "time is up: stopped"; kill \$pid; break; }
  [ -f ~/ygg-emotions-gpu/stop ] && { echo "done: stopped"; kill \$pid; break; }
  sleep 2
done
wait \$pid 2>/dev/null; sleep 1; rm -rf ~/ygg-emotions-gpu; echo "folder removed, \$((\$(date +%s) - t0)) s"
M
SSHP=$!
for _ in $(seq 1 40); do curl -fs "http://127.0.0.1:$DBG/json/version" > "$OUT/version.json" && break; sleep 0.5; done
rc=0
for cell in $CELLS; do
  IFS=: read -r skin look mode <<< "$cell"
  kill -0 $SSHP 2>/dev/null || { say "$cell: not run"; rc=1; continue; }
  say "$cell"
  CDP="http://127.0.0.1:$DBG" SKINS=$skin LOOK=$look MODES=$mode SCENES=${SCENES:-good-news,work-then-relief,quick-changes} timeout 150 node "$HERE/emotions.cjs" "$OUT/$skin-${look:-first}-$mode" > "$OUT/$skin-${look:-first}-$mode.log" 2>&1 || { rc=1; say "  exit $?"; }
done
ssh "$MAC" 'touch ~/ygg-emotions-gpu/stop' 2>/dev/null
for _ in $(seq 1 15); do kill -0 $SSHP 2>/dev/null || break; sleep 1; done
kill $SSHP 2>/dev/null; cat "$OUT/mac.log"; exit $rc
