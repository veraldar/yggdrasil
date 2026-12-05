# journey.sh — the DEFAULT walk since v1.1.7: the rev 6 journey (artifacts/onboarding-target-spec.md rev 6, 4 Dec 23:10).
# Sourced by sim/onboarding-walk.sh after the world is up (helpers: check, step_begin/end, phone, pj, qr_of, home, vps,
# box, dx, save, note). The legacy phone-claim walk stays behind --legacy. Step ids are the spec's; every check says
# WHERE it acts:  [trunk] the server's terminal · [pc-browser] the home PC's browser (desktop Chromium) ·
# [pc-terminal] the home PC's terminal (a pty) · [phone] Chromium Pixel 7 (phone-c) and Firefox at phone size (phone-f).
#
#   S1 trunk install → claim link   S2 claim in the PC's browser (TOTP = the phone's authenticator app, S2d)
#   S3 the install line from that browser   S4 the line pasted in the PC's terminal, the model step on a pty
#   S5 voice (hook: journey_voice_s5)   S6 the installer opens the PC's browser → ONE click Connect root → "add your phone" QR
#   S8 the phone scans it AT ONCE and must reach the door by itself (D13: the app is held starting ~20 s, the way a slow
#      computer starts: a bare 502 is red)   S7 the installer's last word (link held back ~3 s)
#   S9/S10 door → MAIN → a typed message in both browsers (Firefox joins by /trunk → Pair a phone)
#   S11 voice (hook: journey_voice_s11)   S12 /trunk: nav from the phone's roots page, remove a device, kill, pair
#   S13 remove the computer → re-run exits 7 → --rejoin (approval + "add your phone" again) → unclaim → dead links
# S11 voice [phone]: the mic, hold to talk, the computer hears and answers, the reply's audio (the voice branch's phone part;
# the install itself was S4/S5). Chromium plays voice-hello.wav through a fake mic; Firefox's fake mic is a tone only.
journey_voice_s11() {
  step_begin S11
  for w in phone-c phone-f; do
    phone "S11-voice-$w" voice "$w"; rc=$?
    eng=$([ $w = phone-f ] && echo Firefox || echo Chromium); sfx=$([ $w = phone-f ] && echo firefox || echo chromium)
    if [ $w = phone-f ]; then
      check S11 "S11.mic.$sfx" "$([ "$(pj mic_opened)" = true ] && [ "$(pj voice_off)" != true ] && echo green || echo red)" D6 \
        "[phone] $eng: voice is on for the phone and the browser gives it a microphone (a tone only: Firefox cannot play a WAV, so no transcript here)" \
        "$(pj error)voice_off=$(pj voice_off) · mic device=$(pj mic_opened) · /api/token $(pj token.s)" "log/S11-voice-$w.log" $(shots)
    else
      check S11 "S11.mic.$sfx" "$([ "$(pj mic_live)" = true ] && [ "$(pj heard)" = true ] && [ "$(pj answered)" = true ] && echo green || echo red)" D6 \
        "[phone] $eng: hold the mic, say \"good morning everyone\" (fake mic + WAV): it glows, the phone shows what it heard, the computer answers (S11)" \
        "$(pj error)heard \"$(pj transcript)\" · answer \"$(pj reply | cut -c1-80)\" in $(pj reply_ms) ms · /api/token $(pj token.s)" "log/S11-voice-$w.log" $(shots)
    fi
    ok=red
    if [ $w = phone-f ]; then [ "$(pj tts_ok)" = true ] && [ "$(pj tts_failed_note)" != true ] && ok=green
    else [ "$(pj auto_tts_ok)" = true ] && [ "$(pj tts_ok)" = true ] && ok=green; fi
    check S11 "S11.tts.$sfx" "$ok" D6 \
      "[phone] $eng: the reply is heard — audio bytes from the computer's speech server$([ $w = phone-f ] || echo ', auto-spoken by the app')" \
      "auto $(pj auto_tts.via):$(pj auto_tts.bytes)B · /api/tts/stream $(pj tts.s) $(pj tts.bytes) B rate $(pj tts.rate)" "log/S11-voice-$w.log"
  done
  step_end
}

J_STEPS="sig,S1,S2,S3,S4,S6,S8,S7,S9,S10,S12,S13"   # S9: the line + the door in both phones; S10: the typed message
{ declare -F journey_voice_s5 >/dev/null || [ -d "$STATE/files/voice-models" ]; } && J_STEPS=${J_STEPS/S4,/S4,S5,}
declare -F journey_voice_s11 >/dev/null && J_STEPS=${J_STEPS/S10,/S10,S11,}
BUDGET+=([S1]=40 [S2]=15 [S3]=5 [S4]=240 [S5]=60 [S6]=15 [S7]=30 [S8]=70 [S9]=35 [S10]=40 [S11]=100 [S12]=60 [S13]=70)
TITLE+=([S1]="trunk" [S2]="claim on the PC" [S3]="the install line" [S4]="install + model" [S5]="voice"
  [S6]="approve on the PC" [S7]="honest status" [S8]="the phone joins" [S9]="the door" [S10]="a typed message"
  [S11]="voice" [S12]="manage (/trunk)" [S13]="leave and return")
want_j() { [ -z "$STEP" ] || [ "$STEP" = "$1" ]; }
declare -F save >/dev/null || save() { printf '%s=%q\n' "$1" "$2" >>"$STATE/world.env"; printf -v "$1" '%s' "$2"; }
jphone() { # TAG WHO CMD ARGS… — journey.cjs (same container, state and RESULT line as phone)
  local tag=$1; shift
  docker exec -e WALK_TAG="$tag" ow-phone timeout 120 node /walk/code/journey.cjs "$@" >"$STATE/log/$tag.log" 2>&1
  local rc=$?
  PR=$(sed -n 's/^RESULT //p' "$STATE/log/$tag.log" | tail -1); [ -n "$PR" ] || PR='{}'
  sed 's/^/    /' "$STATE/log/$tag.log" | grep -v '^    RESULT ' | cut -c1-260
  return $rc
}
shots() { pj shots | tr -d '[],"'; }
png_url() { [ -n "$1" ] && [ -f "$STATE/phone/$1" ] && zbarimg --raw -q "$STATE/phone/$1" 2>/dev/null | tr -d '\r\n'; }
DH=$HH/.local/share/yggdrasil-root
last_word() { # LOG — the installer's last word on the link: sets BANNER, LASTLINK, SAYS_ON
  local P; P=$(sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$1")
  BANNER=0; printf '%s' "$P" | grep -q 'This computer is a root of your tree' && BANNER=1
  LASTLINK=$(printf '%s\n' "$P" | grep -iE '(^|[^a-z])link([^a-z]|$)' | grep -viE 'https?://[^ ]*link' | tail -1 | sed 's/^ *//')
  LWORD=$(printf '%s' "$LASTLINK" | grep -oiE '\b(online|up|connecting|offline|down|revoked|refused|not up|not online|waiting)\b' | head -1 | tr A-Z a-z)
  SAYS_ON=0; case $LWORD in online|up) SAYS_ON=1 ;; esac
}
link_hold() { # OLD_ROOT_ID — from a NEW root.json until 3 s after a NEW bridge starts, the server drops the PC's SYNs to :443
  local old=$1 nr='' ob nb=''
  for _ in $(seq 1500); do
    nr=$(home "sed -n 's/.*\"root_id\": *\"\\([^\"]*\\)\".*/\\1/p' $DH/root.json 2>/dev/null")
    [ -n "$nr" ] && [ "$nr" != "$old" ] && break; sleep 0.2
  done
  ob=$(dx ow-home pgrep -f 'bifrost-net.*bridge' 2>/dev/null | tr '\n' ' ')
  vps "iptables -I INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP" && echo "$(date +%T.%N | cut -c1-12) hold: the PC's new :443 connections dropped (root $nr)"
  for _ in $(seq 600); do
    nb=$(dx ow-home pgrep -f 'bifrost-net.*bridge' 2>/dev/null | while read -r p; do case " $ob " in *" $p "*) ;; *) echo "$p" ;; esac; done | head -1)
    [ -n "$nb" ] && break; sleep 0.1
  done
  echo "$(date +%T.%N | cut -c1-12) hold: bridge ${nb:-?} runs; 3 s more"; sleep 3
  vps "while iptables -D INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP 2>/dev/null; do :; done"
  echo "$(date +%T.%N | cut -c1-12) hold: released"
}
# D13's window, made wide enough to see: the computer's app is held while it starts (SIGSTOP before it listens), and let
# go 20 s after the root link is up — a slow computer's first start. The installer waits up to 60 s for its app.
app_hold_arm() { # only the node process that runs the app (root.sh itself touches server.mjs with cmp/cp)
  dx -u 0 -d ow-home sh -c 'rm -f /tmp/app.held; for i in $(seq 6000); do for p in $(pgrep -x node); do
    if grep -q "server\.mjs" /proc/$p/cmdline 2>/dev/null; then kill -STOP $p; echo "$p" >/tmp/app.held; exit 0; fi; done; sleep 0.02; done'; }
app_hold_release() { # (background) after the link is up + 20 s: SIGCONT
  local p up=''
  for _ in $(seq 900); do home "grep -q '\"state\": *\"up\"' $DH/trunk-state.json" 2>/dev/null && { up=1; break; }; sleep 0.2; done
  p=$(dx ow-home cat /tmp/app.held 2>/dev/null)
  echo "$(date +%T.%N | cut -c1-12) app hold: app pid ${p:-none} stopped, link ${up:+up}; 20 s more"
  sleep 20; [ -n "$p" ] && dx -u 0 ow-home kill -CONT "$p"
  echo "$(date +%T.%N | cut -c1-12) app hold: released"
}
pty_bg() { # TAG INPUTS CMD — the PC's terminal: CMD on a pty in the background; sets PTY_PID
  rm -f "$STATE/log/$1.done"
  ( docker exec -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" \
      -e "PTY_INPUTS=$2"$'\n'"END" -e "PTY_TIMEOUT=${PTY_SECS:-300}" ${TSENV:+-e "$TSENV"} ow-home \
      python3 /opt/pty-run.py "/tmp/$1.log" "/tmp/$1.meta.json" -- bash -c "cd ~ && $3"
    touch "$STATE/log/$1.done" ) >/dev/null 2>&1 &
  PTY_PID=$!
}
pty_fetch() { docker cp "ow-home:/tmp/$1.log" "$STATE/log/$1.log" >/dev/null 2>&1; docker cp "ow-home:/tmp/$1.meta.json" "$STATE/log/$1.meta.json" >/dev/null 2>&1; }
pty_meta() { python3 -I -c 'import json,sys
try: v=json.load(open(sys.argv[1])).get(sys.argv[2])
except Exception: v=None
print(json.dumps(v) if isinstance(v,(list,dict)) else ("" if v is None else v))' "$STATE/log/$1.meta.json" "$2"; }
wait_opened() { # TAG — the URL the installer opened in the PC's browser (xdg-open, S6a), or a QR on its screen
  OPENED=''
  for _ in $(seq 1600); do
    OPENED=$(cut -d' ' -f2- "$STATE/screen/opened.log" 2>/dev/null | tail -1)
    [ -n "$OPENED" ] && return 0
    [ -f "$STATE/log/$1.done" ] && return 1; sleep 0.25
  done; return 1
}

# ================================================================================================ S1 trunk [trunk]
if want_j S1; then
  step_begin S1
  TRUNK_CMD="curl -fsSL $FILES/releases/download/v$VER/trunk.sh | bash -s -- $TRUNK_ARGS"
  note "[trunk] pasted as root: $TRUNK_CMD"
  dx ow-box bash -c "cd /root && export TRUNK_RELEASES=$FILES/releases $TSENV && $TRUNK_CMD" >"$STATE/log/S1-trunk.log" 2>&1; rc=$?
  check S1 S1.install "$([ $rc = 0 ] && echo green || echo red)" "" "[trunk] the trunk installer ends with exit 0" "exit $rc" log/S1-trunk.log
  CLAIM_LINK=$(qr_of "$STATE/log/S1-trunk.log" | grep "^$ORIGIN/claim#" | tail -1)
  check S1 S1.link "$([ -n "$CLAIM_LINK" ] && echo green || echo red)" "" "[trunk] it ends with the claim link (and its QR)" \
    "${CLAIM_LINK:-(none)}" log/S1-trunk.log
  save CLAIM_LINK "$CLAIM_LINK"
  step_end
fi

# ================================================================================================ S2 claim [pc-browser]
if want_j S2; then
  step_begin S2
  note "[pc-browser] opens the claim link; the 6 digits come from the phone's authenticator app (computed, S2d) — the phone is out"
  phone S2-claim claim desktop "${CLAIM_LINK:-$ORIGIN/claim}"; rc=$?
  check S2 S2.claim "$([ $rc = 0 ] && echo green || echo red)" "" \
    "[pc-browser] the claim: Approve → email + password → authenticator code (S2a–S2f), signed in as admin" \
    "$(pj error)$( [ $rc = 0 ] && echo "claimed, landed on $(pj landed)")" log/S2-claim.log $(shots)
  step_end
fi

# ================================================================================================ S3 install line [pc-browser]
if want_j S3; then
  step_begin S3
  jphone S3-line install-line desktop; rc=$?
  INSTALL_LINE=$(pj line); save INSTALL_LINE "$INSTALL_LINE"
  st=red; [ "$INSTALL_LINE" = "curl -fsSL $ORIGIN/install/root.sh | bash" ] && st=green
  check S3 S3.line "$st" "" "[pc-browser] the trunk's home page shows the one install line (curl … /install/root.sh | bash)" \
    "\"${INSTALL_LINE:-(none)}\" · 'no roots connected yet' $(pj no_roots_words)" log/S3-line.log $(shots)
  check S3 S3.no-phone "$([ "$(pj phone_words)" = true ] && echo observed || echo green)" D3 \
    "[pc-browser] observe (D3, not planned): before a computer is approved, the page sends nothing to the phone" \
    "phone/scan words on the page: $(pj phone_words)" log/S3-line.log
  step_end
fi

# ================================================================================================ S4 install + model [pc-terminal]
if want_j S4; then
  step_begin S4
  OLD_ROOT=none; save OLD_ROOT none
  : >"$STATE/screen/opened.log"; chmod 666 "$STATE/screen/opened.log"
  LINE=${INSTALL_LINE:-curl -fsSL $ORIGIN/install/root.sh | bash}
  WKEY=walk-$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n'); save WKEY "$WKEY"
  note "[pc-terminal] pasted: $LINE · the model step answered at the terminal: Z AI (1) · a key · the default model"
  app_hold_arm
  # S5 (voice, the voice branch): where the world carries its speech models and wheels, the same terminal answers the
  # installer's "Install voice?" with Enter (yes) from those mirrors; elsewhere that 4th answer is never asked for
  VCMD=$LINE PTY_SECS=300
  if [ -d "$STATE/files/voice-models" ] && [ -d "$STATE/files/voice-wheels" ]; then
    VCMD="YGG_VOICE_MODELS_URL=$FILES/voice-models YGG_GET_PIP_URL=$FILES/voice-wheels/get-pip.py PIP_FIND_LINKS=$FILES/voice-wheels PIP_NO_INDEX=1 PIP_TRUSTED_HOST=files.walk.test bash -c '$LINE'"
    PTY_SECS=600
  fi
  pty_bg S4-root "1"$'\n'"$WKEY"$'\n'$'\n' "$VCMD"; INST=$PTY_PID; save INST_LOG S4-root
  link_hold none >"$STATE/log/S4-hold.log" 2>&1 & HOLD=$!
  app_hold_release >"$STATE/log/S4-apphold.log" 2>&1 & AHOLD=$!
  wait_opened S4-root
  step_end
fi
if declare -F journey_voice_s5 >/dev/null && want_j S5; then journey_voice_s5; fi   # the voice branch's hook (S5)

# ================================================================================================ S6 approve [pc-browser]
if want_j S6; then
  step_begin S6
  check S6 S6.opened "$([ -n "${OPENED:-}" ] && echo green || echo red)" "" \
    "[pc-terminal → pc-browser] the installer asks to join and opens the PC's own browser on the approval page, by itself (S6a)" \
    "opened: ${OPENED:-(nothing)}" screen/opened.log
  if [ -n "${OPENED:-}" ]; then phone S6-approve approve desktop "$OPENED"; prc=$?; else prc=1; PR='{"error":"no approval page opened"}'; fi
  check S6 S6.approve "$([ $prc = 0 ] && echo green || echo red)" "" \
    "[pc-browser] ONE click: Connect root (S6b)$( [ "$(pj step_up)" = true ] && echo ', after a fresh code (S6s)')" \
    "$(pj error)$( [ $prc = 0 ] && echo "connected $(pj name)")" log/S6-approve.log $(shots)
  PAIR_URL=$(png_url "$(pj pair_qr_png)"); save PAIR_URL "$PAIR_URL"
  check S6 S6.pair-qr "$([ -n "$PAIR_URL" ] && echo green || echo red)" D4 \
    "[pc-browser] \"connected ✓\" shows the \"add your phone\" QR AT ONCE (#r-done → #r-pair, S6c)" \
    "QR visible $(pj pair_qr_visible) · decodes to ${PAIR_URL:0:60}" log/S6-approve.log
  step_end
fi

# ================================================================================================ S8 the phone joins [phone]
if want_j S8; then
  step_begin S8
  if [ -n "${PAIR_URL:-}" ]; then
    note "[phone] scans \"add your phone\" at once — the installer is still finishing, the app is held starting"
    jphone S8-scan scan-door phone-c "$PAIR_URL" 60000; rc=$?
    check S8 S8.joined "$([ "$(pj joined_banner)" = true ] && [ "$(pj role)" = member ] && [ "$(pj hit_login)" != true ] && echo green || echo red)" D4 \
      "[phone] one scan: the phone joins as a member — no tap, no sign-in (S8)" \
      "$(pj error)door $(pj door) in $(pj ms_to_door) ms · role $(pj role) · sign-in page $(pj hit_login) · /offline pages $(pj offline_pages)" log/S8-scan.log $(shots)
    BARE=$(pj bare)
    check S8 S8.d13 "$([ "$BARE" = '[]' ] && [ "$(pj door)" = true ] && echo green || echo red)" D13 \
      "[phone] it goes on to the door BY ITSELF while the computer comes up: never a bare error (link up, app not started: D13)" \
      "$( [ "$BARE" = '[]' ] && echo 'no bare error' || echo "bare error on screen: $(printf '%s' "$BARE" | cut -c1-200)") · documents: $(pj nav | python3 -I -c 'import json,sys; print(" → ".join("%s %s%s" % (n["path"].split("#")[0], n["st"], "!" if n.get("bare") else "") for n in json.load(sys.stdin)))' 2>/dev/null)" \
      log/S8-scan.log log/S4-apphold.log $(shots)
    PHONE_C_ID=$(pj device_id); save PHONE_C_ID "$PHONE_C_ID"
  else
    check S8 S8.joined red D4 "[phone] one scan: the phone joins and reaches the door by itself (S8)" "no \"add your phone\" QR to scan (S6c)" log/S6-approve.log
    check S8 S8.d13 red D13 "[phone] the phone never shows a bare error while the computer comes up (D13)" "not walked: no QR at S6c"
  fi
  step_end
fi

# ================================================================================================ S7 honest status [pc-terminal]
if want_j S7; then
  step_begin S7
  for _ in $(seq 400); do [ -f "$STATE/log/S4-root.done" ] && break; sleep 0.25; done
  wait "${HOLD:-0}" 2>/dev/null; wait "${AHOLD:-0}" 2>/dev/null; kill "${INST:-0}" 2>/dev/null
  pty_fetch S4-root
  RC=$(pty_meta S4-root rc)
  P=$(pty_meta S4-root prompts)
  ECHO=$(grep -c -- "$WKEY" "$STATE/log/S4-root.log" 2>/dev/null); ECHO=${ECHO:-0}
  KEYED=$(home "grep -cx 'YGG_UPSTREAM_API_KEY=$WKEY' $DH/brain.env" 2>/dev/null | head -1)
  st=red; printf '%s' "$P" | grep -q 'Choose' && printf '%s' "$P" | grep -q 'API key (not shown)' && printf '%s' "$P" | grep -q 'Model' &&
    [ "$ECHO" = 0 ] && [ "${KEYED:-0}" -ge 1 ] && st=green
  check S4 S4.model "$st" "" "[pc-terminal] the model step at the terminal: provider list, the key (never shown), the model; brain.env holds the key (S4b–S4d)" \
    "prompts $P · the key on the terminal: $ECHO times · in brain.env: ${KEYED:-0}" log/S4-root.log
  if printf '%s' "$P" | grep -q 'Install voice'; then   # S5, from the voice branch's installer
    VT=$(sed 's/\x1b\[[0-9;]*[A-Za-z]//g; s/\r//g' "$STATE/log/S4-root.log")
    st=red; printf '%s' "$VT" | grep -qE '[0-9]+ ?(MB|GB)' && [ "$RC" = 0 ] && st=green
    check S5 S5.voice "$st" D6 "[pc-terminal] the install has its voice moment: asked with its size, Enter installs it (S5)" \
      "$(printf '%s' "$VT" | grep -E 'Voice|voice' | tail -3 | tr '\n' ' ' | cut -c1-200)" log/S4-root.log
  fi
  ROOT_ID=$(home "sed -n 's/^ROOT_ID=//p' $DH/root.conf 2>/dev/null"); save ROOT_ID "$ROOT_ID"
  sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$STATE/log/S4-root.log" | grep -v '^\s*$' | grep -vE '^[ ▀▄█]+$' | tail -12 | sed 's/^/    | /' | cut -c1-200
  last_word "$STATE/log/S4-root.log"
  phone S7-devices devices desktop; ON=$(printf '%s' "$PR" | python3 -I -c 'import json,sys
d=json.load(sys.stdin); print(1 if any(r.get("id")==sys.argv[1] and r.get("online") for r in d.get("roots") or []) else 0)' "${ROOT_ID:-none}")
  if [ "$RC" = 0 ]; then st=red; [ $BANNER = 1 ] && [ $SAYS_ON = 1 ] && st=green; else st=red; [ $BANNER = 0 ] && [ $SAYS_ON = 0 ] && st=green; fi
  check S7 S7.honest "$st" 3 "[pc-terminal] the installer's last word is true (link held back ~3 s): banner only with the link up" \
    "exit $RC · banner $BANNER · last link line: \"${LASTLINK:-(none)}\"" log/S4-root.log log/S4-hold.log
  st=red; [ "$RC" = 0 ] && [ $SAYS_ON = 1 ] && [ "$ON" = 1 ] && st=green
  check S7 S7.agree "$st" 3 "[pc-terminal + pc-browser] installer and trunk agree: online" \
    "installer ${LWORD:-?} · trunk: $([ "$ON" = 1 ] && echo online || echo 'not online')" log/S7-devices.log
  PW=$(sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$STATE/log/S4-root.log" | grep -iE 'phone' | tail -2 | tr '\n' ' ')
  check S7 S7.phone-words "$(printf '%s' "$PW" | grep -qiE 'add your phone|Pair a phone|[^/.a-z]/trunk([^.a-z]|$)' && echo green || echo observed)" D2 \
    "[pc-terminal] observe (D2, not planned): the last screen names the one-scan way for the phone" "\"$(printf '%s' "$PW" | cut -c1-160)\"" log/S4-root.log
  step_end
fi

# ================================================================================================ S9 + S10 door, MAIN, a typed message [phone]
if want_j S9; then
  step_begin S9
  # Firefox, the second phone: /trunk → Pair a phone in the PC's browser (S12p), one scan
  phone S9-pair-ff pair-mint desktop; FF_URL=$(png_url "$(pj qr_png)")
  if [ -n "$FF_URL" ]; then jphone S9-scan-ff scan-door phone-f "$FF_URL" 45000; PHONE_F_ID=$(pj device_id); save PHONE_F_ID "$PHONE_F_ID"; fi
  [ -n "${PAIR_URL:-}" ] || phone S9-login-c login phone-c "$ORIGIN/"   # no S6c QR (v1.1.6): the phone signs in by hand
  [ -n "$FF_URL" ] || phone S9-login-f login phone-f "$ORIGIN/"
  for w in phone-c phone-f; do
    sfx=$([ $w = phone-f ] && echo firefox || echo chromium); eng=$([ $w = phone-f ] && echo "Firefox (phone size)" || echo "Chromium (Pixel 7)")
    phone "S9-line-$w" line "$w"; rc=$?
    check S9 "S9.line.$sfx" "$([ $rc = 0 ] && echo green || echo red)" "4$([ $w = phone-f ] && echo ,6)" \
      "[phone] $eng: the door: the direct line opens through :443 and loadBox() answers (S9)" \
      "$(pj error)door $(pj door.status) · pin-state $(pj pin_state) in $(pj pin_ms) ms · /api/onboard $(pj onboard.s) in $(pj onboard.ms) ms" "log/S9-line-$w.log" $(shots)
  done
  step_end
fi

if want_j S10; then
  step_begin S10
  for w in phone-c phone-f; do
    sfx=$([ $w = phone-f ] && echo firefox || echo chromium); eng=$([ $w = phone-f ] && echo "Firefox (phone size)" || echo "Chromium (Pixel 7)")
    WORD=WALK$(date +%s%N | cut -c9-14)$([ $w = phone-f ] && echo F || echo C)
    phone "S10-use-$w" use "$w" "$WORD"; rc=$?
    check S10 "S10.app.$sfx" "$([ "$(pj app_answers)" = true ] && echo green || echo red)" 1 \
      "[phone] $eng: the app answers over the pinned channel (/api/build), the door's steps lead to MAIN (S9a–S9d)" \
      "$(pj error)/api/build → $(pj build.s) via $(pj build.via) · build $(pj build.id)" "log/S10-use-$w.log"
    check S10 "S10.turn.$sfx" "$([ "$(pj turn)" = true ] && echo green || echo red)" "" \
      "[phone] $eng: a typed message on MAIN is answered by the computer (S10)" \
      "$(pj error)$( [ "$(pj turn)" = true ] && echo "\"$WORD\" answered in $(pj reply_ms) ms" || echo "$(pj turn_error)")" "log/S10-use-$w.log" $(shots)
  done
  step_end
fi
if declare -F journey_voice_s11 >/dev/null && want_j S11; then journey_voice_s11; fi   # the voice branch's hook (S11)

# ================================================================================================ S12 manage [phone, then pc-browser]
if want_j S12; then
  step_begin S12
  phone S12-nav trunk-nav phone-c; rc=$?
  check S12 S12.trunk-nav "$([ $rc = 0 ] && echo green || echo red)" D10 \
    "[phone] the session list's roots page has the trunk link → /trunk; /devices sends there (S12s, S12r)" \
    "$(pj error)/devices → $(pj devices_redirect.status) $(pj devices_redirect.location) · roots link $(pj roots_link_visible) → /trunk $(pj landed_trunk) · list $(pj has_list)" log/S12-nav.log $(shots)
  if [ -n "${PHONE_F_ID:-}" ]; then
    phone S12-remove-dev remove-device desktop "$PHONE_F_ID"; rc=$?
    check S12 S12.remove-device "$([ $rc = 0 ] && echo green || echo red)" "D7,D8" \
      "[pc-browser] remove a device: it leaves the list at once, \"Removed … — disconnected.\" (S12a, S12b)" \
      "$(pj error)msg \"$(pj msg)\" · count $(pj before_count)→$(pj count_after) · after reload still there $(pj reload_still_there)" log/S12-remove-dev.log $(shots)
  else check S12 S12.remove-device red "D7,D8" "[pc-browser] remove a device (S12b)" "no Firefox phone device to remove"; fi
  phone S12-kill kill desktop; rc=$?
  check S12 S12.kill "$([ $rc = 0 ] && echo green || echo red)" D9 \
    "[pc-browser] kill every device: lands on sign-in with \"Every device was signed out…\" (S12c)" \
    "$(pj error)landed $(pj landed) · \"$(pj banner)\"" log/S12-kill.log $(shots)
  phone S12-signin login desktop "$ORIGIN/trunk"
  phone S12-only-self verify-only-self desktop; rc2=$?
  check S12 S12.kill-after "$([ $rc2 = 0 ] && echo green || echo red)" D9 \
    "[pc-browser] signed in again (email + password + code): the list holds this one device (S12c, S13e)" \
    "$(pj error)devices $(pj count_text)" log/S12-only-self.log
  phone S12-pair pair-mint desktop; P2=$(png_url "$(pj qr_png)"); STU=$(pj step_up)
  if [ -n "$P2" ]; then phone S12-pair-scan pair-scan phone-p2 "$P2"; rc=$?; else rc=1; fi
  check S12 S12.pair "$([ $rc = 0 ] && echo green || echo red)" "D10,D11" \
    "[pc-browser → phone] /trunk → Pair a phone (fresh code on the same page if asked), a new phone joins by one scan (S12p)" \
    "$(pj error)step-up on /pair ${STU:-false} · redeem $(pj redeem.status) · role $(pj role) · sign-in page $(pj hit_login)" log/S12-pair.log log/S12-pair-scan.log
  step_end
fi

# ================================================================================================ S13 leave and return [pc-browser, pc-terminal]
if want_j S13; then
  step_begin S13
  phone S13-remove remove desktop "${ROOT_ID:-none}"; rc=$?
  check S13 S13.remove "$([ $rc = 0 ] && echo green || echo red)" "" "[pc-browser] /trunk: remove the computer (S13a)" \
    "$(pj error)$( [ $rc = 0 ] && echo 'the row is gone')" log/S13-remove.log $(shots)
  for _ in $(seq 60); do home "grep -q '\"state\": *\"revoked\"' $DH/trunk-state.json" 2>/dev/null && break; sleep 0.25; done
  LINE=${INSTALL_LINE:-curl -fsSL $ORIGIN/install/root.sh | bash}
  docker exec -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" ${TSENV:+-e "$TSENV"} ow-home \
    bash -c "cd ~ && timeout 90 bash -c '$LINE'" >"$STATE/log/S13-rerun.log" 2>&1 </dev/null; rrc=$?
  P=$(sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/S13-rerun.log")
  REJ=$(printf '%s' "$P" | grep -oE "curl -fsSL \S+ \| bash -s -- --rejoin -y" | tail -1)
  st=red; [ $rrc = 7 ] && ! printf '%s' "$P" | grep -q 'This computer is a root of your tree' && [ -n "$REJ" ] && st=green
  check S13 S13.rerun "$st" 2 "[pc-terminal] the same line again stops honestly: exit 7, no banner, names the --rejoin line (S13b)" \
    "exit $rrc · names: ${REJ:-(no --rejoin line)}" log/S13-rerun.log
  OLD_ROOT=$ROOT_ID; : >"$STATE/screen/opened.log"
  pty_bg S13-rejoin "" "${REJ:-curl -fsSL $ORIGIN/install/root.sh | bash -s -- --rejoin -y}"; RJ=$PTY_PID
  wait_opened S13-rejoin
  if [ -n "${OPENED:-}" ]; then phone S13-approve approve desktop "$OPENED"; prc=$?; else prc=1; PR='{}'; fi
  RJQR=$(png_url "$(pj pair_qr_png)")
  for _ in $(seq 400); do [ -f "$STATE/log/S13-rejoin.done" ] && break; sleep 0.25; done; kill "$RJ" 2>/dev/null
  pty_fetch S13-rejoin; RJRC=$(pty_meta S13-rejoin rc)
  ROOT_ID=$(home "sed -n 's/^ROOT_ID=//p' $DH/root.conf 2>/dev/null"); save ROOT_ID "$ROOT_ID"
  st=red; [ "$RJRC" = 0 ] && [ $prc = 0 ] && [ -n "$ROOT_ID" ] && [ "$ROOT_ID" != "$OLD_ROOT" ] && [ -n "$RJQR" ] && st=green
  check S13 S13.rejoin "$st" "" \
    "[pc-terminal → pc-browser] --rejoin: a new approval in the PC's browser, \"add your phone\" once more, a NEW root (S13c)" \
    "exit ${RJRC:-?} · approve $prc · root $OLD_ROOT → ${ROOT_ID:-?} · add-your-phone QR $( [ -n "$RJQR" ] && echo yes || echo NO)" log/S13-rejoin.log log/S13-approve.log
  phone S13-unclaim unclaim desktop; rc=$?
  check S13 S13.unclaim "$([ $rc = 0 ] && echo green || echo red)" "" \
    "[pc-browser] /trunk: unclaim (name typed + a fresh code) → the trunk is new again (S13d)" \
    "$(pj error)$(pj err)$( [ $rc = 0 ] && echo "→ $(pj landed)")" log/S13-unclaim.log $(shots)
  # S2x/S2y on the new-again trunk: a replaced link and an expired one say which, and the way out
  dx ow-box trunk-ctl claim-link --qr >"$STATE/log/S13-link-a.log" 2>&1; LA=$(qr_of "$STATE/log/S13-link-a.log" | grep "^$ORIGIN/claim#" | tail -1)
  dx ow-box trunk-ctl claim-link --qr >"$STATE/log/S13-link-b.log" 2>&1; LB=$(qr_of "$STATE/log/S13-link-b.log" | grep "^$ORIGIN/claim#" | tail -1)
  phone S13-replaced open desktop "${LA:-$ORIGIN/claim}"; T="$(pj err_text) $(pj text)"
  check S13 S2y.replaced "$(printf '%s' "$T" | grep -qiE 'replac' && printf '%s' "$T" | grep -q 'trunk-ctl claim-link' && echo green || echo red)" 5 \
    "[pc-browser] a replaced claim link says so and names the way out (S2y)" "\"$(printf '%s' "$T" | cut -c1-160)\"" log/S13-replaced.log
  dx ow-box runuser -u trunk -- sqlite3 /var/lib/yggdrasil-trunk/trunk.db "UPDATE claim SET ticket_expires = ticket_expires - 601000 WHERE id = 1;" >/dev/null 2>&1
  phone S13-expired open desktop "${LB:-$ORIGIN/claim}"; T="$(pj err_text) $(pj text)"
  check S13 S2x.expired "$(printf '%s' "$T" | grep -qi 'expired' && ! printf '%s' "$T" | grep -qiE 'expired or used' && printf '%s' "$T" | grep -q 'trunk-ctl claim-link' && echo green || echo red)" 5 \
    "[pc-browser] an expired claim link (aged 601 s in the trunk's database) says so and names the way out (S2x)" "\"$(printf '%s' "$T" | cut -c1-160)\"" log/S13-expired.log
  step_end
fi

vps "journalctl -u yggdrasil-sni-443 -o short-iso --no-pager" >"$STATE/log/sni-443.journal" 2>&1
box "journalctl -u yggdrasil-trunk -o short-iso --no-pager" >"$STATE/log/trunk.journal" 2>&1
python3 -I "$HERE/result.py" finish "$STATE" done "${STEP:-$J_STEPS}" "$([ -n "$STEP" ] && echo one || echo list)" "$WALK_T0" "$(now)"
rc=$?
if [ -z "$STEP" ] && [ "$HAND_ICE" = 0 ] && [ "$ROUTER" = "$DIST/sni-443.py" ] && [ "$TRUNK_ARGS" = "$TRUNK_ARGS_DEFAULT" ]; then
  if cp "$STATE/result.json" "$DIST/walk-result.json.new" 2>/dev/null && mv -f "$DIST/walk-result.json.new" "$DIST/walk-result.json"; then
    note "walk-result.json → $DIST (scripts/publish.sh $VER reads it)"; fi
fi
cleanup
exit $rc
