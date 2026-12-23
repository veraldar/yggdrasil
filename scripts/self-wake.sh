#!/usr/bin/env bash
# self-wake.sh [--after SECONDS] [--session ID] TEXT
# Post TEXT into your own session as a new turn: the wake a background job (a gate run, a ladder, a
# timer) uses to bring its session back when it is done.
#
# Why (R1223-11, eval 12-23): the 12-22 integrator's wake.py posted `?async=1&origin=<its own id>`.
# The brain answers that with 400 "origin is the target session" (a turn cannot call itself back —
# `resolve_origin`), wake.py caught the error as "retry", tried 30 times and exited without a sound:
# the gates finished 09:13 and nobody woke until 12:21. A self-wake posts `origin=none` (no callback:
# the wake IS the turn), and it never fails quietly:
#   - a 4xx is final: the brain's answer goes to stderr and the exit status is 1, no retry;
#   - the brain not answering or a 5xx (a deploy restarts it, 503 draining) is retried every
#     YGG_WAKE_RETRY_S seconds (20) for YGG_WAKE_TRIES tries (30), then the same: stderr + exit 1.
# Run it from a job that outlives your turn (scripts/detach-job.sh) and keep that job's log.
#
#   --session ID   the session to wake (default $YGGDRASIL_SESSION_ID, set in every session's shell)
#   --after S      sleep S seconds first (a plain timer)
#   YGG_BRAIN_URL  the brain (default http://127.0.0.1:4101)
# Prints the brain's answer and exits 0 once the turn is posted.
set -uo pipefail
SID=${YGGDRASIL_SESSION_ID:-}
AFTER=0
while [ $# -gt 0 ]; do
  case $1 in
    --session) SID=${2:?--session needs an id}; shift 2 ;;
    --after) AFTER=${2:?--after needs seconds}; shift 2 ;;
    --) shift; break ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    -*) echo "self-wake: unknown option $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
TEXT=${1:-}
[ -n "$SID" ] || { echo "self-wake: no session id (--session ID, or run it from a session: YGGDRASIL_SESSION_ID)" >&2; exit 2; }
[ -n "$TEXT" ] || { echo "self-wake: no text to post" >&2; exit 2; }
case $SID in *[!A-Za-z0-9_-]*) echo "self-wake: bad session id $SID" >&2; exit 2 ;; esac
case $AFTER in ''|*[!0-9]*) echo "self-wake: --after takes whole seconds" >&2; exit 2 ;; esac
BRAIN=${YGG_BRAIN_URL:-http://127.0.0.1:4101}
TRIES=${YGG_WAKE_TRIES:-30}
WAIT=${YGG_WAKE_RETRY_S:-20}
[ "$AFTER" -gt 0 ] && sleep "$AFTER"

# the sender is the session itself, so the turn reads `[from session …]`, never the owner's
BODY=$(python3 -c 'import json,sys; print(json.dumps({"parts":[{"type":"text","text":sys.argv[1]}],"meta":{"from":{"session":sys.argv[2],"title":"self-wake timer"}}}))' "$TEXT" "$SID") || exit 2
URL="$BRAIN/session/$SID/message?async=1&origin=none"
OUT=$(mktemp); ERR=$(mktemp); trap 'rm -f "$OUT" "$ERR"' EXIT
last=''
for i in $(seq 1 "$TRIES"); do
  : >"$OUT"
  code=$(curl -sS -o "$OUT" -w '%{http_code}' --max-time 20 -H 'content-type: application/json' --data-binary "$BODY" "$URL" 2>"$ERR")
  case $code in
    2??) cat "$OUT"; echo; exit 0 ;;
    4??) echo "self-wake: the brain refused the wake for $SID (HTTP $code): $(head -c 400 "$OUT")" >&2; exit 1 ;;
  esac
  last="try $i/$TRIES: HTTP $code $(head -c 200 "$OUT") $(head -c 200 "$ERR")"
  echo "self-wake: $last — again in ${WAIT}s" >&2
  [ "$i" -lt "$TRIES" ] && sleep "$WAIT"
done
echo "self-wake: gave up on $SID after $TRIES tries ($last)" >&2
exit 1
