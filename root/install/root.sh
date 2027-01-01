#!/usr/bin/env bash
# root.sh — make THIS computer (Linux, WSL2, macOS) a root of your tree: the brain, the bridge, the
# app, cc-live, the librarian — no admin rights on Linux (systemd --user; macOS: launchd).
#
# Download it from YOUR trunk (it carries the trunk's address):
#     curl -fsSL https://your.truck/install/root.sh | bash
# …or the copy you saved: bash root.sh
#
# What happens: the SIGNED release is fetched and checked (SHA256SUMS signed by the yggdrasil release
# key, embedded below as YGG_SIGNER — never fetched), unpacked, and this root key + WireGuard key +
# DTLS identity are made here. The trunk then asks your phone (or your admin browser) to approve
# this computer. After approval: the root's services start and dial OUT to the trunk; the brain is
# reachable through it from anywhere. Nothing here opens a port.
#
#   bash root.sh                  join the trunk this script came from (approve on your phone)
#   bash root.sh --trunk URL      another trunk (https://trunk.example.org)
#   bash root.sh                  re-run: refresh files, make sure it all runs (the join is kept)
#   bash root.sh --model-provider P    the brain's model: zai | openrouter | anthropic | openai | other
#                                     (asked in the terminal when not given; the key is never shown)
#   bash root.sh --update         the newest signed 1.x release (a major needs --major), then re-join
#   bash root.sh --stop           stop this root's services (the join is kept)
#   bash root.sh --uninstall      stop and remove it all (lists what goes, asks first; -y)
#   bash root.sh --rejoin         this computer was removed from the trunk: new keys, a new enrollment,
#                                 approve again (keeps the data, the model key, the DTLS identity; -y)
#
#   --trunk URL             the trunk to join (default: the one baked into this copy, or root.conf)
#   --name NAME             this root's display name (default: the hostname)
#   --dir DIR               everything this root keeps (default ~/.local/share/yggdrasil-root)
#   --upstream-env FILE     the model as YGG_UPSTREAM_BASE_URL/_API_KEY/_MODEL/_STYLE lines
#   --model M               with --model-provider: another model than the provider's default
#   --skip brain|app|bridge|livekit|voice|agent|cclive|librarian    leave components out (default: all in)
#   --voice                 install/enable local voice stack (Whisper STT + Piper TTS + LiveKit + agent)
#   --no-voice              skip voice stack without asking (same as --skip voice,livekit,agent)
#   --voice-url URL         use an existing/remote OpenAI-compatible Speaches URL (skips local voice server)
#   --no-start              write everything, start nothing
#   --brain-port P / --app-port P / --bridge-port P    loopback ports (defaults: first free of 4180/4182/4190)
#   --voice-port P / --livekit-port P                  voice server / LiveKit ports (defaults: 4186 / 7880)
#   --project-dir DIR       where the brain's tools work (default: your home)
#   --version vX.Y.Z        another release than this script's own (env: YGG_VERSION; the default,
#                           with no version given, is the LATEST PUBLISHED release)
#   --yes / -y              do not ask (approval on the phone is still needed)
#
# Exit: 0 joined, running and linked to the trunk · 3 refused · 4 expired · 7 this computer was removed from
#       the trunk (nothing started: run --rejoin) · 8 joined and started, but the link to the trunk is not up
#       within 30 s (YGG_ROOT_LINK_WAIT) · 64 usage · 1 anything else.
set -euo pipefail
umask 077

# ------------------------------------------------------------------------------ the release key
# scripts/release.sh stamps YGG_RELEASE with the release this file belongs to ('' = from a checkout:
# the latest release). YGG_SIGNER is the release key's allowed_signers line (RELEASE-KEY.pub in the repo).
YGG_RELEASE=''
YGG_RELEASE_TEST=''
YGG_SIGNER='release@yggdrasil namespaces="yggdrasil-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJyKwTSmRf3Cy1cHpzKHl3teRvCQtgK8/dcFRvlNCDJg'
# A test release (signed by a throwaway key) is marked YGG_RELEASE_TEST=1 by scripts/release.sh: only it,
# or an unstamped script from a checkout, may be pointed at other signers. A real release's script refuses.
if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ] && [ -n "$YGG_RELEASE" ] && [ "$YGG_RELEASE_TEST" != 1 ]; then
  printf '\033[1;31mxx\033[0m  %s\n' "YGG_RELEASE_TEST_SIGNERS is set, but this is the v$YGG_RELEASE release's installer: it trusts only the yggdrasil release key. Unset it — it is for tests, from a checkout." >&2
  exit 64
fi
# baked by the trunk that serves this copy: its own address (empty in a checkout)
TRUNK_URL_BAKED='@TRUNK_URL@'
TRUNK_KEY_BAKED='@TRUNK_KEY@'

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$1" >&2; exit "${2:-1}"; }
usage() { sed -n '2,46p' "$0" | sed 's/^# \{0,1\}//'; }

ARGS=("$@")
# Hard guard: this script re-execs itself at most twice (into the unpacked release, then --update into
# the new version). More means a re-exec bug: stop plainly instead of spinning.
YGG_ROOT_REEXEC=$(( ${YGG_ROOT_REEXEC:-0} + 1 )); export YGG_ROOT_REEXEC
[ "$YGG_ROOT_REEXEC" -le 4 ] || { printf 'xx  root.sh re-executed itself %s times — a bug; stopping (args: %s)\n' "$YGG_ROOT_REEXEC" "$*" >&2; exit 70; }
TRUNK='' PIN='' NAME='' DIR='' SKIP='' WANT_VERSION='' UPSTREAM_FILE='' QR_PNG='' MODEL_PROVIDER_ARG='' MODEL_ARG=''
BRAIN_PORT='' APP_PORT='' BRIDGE_PORT='' VOICE_PORT='' LK_PORT='' PROJECT_DIR='' START=1 YES=0 UPDATE=0 STOP=0 UNINSTALL=0 MAJOR=0 REJOIN=0
VOICE_FLAG='' VOICE_URL_ARG=''
need() { [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value" 64; }
while [ $# -gt 0 ]; do
  case $1 in
    --trunk) need "$@"; TRUNK=$2; shift ;;
    --pin) need "$@"; PIN=$2; shift ;;
    --name) need "$@"; NAME=$2; shift ;;
    --dir) need "$@"; DIR=$2; shift ;;
    --upstream-env) need "$@"; UPSTREAM_FILE=$2; shift ;;
    --qr-png) need "$@"; QR_PNG=$2; shift ;;
    --model-provider) need "$@"; MODEL_PROVIDER_ARG=$2; shift ;;
    --model) need "$@"; MODEL_ARG=$2; shift ;;
    --skip) need "$@"; SKIP="$SKIP$2,"; shift ;;
    --voice) [ "$VOICE_FLAG" = no ] && die "--voice and --no-voice cannot be used together" 64; VOICE_FLAG=yes ;;
    --no-voice) [ "$VOICE_FLAG" = yes ] && die "--voice and --no-voice cannot be used together" 64; VOICE_FLAG=no ;;
    --voice-url) need "$@"; VOICE_URL_ARG=$2; shift ;;
    --brain-port) need "$@"; BRAIN_PORT=$2; shift ;;
    --app-port) need "$@"; APP_PORT=$2; shift ;;
    --bridge-port) need "$@"; BRIDGE_PORT=$2; shift ;;
    --voice-port) need "$@"; VOICE_PORT=$2; shift ;;
    --livekit-port) need "$@"; LK_PORT=$2; shift ;;
    --project-dir) need "$@"; PROJECT_DIR=$2; shift ;;
    --version) need "$@"; WANT_VERSION=${2#v}; shift ;;
    --major) MAJOR=1 ;;
    --update) UPDATE=1 ;;
    --no-start) START=0 ;;
    --stop) STOP=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --rejoin) REJOIN=1 ;;
    -y|--yes) YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" 64 ;;
  esac
  shift
done
if [ $REJOIN = 1 ] && [ $UPDATE = 1 -o $STOP = 1 -o $UNINSTALL = 1 ]; then
  die "--rejoin goes alone (not with --update, --stop or --uninstall)" 64
fi
if [ "$VOICE_FLAG" = no ] && [ -n "$VOICE_URL_ARG" ]; then
  die "--no-voice and --voice-url cannot be used together" 64
fi
if [ -n "$VOICE_URL_ARG" ]; then
  VOICE_URL_ARG=${VOICE_URL_ARG%/}
  case $VOICE_URL_ARG in
    https://*|http://*) ;;
    *) die "--voice-url must start with http:// or https:// (got '$VOICE_URL_ARG')" 64 ;;
  esac
  case $VOICE_URL_ARG in *[!A-Za-z0-9:/._~%@+-]*) die "--voice-url: unexpected characters in $VOICE_URL_ARG" 64 ;; esac
fi
have() { case ",$SKIP," in *",$1,"*) return 1 ;; esac; return 0; }

# ------------------------------------------------------------------------------- the machine
case $(uname -s) in
  Darwin) OS=macos ;;
  Linux) if [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft /proc/version 2>/dev/null; then OS=wsl; else OS=linux; fi ;;
  *) die "unsupported system $(uname -s): Linux, WSL2 or macOS" ;;
esac
case ${YGG_SUPERVISOR:-} in
  ''|nohup|systemd|launchd) ;;
  *) die "YGG_SUPERVISOR '$YGG_SUPERVISOR': nohup, systemd or launchd" ;;
esac
pkg_hint() {
  if [ $OS = macos ]; then echo "xcode-select --install   (or: brew install $*)"
  elif command -v apt-get >/dev/null; then echo "sudo apt-get update && sudo apt-get install -y $*"
  elif command -v dnf >/dev/null; then echo "sudo dnf install -y $*"
  elif command -v pacman >/dev/null; then echo "sudo pacman -S --needed $*"
  else echo "install: $*"; fi
}
MIN_GLIBC=2.31
if [ $OS != macos ] && [ $UNINSTALL = 0 ] && [ $STOP = 0 ]; then
  _g=$(ldd --version 2>&1 | head -1 | grep -o '[0-9][0-9]*\.[0-9][0-9]*$' || true)
  [ -n "$_g" ] || die "this Linux has no glibc (musl?): the release needs glibc $MIN_GLIBC or newer (Debian 11+, Ubuntu 20.04+). Nothing was downloaded."
  [ "$(printf '%s\n%s\n' "$MIN_GLIBC" "$_g" | sort -V | head -1)" = "$MIN_GLIBC" ] ||
    die "this Linux's C library is glibc $_g: the release needs $MIN_GLIBC or newer. Nothing was downloaded."
fi
PY=$(command -v python3 || true)
[ -n "$PY" ] || die "python3 is needed — $(pkg_hint python3 ca-certificates)"
"$PY" -c 'import ssl, json, urllib.request, zlib' 2>/dev/null || die "python3 (with ssl) is needed — $(pkg_hint python3 ca-certificates)"
ARCH=$(uname -m); case $ARCH in amd64) ARCH=x86_64 ;; arm64) ARCH=aarch64 ;; esac
[ $OS = macos ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] && ARCH=aarch64
case $OS/$ARCH in
  linux/x86_64|wsl/x86_64) PLAT=linux-x86_64 ;;
  linux/aarch64) PLAT=linux-aarch64 ;;   # Raspberry Pi OS 64-bit, any arm64 Linux with glibc 2.31+
  macos/aarch64) PLAT=macos-aarch64 ;;
  *) PLAT='' ;;
esac
sha256() { if command -v sha256sum >/dev/null; then sha256sum | cut -c1-64; else shasum -a 256 | cut -c1-64; fi; }
RELEASES=${YGG_RELEASES:-https://github.com/veraldar/yggdrasil/releases}
REL_HOME=${XDG_DATA_HOME:-$HOME/.local/share}/yggdrasil/release

# ------------------------------------------------------------------ the release: signed, checked
fetch() { curl -fsSL --retry 3 --proto '=https,http' -o "$2" "$1"; }
REL_DIR=''
release_sums() { # BASE — BASE/SHA256SUMS into $REL_DIR, verified: signed by YGG_SIGNER, else stop here
  local base=$1 signers
  [ -n "$REL_DIR" ] || { REL_DIR=$(mktemp -d); trap 'rm -rf "$REL_DIR"' EXIT; }
  say "release: $base/SHA256SUMS (+ its signature)"
  fetch "$base/SHA256SUMS" "$REL_DIR/SHA256SUMS" || die "cannot download $base/SHA256SUMS — check the network and that the release exists"
  fetch "$base/SHA256SUMS.sig" "$REL_DIR/SHA256SUMS.sig" || die "the release at $base has no signature (SHA256SUMS.sig) — refusing it"
  signers=$REL_DIR/allowed_signers
  printf '%s\n' "$YGG_SIGNER" >"$signers"
  if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ]; then
    warn "TEST ONLY: trusting the release signers in $YGG_RELEASE_TEST_SIGNERS, not the built-in key"
    cat "$YGG_RELEASE_TEST_SIGNERS" >"$signers"
  fi
  ssh-keygen -Y verify -f "$signers" -I release@yggdrasil -n yggdrasil-release -s "$REL_DIR/SHA256SUMS.sig" \
    <"$REL_DIR/SHA256SUMS" >/dev/null 2>&1 \
    || die "the SHA256SUMS at $base is NOT signed by the yggdrasil release key — refusing it (a tampered or foreign release)"
  say "release: signature OK (the yggdrasil release key)"
}
sum_of() { sed -n "s/^\([0-9a-f]\{64\}\)  $1\$/\1/p" "$REL_DIR/SHA256SUMS" | head -1; }
release_base() { if [ -n "$1" ]; then echo "$RELEASES/download/v${1#v}"; else echo "$RELEASES/latest/download"; fi; }
newer() { # A B — is version A newer than B? A pre-release is OLDER than its release
  [ "$1" = "$2" ] && return 1
  local a=${1%%-*} b=${2%%-*}
  if [ "$a" != "$b" ]; then [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -1)" = "$a" ]; return; fi
  case $1/$2 in
    *-*/*-*) [ "$(printf '%s\n%s\n' "${1#*-}" "${2#*-}" | sort -V | tail -1)" = "${1#*-}" ] ;;
    *-*/*) return 1 ;;
    *) return 0 ;;
  esac
}
major_of() { printf '%s' "${1%%-*}" | cut -d. -f1; }
# only a release that carries this installer counts: a pre-v1 release (v0.9.2) has no root/install/root.sh,
# and exec-ing into it would end the install there
unpacked() { local d; for d in "$REL_HOME"/*/.verified; do if [ -f "$d" ] && [ -f "$(dirname "$d")/root/install/root.sh" ]; then basename "$(dirname "$d")"; fi; done | sort -V; }
bootstrap() { # WHY — the signed release (--version/YGG_VERSION, else this script's own — a newer
  #             unpacked one wins — else the LATEST PUBLISHED; offline: the newest unpacked), unpacked,
  #             then THAT release's root.sh runs with our arguments: prebuilt everything, nothing to compile
  local want base tgz newest
  [ -n "$PLAT" ] || die "$1, and there is no prebuilt release for $OS $ARCH — use a Linux x86_64 or arm64 computer (a Raspberry Pi 4/5 with a 64-bit OS), an Apple-silicon Mac, or build from a git checkout"
  local g need=() d free_mb
  if [ $OS != macos ]; then
    g=$(ldd --version 2>&1 | head -1 | grep -o '[0-9][0-9]*\.[0-9][0-9]*$' || true)
    [ -n "$g" ] || die "$1, and this Linux has no glibc (musl?): the release needs glibc $MIN_GLIBC or newer (Debian 11+, Ubuntu 20.04+)"
    [ "$(printf '%s\n%s\n' "$MIN_GLIBC" "$g" | sort -V | head -1)" = "$MIN_GLIBC" ] ||
      die "$1, and this Linux's C library is glibc $g: the release needs $MIN_GLIBC or newer. Nothing was downloaded."
  fi
  command -v curl >/dev/null || need+=(curl ca-certificates)
  command -v ssh-keygen >/dev/null || need+=(openssh-client)
  { command -v sha256sum || command -v shasum; } >/dev/null && command -v tar >/dev/null || need+=(coreutils tar)
  [ ${#need[@]} = 0 ] || die "$1; fetching and checking the release needs: ${need[*]} — first: $(pkg_hint "${need[@]}"). Nothing was downloaded."
  d=${XDG_DATA_HOME:-$HOME/.local/share}; while [ ! -d "$d" ]; do d=$(dirname "$d"); done
  free_mb=$(( $(df -Pk "$d" | awk 'NR==2 {print $4}') / 1024 ))
  [ "$free_mb" -ge 700 ] || die "$1, and only $free_mb MB are free in $d: the release needs about 700 MB. Nothing was downloaded."
  newest=$(unpacked | tail -1)
  want=${WANT_VERSION:-${YGG_VERSION:-}}
  if [ -z "$want" ] && [ $UPDATE = 0 ]; then
    want=$YGG_RELEASE
    if [ -n "$want" ]; then
      # a release of its own (the tarball's copy, or --version/YGG_VERSION): a NEWER unpacked one
      # still wins — run what is already on the computer rather than something older
      [ -n "$newest" ] && newer "$newest" "$want" && want=$newest
    elif [ -n "$newest" ]; then
      # the trunk's copy, no version asked: the LATEST PUBLISHED release — never a quiet local one
      # (a stale unpack must not shadow what the tree publishes now). Offline: the newest unpacked
      # release is the fallback.
      if curl -fsI --max-time 10 "$(release_base '')/SHA256SUMS" >/dev/null 2>&1; then
        want=''   # the branch below fetches the latest signed sums and names the release
      else
        warn "cannot reach $RELEASES — using the release already on this computer ($newest)"
        want=$newest
      fi
    fi
  fi
  if [ -z "$want" ] || [ ! -f "$REL_HOME/$want/.verified" ]; then
    base=$(release_base "$want")
    release_sums "$base"
    [ -n "$want" ] || want=$(sed -n "s/^[0-9a-f]\{64\}  yggdrasil-\([0-9][0-9A-Za-z.+-]*\)-$PLAT\.tar\.gz\$/\1/p" "$REL_DIR/SHA256SUMS" | head -1)
    tgz=yggdrasil-$want-$PLAT.tar.gz
    [ -n "$want" ] && [ -n "$(sum_of "$tgz")" ] || die "the release${want:+ v$want} has no build for $OS $ARCH ($tgz)"
    # this very script, when it belongs to that release: the one the release signed, or stop here
    if [ -n "$YGG_RELEASE" ] && [ "$want" = "$YGG_RELEASE" ] && [ -f "$0" ] && [ -n "$(sum_of root.sh)" ] &&
       [ "$(sha256 <"$0")" != "$(sum_of root.sh)" ]; then
      die "this root.sh is not the one release v$YGG_RELEASE signed — download it again: $base/root.sh"
    fi
  fi
  if [ ! -f "$REL_HOME/$want/.verified" ]; then
    say "$1: the signed release $want ($base/$tgz)"
    fetch "$base/$tgz" "$REL_DIR/$tgz" || die "cannot download $base/$tgz"
    [ "$(sha256 <"$REL_DIR/$tgz")" = "$(sum_of "$tgz")" ] || die "$tgz does not match SHA256SUMS — refusing to install it"
    mkdir -p "$REL_HOME"; rm -rf "$REL_HOME/.$want.new"; mkdir -p "$REL_HOME/.$want.new"
    tar -xzf "$REL_DIR/$tgz" -C "$REL_HOME/.$want.new" --strip-components=1 --no-same-owner || die "could not unpack $tgz"
    grep -qx "yggdrasil $want" "$REL_HOME/.$want.new/RELEASE" 2>/dev/null || die "$tgz holds another release than $want — refusing it"
    sum_of "$tgz" >"$REL_HOME/.$want.new/.verified"
    rm -rf "${REL_HOME:?}/$want"; mv "$REL_HOME/.$want.new" "$REL_HOME/$want"
    say "release: $want unpacked in $REL_HOME/$want (signature + sha256 checked)"
  fi
  [ -n "$REL_DIR" ] && rm -rf "$REL_DIR"
  [ -n "$TRUNK_URL_BAKED" ] && [ "$TRUNK_URL_BAKED" != '@TRUNK_URL@' ] && export YGG_TRUNK_URL_BAKED="$TRUNK_URL_BAKED"
  [ -n "$TRUNK_KEY_BAKED" ] && [ "$TRUNK_KEY_BAKED" != '@TRUNK_KEY@' ] && export YGG_TRUNK_KEY_BAKED="$TRUNK_KEY_BAKED"
  exec bash "$REL_HOME/$want/root/install/root.sh" ${ARGS[@]+"${ARGS[@]}"}
}
# alone (downloaded, or from a checkout with no binaries): the release first; --version names another
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
IN_CHECKOUT=0; [ -f "$HERE/model-step.sh" ] && IN_CHECKOUT=1
if [ $UNINSTALL = 0 ] && [ $STOP = 0 ] && [ $UPDATE = 0 ]; then
  if [ $IN_CHECKOUT = 0 ] || { [ -n "$WANT_VERSION" ] && [ "$(sed -n '1s/^yggdrasil //p' "$REPO/RELEASE" 2>/dev/null)" != "$WANT_VERSION" ]; }; then
    bootstrap "this root.sh came alone"
  fi
fi

# ------------------------------------------------------------------------------ where things go
DIR=${DIR:-$HOME/.local/share/yggdrasil-root}
case $DIR in /*) ;; *) DIR=$PWD/$DIR ;; esac
CONF=$DIR/root.conf
BIN=$DIR/bin
LOG=$DIR/log
RUN=$DIR/run
STATEF=$DIR/trunk-state.json
confget() { [ -f "$CONF" ] && sed -n "s/^$1=//p" "$CONF" | tail -1 || true; }
CHANGED=0
put() { # put FILE MODE < content — replace only when the content differs; sets CHANGED
  local tmp; tmp=$(mktemp "$1.XXXXXX"); cat >"$tmp"; chmod "$2" "$tmp"
  if [ -f "$1" ] && cmp -s "$tmp" "$1"; then rm -f "$tmp"; else mv -f "$tmp" "$1"; CHANGED=1; fi
}
copy() { # copy SRC DEST MODE
  if [ -f "$2" ] && cmp -s "$1" "$2"; then return 0; fi
  cp "$1" "$2.new.$$"; chmod "$3" "$2.new.$$"; mv -f "$2.new.$$" "$2"; CHANGED=1
}
pid_alive() { [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null && ! grep -q '^State:[[:space:]]*Z' "/proc/$1/status" 2>/dev/null; }
proc_args() { if [ -r "/proc/$1/cmdline" ]; then tr '\0' ' ' <"/proc/$1/cmdline"; else ps -p "$1" -o args= 2>/dev/null; fi; }
sup_pids() { # every live supervisor of THIS root — the pidfile is only a hint. The nohup supervisor writes
  # $RUN/supervise.pid at startup, but a generation it killed races the same file: its trap `rm -f`s the
  # pid the fresh one just wrote (or the file is empty/missing after a crash) — own-trunk h3k 12-13: the
  # --update then started a second supervisor, the old keyless brain kept the port and the root answered
  # keyless while looking healthy. Discovery walks /proc: zombies never count, and only leaders (their
  # parent is not itself a supervise of this root) are listed — the loop subshells share the cmdline.
  local d p pp
  if [ ! -d /proc/self ]; then # macOS: ps lists the same (pid, parent, state, command line)
    ps -axo pid=,ppid=,stat=,command= 2>/dev/null | awk -v b="$BIN" '
      { cmd = $0; sub(/^ *[0-9]+ +[0-9]+ +[^ ]+ /, "", cmd); pid[$1] = $2; st[$1] = $3; hit[$1] = index(cmd, b "/supervise") > 0 }
      END { for (p in hit) if (hit[p] && st[p] !~ /^Z/ && !hit[pid[p]]) print p }'
  fi
  for d in /proc/[0-9]*; do
    p=${d#/proc/}
    [ -r "$d/cmdline" ] || continue
    grep -aq "$BIN/supervise" "$d/cmdline" 2>/dev/null || continue
    pid_alive "$p" || continue
    pp=$(awk '/^PPid:/{print $2}' "$d/status" 2>/dev/null || true)
    [ -n "$pp" ] && grep -aq "$BIN/supervise" "/proc/$pp/cmdline" 2>/dev/null && continue
    printf '%s\n' "$p"
  done
  p=$(cat "$RUN/supervise.pid" 2>/dev/null || true)
  if pid_alive "$p" && proc_args "$p" | grep -q "$BIN/supervise"; then printf '%s\n' "$p"; fi
}
sup_stop() { # TERM every supervisor of this root and wait until they are gone (each one's trap kills its
  # loops + children). Returns 1 if some are still alive after 10 s — start_all scans again anyway.
  local p
  for p in $(sup_pids | sort -u); do kill -TERM "$p" 2>/dev/null || true; done
  for _ in $(seq 40); do
    if [ -z "$(sup_pids | head -1)" ]; then return 0; fi
    sleep 0.25
  done
  return 1
}

# a launchd root must not silently turn nohup (its agents would come back at the next login, beside the
# supervisor): checked before anything is downloaded, rebound or stopped
if [ $OS = macos ] && [ $STOP = 0 ] && [ $UNINSTALL = 0 ] && [ -z "${YGG_SUPERVISOR:-}" ] && [ "$(confget SUPERVISOR)" = launchd ] &&
   ! launchctl print "gui/$(id -u)" >/dev/null 2>&1; then
  die "this root runs under launchd, but this account has no GUI session now (gui/$(id -u)): log in on the Mac's screen and run this again (or YGG_SUPERVISOR=nohup to move it off launchd). Nothing was changed."
fi

# ------------------------------------------------------------------------------------ --update
if [ $UPDATE = 1 ]; then
  [ -f "$CONF" ] || die "no root here (no $CONF) — nothing to update"
  release_sums "$(release_base '')"
  NEWV=$(sed -n 's/^[0-9a-f]\{64\}  bifrost-net-\([0-9][0-9A-Za-z.+-]*\)-linux-[a-z0-9_]*$/\1/p' "$REL_DIR/SHA256SUMS" | head -1)
  [ -n "$NEWV" ] || die "the release names no bifrost-net version"
  HAVE=$(confget VERSION); HAVE=${HAVE:-$(unpacked | tail -1)}
  if [ -n "$HAVE" ] && ! newer "$NEWV" "$HAVE"; then
    if [ "$NEWV" = "$HAVE" ]; then say "update: $HAVE is the newest release"
    else warn "update: $NEWV is OLDER than $HAVE — keeping $HAVE"; fi
    NEWV=$HAVE
  fi
  if [ -n "$HAVE" ] && [ "$(major_of "$NEWV")" != "$(major_of "$HAVE")" ] && [ $MAJOR = 0 ]; then
    die "update: v$HAVE → v$NEWV crosses a MAJOR version (v$(major_of "$HAVE") → v$(major_of "$NEWV")).
    Read the new release notes, then: bash root.sh --update --major" 64
  fi
  rm -rf "$REL_DIR"; REL_DIR=''
  # re-run as a plain run of the new version: --update/--major/--version must not come along, or the
  # new process takes this very branch again. Call bootstrap directly rather than `exec bash "$0"`, so
  # `curl … | bash -s -- --update` works too (there $0 is "bash", not a script file) and the controlling
  # terminal stays attached across the exec into the new release's root.sh.
  REARGS=(); skip_next=0
  for a in ${ARGS[@]+"${ARGS[@]}"}; do
    if [ $skip_next = 1 ]; then skip_next=0; continue; fi
    case $a in --update|--major) ;; --version) skip_next=1 ;; *) REARGS+=("$a") ;; esac
  done
  UPDATE=0; WANT_VERSION=$NEWV; ARGS=(--version "v$NEWV" ${REARGS[@]+"${REARGS[@]}"})
  # --major does not come along (it would cross again), but a v0.9-joined root needs to know it was given:
  # the re-run's rebind (below) is the --major step of the switchover (spec §11 step 7)
  [ $MAJOR = 1 ] && export YGG_ROOT_MAJOR=1
  if [ $IN_CHECKOUT = 0 ] || [ "$(sed -n '1s/^yggdrasil //p' "$REPO/RELEASE" 2>/dev/null)" != "$NEWV" ]; then
    bootstrap "update to v$NEWV"
  fi
fi

# ------------------------------------------------------------------------ --stop / --uninstall
UNIT_DIR=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
AGENT_DIR=$HOME/Library/LaunchAgents
# launchd's label prefix. YGG_ROOT_LABEL: a second root beside a live one under the same Mac account (rigs: the
# platform rehearsal runs a throwaway root on the owner's Mac without touching the live root's agents)
LABEL=${YGG_ROOT_LABEL:-org.veraldar.yggdrasil-root}
printf '%s' "$LABEL" | grep -Eqx '[A-Za-z0-9][A-Za-z0-9.-]{2,100}' || die "YGG_ROOT_LABEL '$LABEL': letters, digits, dots and dashes only"
ALL_SERVICES=(brain bridge app wg librarian cclive voice livekit agent)
ALL_UNITS=(yggdrasil-root-brain.service yggdrasil-root-bridge.service yggdrasil-root-app.service)
ALL_UNITS+=(yggdrasil-root-wg.service yggdrasil-root-librarian.service yggdrasil-root-cclive.service)
ALL_UNITS+=(yggdrasil-root-voice.service yggdrasil-root-livekit.service yggdrasil-root-agent.service)
systemd_sees() {
  local real; real=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f6 || true); real=${real:-$HOME}
  [ "$UNIT_DIR" = "$real/.config/systemd/user" ] && command -v systemctl >/dev/null \
    && systemctl --user show-environment >/dev/null 2>&1
}
pick_supervisor() { # YGG_SUPERVISOR wins. A Mac account with no GUI session (a second user reached by ssh, kept
  # up by a system LaunchDaemon that runs bin/supervise) has no gui/<uid> domain to load agents into: nohup there.
  if [ -n "${YGG_SUPERVISOR:-}" ]; then echo "$YGG_SUPERVISOR"
  elif [ $OS = macos ]; then
    if launchctl print "gui/$(id -u)" >/dev/null 2>&1; then echo launchd; else echo nohup; fi
  elif systemd_sees; then echo systemd; else echo nohup; fi
}
stop_services() {
  local sup p u s; sup=$(confget SUPERVISOR)
  case $sup in
    systemd) systemctl --user disable --now ${ALL_UNITS[@]+"${ALL_UNITS[@]}"} >/dev/null 2>&1 || true ;;
    launchd) for s in "${ALL_SERVICES[@]}"; do launchctl bootout "gui/$(id -u)/$LABEL.$s" 2>/dev/null || true; done ;;
  esac
  p=$(cat "$RUN/supervise.pid" 2>/dev/null || true)
  if pid_alive "$p" && proc_args "$p" | grep -q "$BIN/supervise"; then
    kill -TERM "$p" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do pid_alive "$p" || break; sleep 0.5; done
  fi
  if [ "$sup" = nohup ] || [ -z "$sup" ]; then sup_stop || true; fi
  say "stopped${sup:+ ($sup)}"
}
retire_v0() { # after a rebind: the v0.9 join's own pieces stop for good (its brain and wg units become v1's).
  # One unit per systemctl call: `systemctl … A B` does nothing at all when B is not loaded (12-14). Kept, not
  # deleted, in $DIR/v0-retired (the way back with root.v0.json).
  local d=$DIR/v0-retired u s f
  mkdir -p "$d" && chmod 700 "$d"
  case $(confget SUPERVISOR) in
    systemd) for u in yggdrasil-root-dial.service yggdrasil-root-refill.timer yggdrasil-root-refill.service; do
               systemctl --user disable --now "$u" >/dev/null 2>&1 || true
             done ;;
    launchd) for s in dial refill; do launchctl bootout "gui/$(id -u)/$LABEL.$s" 2>/dev/null || true; done ;;
  esac
  for u in yggdrasil-root-dial.service yggdrasil-root-refill.timer yggdrasil-root-refill.service; do
    if [ -f "$UNIT_DIR/$u" ]; then mv -f "$UNIT_DIR/$u" "$d/"; fi
  done
  for s in dial refill; do if [ -f "$AGENT_DIR/$LABEL.$s.plist" ]; then mv -f "$AGENT_DIR/$LABEL.$s.plist" "$d/"; fi; done
  for f in link-tokens join-qr.png bin/run-dialer bin/root-dial.py bin/rootjoin.py; do
    if [ -e "$DIR/$f" ]; then mv -f "$DIR/$f" "$d/"; fi
  done
  if systemd_sees; then systemctl --user daemon-reload || true; fi
  say "the v0.9 dialer and link-token refill are retired (kept in $d); the nohup supervisor restarts below"
}
if [ $STOP = 1 ]; then
  [ -f "$CONF" ] || die "nothing here to stop: $CONF missing"
  stop_services
  exit 0
fi
if [ $UNINSTALL = 1 ]; then
  GONE=()
  for u in ${ALL_UNITS[@]+"${ALL_UNITS[@]}"}; do [ -e "$UNIT_DIR/$u" ] && GONE+=("$UNIT_DIR/$u  (unit)"); done
  for s in "${ALL_SERVICES[@]}"; do [ -e "$AGENT_DIR/$LABEL.$s.plist" ] && GONE+=("$AGENT_DIR/$LABEL.$s.plist"); done
  [ -e "$DIR" ] && GONE+=("$DIR/  (this root: its join, keys, model key, brain data, logs)")
  OWN_REL=0
  [ -d "$REL_HOME" ] && [ ! -d "${XDG_CONFIG_HOME:-$HOME/.config}/bifrost" ] && OWN_REL=1 && GONE+=("$REL_HOME/  (the unpacked releases)")
  if [ ${#GONE[@]} = 0 ]; then say "no root here — nothing to remove"; exit 0; fi
  echo "This removes this root from this computer (the tree keeps the others; revoke it on your phone if you like):"
  printf '    %s\n' "${GONE[@]}"
  if [ $YES = 0 ]; then
    [ -t 0 ] || die "--uninstall asks first: add -y to remove without a question" 64
    read -r -p "remove all of this? [y/N] " a
    case $a in y|Y|yes|YES) ;; *) die "nothing removed" ;; esac
  fi
  [ -f "$CONF" ] && stop_services
  for u in ${ALL_UNITS[@]+"${ALL_UNITS[@]}"}; do rm -f "$UNIT_DIR/$u"; done
  systemd_sees && systemctl --user daemon-reload
  for s in "${ALL_SERVICES[@]}"; do rm -f "$AGENT_DIR/$LABEL.$s.plist"; done
  rm -rf "$DIR"
  if [ $OWN_REL = 1 ]; then rm -rf "$REL_HOME"; rmdir "$(dirname "$REL_HOME")" 2>/dev/null || true; fi
  say "removed. On your trunk: revoke this root from a device (/roots, hold to remove) if it should not come back."
  exit 0
fi

# ------------------------------------------------------------------------------- --rejoin
# A computer the trunk removed (or that an unclaim cut off): the trunk refuses its keys for good, so it
# joins as a NEW root. Drop this root's identity (root.key, wg.key, root.json, pending.json) and fall
# through to the normal join. Kept: bridge-dtls.json (a changed pin alarms every phone), the data
# folder, the model key (brain.env), the unpacked releases.
if [ $REJOIN = 1 ]; then
  [ -f "$CONF" ] && [ -f "$DIR/root.key" -o -f "$DIR/root.json" -o -f "$DIR/pending.json" ] \
    || die "nothing to rejoin: this computer never joined a trunk ($CONF) — to join: bash root.sh" 64
  echo "This computer leaves its old place in $(confget TRUNK) and asks to join again as a new root."
  echo "    removed:  root.key  wg.key  root.json  pending.json   (in $DIR)"
  echo "    kept:     bridge-dtls.json, the data folder, the model key, the voice models, the unpacked releases"
  if [ $YES = 0 ]; then
    if [ -t 0 ]; then
      read -r -p "rejoin? [y/N] " a || a=n
    elif [ ! /dev/stdin -ef /dev/null ] && ( : </dev/tty ) 2>/dev/null; then
      read -r -p "rejoin? [y/N] " a </dev/tty || a=n
    else
      die "--rejoin asks first: add -y to go on without a question" 64
    fi
    a=${a%$'\r'}
    case $a in y|Y|yes|YES) ;; *) die "nothing changed" ;; esac
  fi
  # stop_services + deleting root.key/wg.key/root.json/pending.json wait until after the model check, so a
  # keyless re-run without a terminal stops before changing anything.
fi

# ---------------------------------------------------------------------- the trunk we join
JOINED=0; [ $REJOIN = 0 ] && [ -f "$DIR/root.json" ] && JOINED=1
# A v0.9 join (join.sh) in this folder: root.json holds hub + root_secret and no trunk key. With --major it moves
# to the v1 trunk its hub became (spec §11 step 7): a rebind instead of an enrollment — the same root id,
# WireGuard key and address, no new approval — then its v0.9 dialer and token refill are retired.
V0JOIN=0
if [ $JOINED = 1 ] && [ -n "$PY" ] && "$PY" -c 'import json, sys
d = json.load(open(sys.argv[1]))
sys.exit(0 if isinstance(d, dict) and d.get("root_secret") and d.get("hub") and not d.get("trunk_key") else 1)' "$DIR/root.json" 2>/dev/null; then
  V0JOIN=1; JOINED=0
  if [ $MAJOR = 0 ] && [ "${YGG_ROOT_MAJOR:-0}" != 1 ]; then
    die "this computer joined the v0.9 way (join.sh, hub $(confget HUB)). Once that hub runs the v1 trunk:
    bash root.sh --update --major   — it keeps this root's id and address; no new approval" 64
  fi
  TRUNK=${TRUNK:-$(confget HUB)}
fi
TRUNK=${TRUNK:-$(confget TRUNK)}
if [ -z "$TRUNK" ]; then
  if [ -n "$TRUNK_URL_BAKED" ] && [ "$TRUNK_URL_BAKED" != '@TRUNK_URL@' ]; then TRUNK=$TRUNK_URL_BAKED
  elif [ -n "${YGG_TRUNK_URL_BAKED:-}" ]; then TRUNK=$YGG_TRUNK_URL_BAKED; fi
fi
TRUNK=${TRUNK%/}
if [ "$TRUNK" = '@TRUNK_URL@' ] || [ -z "$TRUNK" ]; then TRUNK=''; fi   # an un-baked checkout copy
if [ -z "$TRUNK" ] && [ $JOINED = 1 ]; then TRUNK=$(confget TRUNK); fi
case $TRUNK in
  '') die "which trunk? bash root.sh --trunk https://<your trunk>  (the address your phone uses)" 64 ;;
  https://*|http://*) ;;
  *) die "--trunk must start with https:// (got '$TRUNK')" 64 ;;
esac
case $TRUNK in *[!A-Za-z0-9:/._~%@+-]*) die "--trunk: unexpected characters in $TRUNK" 64 ;; esac
if [ $JOINED = 1 ] && [ "$TRUNK" != "$(confget TRUNK)" ]; then
  die "this root belongs to $(confget TRUNK) — to join $TRUNK instead, first: bash root.sh --uninstall" 64
fi
# The command that runs this installer again, as most people got it: piped from the trunk. Never `bash root.sh`
# or `bash "$0"`: after `curl … | bash` there is no root.sh in their folder, and $0 is the unpacked release's copy.
# -y: a piped script has no terminal to ask on (--rejoin and --uninstall ask first).
again() { printf 'curl -fsSL %s/install/root.sh | bash%s' "$TRUNK" "${1:+ -s -- $*}"; }
# A computer the trunk removed (the bridge's own word, trunk-state.json link.state = revoked): the trunk refuses
# its keys for good. Stop here — before anything is written or started — and say the one command that works.
removed() { # [WHEN] — the removed computer's words, then exit 7
  printf '\033[1;31mxx\033[0m  %s\n' "this computer was removed from $TRUNK${1:+ $1} — the trunk refuses its old keys, so it cannot come back as root $(confget ROOT_ID)." >&2
  printf '    %s\n' "To join again as a new root (you approve it on your phone; this computer's data and model key stay):" "" \
    "    $(again --rejoin -y)" "" >&2
  exit 7
}
if [ $JOINED = 1 ] && [ $REJOIN = 0 ] &&
   [ "$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]))["link"]["state"])' "$STATEF" 2>/dev/null || true)" = revoked ]; then
  removed "(nothing was started)"
fi
HOSTN=${HOSTNAME:-$(uname -n)}; HOSTN=${HOSTN%%.*}
[ -n "$NAME" ] || NAME=$(confget NAME)
[ -n "$NAME" ] || NAME=$(printf '%s' "$HOSTN" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-48)
[ -n "$PROJECT_DIR" ] || PROJECT_DIR=$(confget PROJECT_DIR); PROJECT_DIR=${PROJECT_DIR:-$HOME}
[ -d "$PROJECT_DIR" ] || die "--project-dir $PROJECT_DIR: not a directory"

# --------------------------------------------------------------------------------- the model
# model-step.sh: the same choices and words as install.sh and the Windows installer (E8).
# shellcheck source=root/install/model-step.sh
. "$HERE/model-step.sh"
export -n YGG_UPSTREAM_API_KEY 2>/dev/null || true
if [ -n "$UPSTREAM_FILE" ]; then
  [ -r "$UPSTREAM_FILE" ] || die "--upstream-env $UPSTREAM_FILE: not readable"
  while IFS= read -r l || [ -n "$l" ]; do
    l=${l%$'\r'}; l=${l#export }
    case $l in YGG_UPSTREAM_*=*|YGG_MAX_TOKENS=*) ;; *) continue ;; esac
    k=${l%%=*} v=${l#*=}
    case $v in \"*\") v=${v#\"}; v=${v%\"} ;; \'*\') v=${v#\'}; v=${v%\'} ;; esac
    printf -v "$k" '%s' "$v"
  done <"$UPSTREAM_FILE"
fi
brain_env_raw() { # KEY FILE — last raw value in FILE (only CR stripped; preserves quotes for healing)
  local v
  v=$(sed -n "s/^$1=//p" "$2" 2>/dev/null | tail -1 || true)
  printf '%s' "${v%$'\r'}"
}
brain_env_val() { # KEY FILE — last value in FILE (quotes/CR stripped)
  local v
  v=$(brain_env_raw "$1" "$2")
  case $v in \"*\") v=${v#\"}; v=${v%\"} ;; \'*\') v=${v#\'}; v=${v%\'} ;; esac
  printf '%s' "$v"
}
brain_env_has_key() { local v; v=$(brain_env_val YGG_UPSTREAM_API_KEY "$1"); [ -n "$v" ]; }
BRAIN_URL='' BRAIN_STYLE='' BRAIN_MODEL_RAW=''
if [ -f "$DIR/brain.env" ]; then
  BRAIN_URL=$(brain_env_val YGG_UPSTREAM_BASE_URL "$DIR/brain.env")
  BRAIN_STYLE=$(brain_env_val YGG_UPSTREAM_STYLE "$DIR/brain.env")
  BRAIN_MODEL_RAW=$(brain_env_raw YGG_UPSTREAM_MODEL "$DIR/brain.env")
fi
if [ "$MODEL_PROVIDER_ARG" = same ]; then
  die "--model-provider same was a v0.9 idea: pick zai, openrouter, anthropic, openai or other" 64
elif [ -n "$MODEL_PROVIDER_ARG" ]; then
  model_from_provider "$MODEL_PROVIDER_ARG" "$MODEL_ARG" || die "$MODEL_ERR" 64
elif [ -n "$MODEL_ARG" ]; then
  die "--model goes with --model-provider" 64
elif [ -z "${YGG_UPSTREAM_BASE_URL:-}" ] && [ -z "$BRAIN_URL" ]; then
  # Asked at the terminal — also under `curl … | bash` (stdin is the pipe: the answers come from /dev/tty). No
  # terminal at all: say what to run instead and stop, before anything is written (never a silent default).
  if [ -n "${YGG_UPSTREAM_API_KEY:-}" ] && ! model_input; then
    die "YGG_UPSTREAM_API_KEY is set, but not whose it is: add --model-provider zai|openrouter|anthropic|openai (or --upstream-env FILE)" 64
  fi
  if [ -n "$TRUNK" ]; then ASK_CMD="bash <(curl -fsSL $TRUNK/install/root.sh)"; else ASK_CMD="bash root.sh"; fi
  model_need_terminal "$ASK_CMD" || exit 64
  model_step home || die "no model chosen" 64
elif [ -z "${YGG_UPSTREAM_API_KEY:-}" ] && ! brain_env_has_key "$DIR/brain.env" &&
     model_provider_of_url "${YGG_UPSTREAM_BASE_URL:-$BRAIN_URL}"; then
  # Break #10b: roots installed by 1.1.0–1.1.2 have brain.env with a provider base URL but no API key (break #10
  # unset it before writing brain.env). A provider that needs a key (zai, openrouter, anthropic, openai) cannot
  # answer without one; "other" (e.g. a local model) is left alone.
  if model_input; then
    warn "this computer has no $P_LABEL API key in $DIR/brain.env — without it the brain cannot answer."
    model_ask_key "$MODEL_PROVIDER" || die "no model key entered" 64
  else
    if [ $REJOIN = 1 ]; then ASK_KEY_CMD=$(again --rejoin -y); _rejoin_opt=" --rejoin -y"
    else ASK_KEY_CMD=$(again); _rejoin_opt=''; fi
    {
      printf '\033[1;31mxx\033[0m  %s\n' "this computer has no $P_LABEL API key in $DIR/brain.env, so the brain cannot answer."
      printf '    %s\n' "Nothing was changed. There is no terminal here to ask you for it." \
        "Run this where you can type (it asks only for your $P_LABEL API key):" \
        "  $ASK_KEY_CMD" \
        "(or without a terminal: curl -fsSL $TRUNK/install/root.sh | YGG_UPSTREAM_API_KEY=<key> bash -s -- --model-provider $MODEL_PROVIDER$_rejoin_opt  or  --upstream-env FILE)"
    } >&2
    exit 64
  fi
fi
# Break #12: normalize & heal model names (e.g. `[glm-5.3-flash]` typed at an earlier menu and kept in brain.env),
# then live-check model + key against the chosen upstream whenever a key is known — before changing any files.
EFF_URL=${YGG_UPSTREAM_BASE_URL:-$BRAIN_URL}
EFF_KEY=${YGG_UPSTREAM_API_KEY:-}
if [ -z "$EFF_KEY" ] && [ -f "$DIR/brain.env" ]; then
  EFF_KEY=$(brain_env_val YGG_UPSTREAM_API_KEY "$DIR/brain.env")
fi
EFF_PROVIDER=other; EFF_LABEL=''; _def_style=openai
if [ -n "$EFF_URL" ]; then
  if model_provider_of_url "$EFF_URL"; then EFF_PROVIDER=$MODEL_PROVIDER; EFF_LABEL=$P_LABEL; _def_style=$P_STYLE
  else model_label_of_url "$EFF_URL"; EFF_LABEL=$MODEL_LABEL; fi
fi
EFF_STYLE=${YGG_UPSTREAM_STYLE:-${BRAIN_STYLE:-$_def_style}}
EFF_MODEL=''
if [ -n "${YGG_UPSTREAM_MODEL:-}" ]; then
  RAW_MODEL=$YGG_UPSTREAM_MODEL; EFF_MODEL_SRC=new
else
  RAW_MODEL=$BRAIN_MODEL_RAW; EFF_MODEL_SRC=env
fi
if [ -n "$RAW_MODEL" ]; then
  model_normalize "$RAW_MODEL"
  if [ "$MODEL_NORM" != "$RAW_MODEL" ] && model_name_ok "$MODEL_NORM"; then
    [ "$EFF_MODEL_SRC" = env ] && say "model name fixed: $RAW_MODEL → $MODEL_NORM"
    YGG_UPSTREAM_MODEL=$MODEL_NORM
    EFF_MODEL=$MODEL_NORM
  elif model_name_ok "$MODEL_NORM"; then
    EFF_MODEL=$MODEL_NORM
  else
    if model_input; then
      warn "model name '$RAW_MODEL' is not valid (no spaces or brackets) — pick another."
      model_ask_model "$EFF_PROVIDER" || { unset EFF_KEY YGG_UPSTREAM_API_KEY; die "no model chosen" 64; }
      EFF_MODEL=$YGG_UPSTREAM_MODEL
    else
      if [ $REJOIN = 1 ]; then ASK_FIX_CMD=$(again --rejoin -y); _rejoin_opt=" --rejoin -y"
      else ASK_FIX_CMD=$(again); _rejoin_opt=''; fi
      {
        printf '\033[1;31mxx\033[0m  %s\n' "model name '$RAW_MODEL' is not valid (no spaces or brackets)."
        printf '    %s\n' "Nothing was changed. There is no terminal here to ask you for another model." \
          "Run this where you can type:" \
          "  $ASK_FIX_CMD" \
          "(or set a valid model up front: --model-provider ${EFF_PROVIDER:-zai} --model <model>$_rejoin_opt  or  --upstream-env FILE)"
      } >&2
      unset EFF_KEY YGG_UPSTREAM_API_KEY
      exit 64
    fi
  fi
fi
if [ -n "$EFF_KEY" ] && [ -n "$EFF_URL" ] && [ -n "$EFF_MODEL" ]; then
  while :; do
    probe_rc=0
    model_probe "$EFF_URL" "$EFF_STYLE" "$EFF_MODEL" "$EFF_KEY" || probe_rc=$?
    case $probe_rc in
      0) break ;;
      2) # unknown model
        if model_input; then
          warn "the model '$EFF_MODEL' is unknown to $EFF_LABEL — pick another."
          model_ask_model "$EFF_PROVIDER" || { unset EFF_KEY YGG_UPSTREAM_API_KEY; die "no model chosen" 64; }
          EFF_MODEL=$YGG_UPSTREAM_MODEL
        else
          if [ $REJOIN = 1 ]; then ASK_FIX_CMD=$(again --rejoin -y); _rejoin_opt=" --rejoin -y"
          else ASK_FIX_CMD=$(again); _rejoin_opt=''; fi
          {
            printf '\033[1;31mxx\033[0m  %s\n' "the model '$EFF_MODEL' is unknown to $EFF_LABEL."
            printf '    %s\n' "Nothing was changed. There is no terminal here to ask you for another model." \
              "Run this where you can type:" \
              "  $ASK_FIX_CMD" \
              "(or set a valid model up front: --model-provider ${EFF_PROVIDER:-zai} --model <model>$_rejoin_opt  or  --upstream-env FILE)"
          } >&2
          unset EFF_KEY YGG_UPSTREAM_API_KEY
          exit 64
        fi
        ;;
      3) # auth refused
        if model_input; then
          warn "the key was refused by $EFF_LABEL — enter it again."
          if [ "$EFF_PROVIDER" != other ]; then
            model_ask_key "$EFF_PROVIDER" || { unset EFF_KEY YGG_UPSTREAM_API_KEY; die "no model key entered" 64; }
          else
            read -r -s -u "$MODEL_FD" -p "Key (not shown; empty for a model on your own network): " YGG_UPSTREAM_API_KEY || { unset EFF_KEY YGG_UPSTREAM_API_KEY; die "no model key entered" 64; }; echo
            YGG_UPSTREAM_API_KEY=${YGG_UPSTREAM_API_KEY%$'\r'}
          fi
          EFF_KEY=${YGG_UPSTREAM_API_KEY:-}
          [ -n "$EFF_KEY" ] || break
        else
          if [ $REJOIN = 1 ]; then ASK_FIX_CMD=$(again --rejoin -y); _rejoin_opt=" --rejoin -y"
          else ASK_FIX_CMD=$(again); _rejoin_opt=''; fi
          {
            printf '\033[1;31mxx\033[0m  %s\n' "the key was refused by $EFF_LABEL."
            printf '    %s\n' "Nothing was changed. There is no terminal here to ask you for it." \
              "Run this where you can type:" \
              "  $ASK_FIX_CMD"
          } >&2
          unset EFF_KEY YGG_UPSTREAM_API_KEY
          exit 64
        fi
        ;;
      5) # key refused for balance / plan / billing (z.ai 1113, anthropic billing, openai insufficient_quota, 402)
        if model_input; then
          warn "$EFF_LABEL refused this key: its account has no balance or plan. Recharge at $EFF_LABEL or give another key."
          read -r -s -u "$MODEL_FD" -p "New $EFF_LABEL API key (not shown; Enter to keep current key): " _new_key || { unset EFF_KEY YGG_UPSTREAM_API_KEY _new_key; die "no model key entered" 64; }; echo
          _new_key=${_new_key%$'\r'}
          if [ -z "$_new_key" ]; then
            warn "keeping the current key — the brain will not answer until the $EFF_LABEL account has balance or a plan."
            unset _new_key
            break
          fi
          YGG_UPSTREAM_API_KEY=$_new_key
          EFF_KEY=$_new_key
          unset _new_key
        else
          warn "$EFF_LABEL refused this key: its account has no balance or plan. Recharge at $EFF_LABEL or give another key."
          warn "continuing without a terminal — the brain will not answer until the $EFF_LABEL account is recharged or you set another key."
          break
        fi
        ;;
      *) # network / timeout / 429 / 5xx — warn and continue, never block
        warn "could not verify model '$EFF_MODEL' with $EFF_LABEL (${MODEL_PROBE_ERR:-unreachable}) — continuing"
        break
        ;;
    esac
  done
fi
unset EFF_KEY
# The model key (typed at the menu, YGG_UPSTREAM_API_KEY in the environment for --model-provider, or a line of
# --upstream-env): from here on only in MODEL_KEY — a shell variable never exported, so nothing this script starts
# (the enrollment helper, the services) gets it in its environment — until brain.env (600) is written, then gone.
# Until 1.1.2 it was unset HERE and brain.env was written from that same, now empty, variable: no root ever had
# its key ("no reply — upstream 400 … x-api-key header missing", the onboarding walk 12-03, break #10).
unset MODEL_KEY; MODEL_KEY=${YGG_UPSTREAM_API_KEY:-}
unset YGG_UPSTREAM_API_KEY

# --------------------------------------------------------------------------------- voice
# Propose installing default local voice models (~200 MB: Whisper tiny STT + Piper EN/FR TTS + LiveKit)
# once on an interactive terminal, unless the user already chose via flags, --skip voice, or root.conf.
CONF_VOICE=$(confget VOICE_ENABLED)
CONF_VOICE_URL=$(confget VOICE_URL)
VOICE_ENABLED=0
VOICE_URL=''
VOICE_DEFAULT_ANSWER=y   # the ONE constant: Enter at the voice question = y (install) or n (skip)
VOICE_ASKED=1   # 0 = nobody was asked (no terminal, -y): nothing is remembered, the next run at a terminal asks
if [ "$VOICE_FLAG" = no ]; then
  VOICE_ENABLED=0
  SKIP="${SKIP}voice,livekit,agent,"
elif [ -n "$VOICE_URL_ARG" ]; then
  VOICE_ENABLED=1
  VOICE_URL=$VOICE_URL_ARG
elif [ "$VOICE_FLAG" = yes ]; then
  VOICE_ENABLED=1
elif ! have voice; then
  VOICE_ENABLED=0
elif [ -n "$CONF_VOICE" ]; then
  VOICE_ENABLED=$CONF_VOICE
  [ "$VOICE_ENABLED" = 1 ] && VOICE_URL=$CONF_VOICE_URL
elif [ $YES = 0 ] && model_input; then
  echo "Voice: talk to your computer and hear it answer. Install it now?"
  echo "    It runs here: Whisper listens, Piper speaks, nothing leaves this computer."
  echo "    About 1 GB on disk, a download of about 450 MB, 3 to 8 minutes."
  echo "    Without it you type, and replies stay text. Later, any time:  $(again --voice)"
  _va=''
  # VOICE_DEFAULT_ANSWER: what Enter means. y = yes by default (the brief); owner decisions 5/7 (spec rev 4) may flip it to n.
  if [ "$VOICE_DEFAULT_ANSWER" = y ]; then _hint='[Y/n]'; else _hint='[y/N]'; fi
  read -r -u "$MODEL_FD" -p "  Install voice? $_hint: " _va || _va=n
  _va=${_va%$'\r'}
  case $_va in
    y|Y|yes|YES|Yes) VOICE_ENABLED=1 ;;
    n|N|no|NO|No) VOICE_ENABLED=0 ;;
    *) [ "$VOICE_DEFAULT_ANSWER" = y ] && VOICE_ENABLED=1 || VOICE_ENABLED=0 ;;
  esac
elif [ $YES = 1 ] && model_input; then
  # -y at an interactive terminal (e.g. `curl … | bash -s -- --rejoin -y`, which removed() prints):
  # take the prompt's default (VOICE_DEFAULT_ANSWER) rather than silently leaving voice off.
  if [ "$VOICE_DEFAULT_ANSWER" = y ]; then
    VOICE_ENABLED=1
    say "voice   installing it (-y says yes): about 1 GB on disk, a download of about 450 MB, 3 to 8 minutes — to leave it out: --no-voice"
  else
    VOICE_ENABLED=0 VOICE_ASKED=0
    say "voice not installed (-y) — to add it: $(again --voice)"
  fi
else
  VOICE_ENABLED=0 VOICE_ASKED=0
  say "voice not installed (no terminal to ask in) — to add it: $(again --voice)"
fi
[ "${MODEL_FD:-}" = 8 ] && { exec 8<&-; MODEL_FD=''; }
if [ $REJOIN = 1 ]; then
  stop_services
  rm -f "$DIR/root.key" "$DIR/wg.key" "$DIR/root.json" "$DIR/pending.json"
fi
mkdir -p "$DIR" "$BIN" "$LOG" "$RUN" "$DIR/data"
chmod 700 "$DIR"

# ------------------------------------------------------------------- ports (loopback, none shared)
# Nine loopback ports, each used by ONE thing: the brain, the app, the librarian, cc-live, and the bridge's
# block of five (bridge http, wg udp, wg relay, wg http, media = BRIDGE_PORT … +4). All of them are kept in
# root.conf, so a re-run or an update keeps them. Until 1.1.0 the librarian and cc-live were BRAIN_PORT+1/+2,
# never written down: with the defaults cc-live sat on 4182 = the app's port, the app could not start, and
# the phone got cc-live's {"error": "not allowed"} through the trunk. A re-run heals such a root: the app
# keeps its port, the librarian and cc-live move to free ones (the services are restarted).
port_free() { "$PY" -c 'import socket,sys; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", int(sys.argv[1])))' "$1" 2>/dev/null; }
PLAN=' '
planned() { case $PLAN in *" $1 "*) return 0 ;; esac; return 1; }
span_planned() { local i; for i in $(seq 0 $(( $2 - 1 ))); do planned $(( $1 + i )) && return 0; done; return 1; }
span_free() { local i; for i in $(seq 0 $(( $2 - 1 ))); do port_free $(( $1 + i )) || return 1; done; return 0; }
plan_add() { local i; for i in $(seq 0 $(( $2 - 1 ))); do PLAN="$PLAN$(( $1 + i )) "; done; }
PICKED=''
pick_port() { # START N — the first P ≥ START with P … P+N-1 free here and not planned for another piece
  local p=$1
  while span_planned "$p" "$2" || ! span_free "$p" "$2"; do
    p=$((p + 1)); [ "$p" -lt 65000 ] || die "no free loopback port from $1 on"
  done
  PICKED=$p; plan_add "$p" "$2"
}
PORT_NAMES=(BRAIN_PORT BRIDGE_PORT APP_PORT LIB_PORT CCLIVE_PORT)   # who keeps a port when two want it
port_span() { if [ "$1" = BRIDGE_PORT ]; then echo 5; else echo 1; fi; }
port_start() { case $1 in BRAIN_PORT) echo 4180 ;; APP_PORT) echo 4182 ;; BRIDGE_PORT) echo 4190 ;; LIB_PORT) echo 4181 ;; CCLIVE_PORT) echo 4183 ;; esac; }
LIB_PORT='' CCLIVE_PORT='' PORTS_MOVED=''
# 1. the ports given on the command line: kept as given, but never two on one port
for _pn in "${PORT_NAMES[@]}"; do
  _pv=${!_pn}; [ -n "$_pv" ] || continue
  case $_pv in *[!0-9]*) die "$_pn must be a number (got '$_pv')" 64 ;; esac
  span_planned "$_pv" "$(port_span "$_pn")" &&
    die "the ports given overlap: $_pn=$_pv (--brain-port, --app-port and --bridge-port … +4 must all differ)" 64
  plan_add "$_pv" "$(port_span "$_pn")"
done
# 2. root.conf: each kept, unless it lands on a port already planned for another piece (a 1.1.0 root
#    whose cc-live ran on the app's port) — then that piece moves to a free one
for _pn in "${PORT_NAMES[@]}"; do
  [ -z "${!_pn}" ] || continue
  _pv=$(confget "$_pn"); [ -n "$_pv" ] || continue
  case $_pv in *[!0-9]*) warn "root.conf: $_pn=$_pv is not a port — picking another"; continue ;; esac
  if span_planned "$_pv" "$(port_span "$_pn")"; then PORTS_MOVED="$PORTS_MOVED ${_pn%_PORT}"; continue; fi
  printf -v "$_pn" '%s' "$_pv"; plan_add "$_pv" "$(port_span "$_pn")"
done
# 3. the rest: the first free one from the defaults (4180 brain · 4181 librarian · 4182 app · 4183 cc-live ·
#    4190-4194 bridge); on an installed root a librarian or cc-live port missing from root.conf is a move
for _pn in "${PORT_NAMES[@]}"; do
  [ -z "${!_pn}" ] || continue
  case $_pn in LIB_PORT|CCLIVE_PORT) [ -n "$(confget BRAIN_PORT)" ] && [ -z "$(confget "$_pn")" ] && PORTS_MOVED="$PORTS_MOVED ${_pn%_PORT}" ;; esac
  pick_port "$(port_start "$_pn")" "$(port_span "$_pn")"; printf -v "$_pn" '%s' "$PICKED"
done
if [ -n "$PORTS_MOVED" ]; then
  PORTS_MOVED=$(printf '%s' "$PORTS_MOVED" | sed 's/BRAIN/brain/; s/APP/app/; s/BRIDGE/bridge/; s/LIB/librarian/; s/CCLIVE/cc-live/; s/^ //; s/ /, /g')
  say "ports: one per piece — brain :$BRAIN_PORT · app :$APP_PORT · librarian :$LIB_PORT · cc-live :$CCLIVE_PORT · bridge :$BRIDGE_PORT-$((BRIDGE_PORT + 4)) (moved: $PORTS_MOVED)"
fi
WG_UDP=$((BRIDGE_PORT + 1))    # the wg node's own udp; the bridge's relay is its +2
WG_RELAY=$((BRIDGE_PORT + 2))
WG_HTTP=$((BRIDGE_PORT + 3))
AGENT_PORT='' LK_TCP='' LK_UDP=''
if [ "$VOICE_ENABLED" = 1 ]; then
  for _pn in VOICE_PORT LK_PORT; do
    _pv=${!_pn}; [ -n "$_pv" ] || continue
    case $_pv in *[!0-9]*) die "$_pn must be a number (got '$_pv')" 64 ;; esac
    span_planned "$_pv" 1 && die "the ports given overlap: $_pn=$_pv" 64
    plan_add "$_pv" 1
  done
  for _pn in VOICE_PORT AGENT_PORT LK_PORT LK_TCP LK_UDP; do
    [ -z "${!_pn}" ] || continue
    _pv=$(confget "$_pn"); [ -n "$_pv" ] || continue
    case $_pv in *[!0-9]*) warn "root.conf: $_pn=$_pv is not a port — picking another"; continue ;; esac
    if span_planned "$_pv" 1; then continue; fi
    printf -v "$_pn" '%s' "$_pv"; plan_add "$_pv" 1
  done
  if [ -z "$VOICE_PORT" ]; then pick_port 4186 1; VOICE_PORT=$PICKED; fi
  if [ -z "$AGENT_PORT" ]; then pick_port 4188 1; AGENT_PORT=$PICKED; fi
  if [ -z "$LK_PORT" ]; then pick_port 7880 1; LK_PORT=$PICKED; fi
  if [ -z "$LK_TCP" ]; then pick_port $((LK_PORT + 1)) 1; LK_TCP=$PICKED; fi
  if [ -z "$LK_UDP" ]; then pick_port $((LK_PORT + 2)) 1; LK_UDP=$PICKED; fi
fi

# --------------------------------------------------------------------------- the binaries
REL_BIN=/nonexistent; [ -f "$REPO/RELEASE" ] && [ -d "$REPO/bin" ] && REL_BIN=$REPO/bin   # an unpacked release
need_brain=1; have brain || need_brain=0
if [ $IN_CHECKOUT = 1 ] && [ ! -x "$REL_BIN/yggdrasil" ]; then
  # a checkout with no release: use its build if there is one, else say what to do
  if [ -x "$REPO/root/target/release/yggdrasil" ]; then REL_BIN=$REPO/root/target/release; fi
fi
[ -x "$REL_BIN/yggdrasil" ] || [ $need_brain = 0 ] || bootstrap "no prebuilt yggdrasil here"
[ -x "$REL_BIN/bifrost-net" ] || bootstrap "no prebuilt bifrost-net here"
[ -x "$REL_BIN/node" ] || bootstrap "no prebuilt node here"
for b in yggdrasil bifrost-net; do copy "$REL_BIN/$b" "$BIN/$b" 755; done
have brain && copy "$REL_BIN/yggdrasil" "$BIN/yggdrasil" 755
MISSING=$(ldd "$BIN/bifrost-net" 2>/dev/null | sed -n 's/^[[:space:]]*\([^ ]*\) => not found.*/\1/p' | tr '\n' ' ' || true)
if [ -n "$MISSING" ] && [ $OS != macos ]; then
  case $MISSING in *libopus*) die "bifrost-net needs libopus — $(pkg_hint libopus0)" ;; esac
  die "bifrost-net needs libraries this machine lacks: $MISSING"
fi
NET_OUT=$("$BIN/bifrost-net" 2>&1 || true)
case $NET_OUT in
  *'error while loading shared libraries'*) die "bifrost-net cannot start: ${NET_OUT%%$'\n'*} — $(pkg_hint libopus0)" ;;
esac
copy "$REPO/root/install/model-step.sh" "$BIN/model-step.sh" 644

# --------------------------------------------------------------------------- 1. the keys
# The root key (Ed25519, 0600): this root's identity, enrolled once, pinned at the trunk. The
# WireGuard key: root-to-root tunnels. The DTLS identity: made by the bridge on first start (its
# fingerprint is what your phone pins). Only public halves ever leave this machine.
ROOT_KEY=$DIR/root.key
ROOT_PUB=$("$BIN/bifrost-net" root-key "$ROOT_KEY" | sed -n 's/^public_key = "\(.*\)"$/\1/p')
[ -n "$ROOT_PUB" ] || die "bifrost-net root-key made no key ($ROOT_KEY)"
WG_KEY=$DIR/wg.key
WG_PUB=$("$BIN/bifrost-net" wg-key "$WG_KEY" | sed -n 's/^public_key = "\(.*\)"$/\1/p')
[ -n "$WG_PUB" ] || die "bifrost-net wg-key made no key ($WG_KEY)"
# The DTLS identity: the very file bridge.toml names as dtls_cert_file. Made here only if missing
# (never regenerated: a changed pin raises the D3 alarm on every phone); its fingerprint is what
# the trunk's directory pins, so the app can open the pinned channel to this root.
DTLS_FILE=$DIR/bridge-dtls.json
DTLS_FP=$("$BIN/bifrost-net" dtls-id "$DTLS_FILE" | sed -n 's/^fingerprint = "\(.*\)"$/\1/p')
[ -n "$DTLS_FP" ] || die "bifrost-net dtls-id made no identity ($DTLS_FILE)"

# ------------------------------------------------- 1b. voice stack (optional: LiveKit, speech server, agent)
# Before the enrollment: the question was asked with the model's, the long download happens while no approval
# code is waiting, and the trunk is told the truth about voice (--has-voice) when the computer asks to join.
LAN=${BIFROST_LAN_IP:-}
if [ -z "$LAN" ]; then
  if command -v ip >/dev/null 2>&1; then
    LAN=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.*src \([0-9.]*\).*/\1/p' | head -1 || true)
  fi
  [ -n "$LAN" ] || LAN=127.0.0.1
fi
TRUNK_HOSTPORT=${TRUNK#http://}
TRUNK_HOSTPORT=${TRUNK_HOSTPORT#https://}
TRUNK_HOSTPORT=${TRUNK_HOSTPORT%%/*}
rand_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
# mkvenv DIR — a python venv with pip in DIR, or fail. Debian/Ubuntu ship python3 without ensurepip (the
# python3-venv package): then a venv without pip, and pip from the PyPI's own get-pip.py — no sudo, no apt.
mkvenv() {
  [ -x "$1/bin/pip" ] && return 0
  rm -rf "$1"
  "$PY" -m venv "$1" >/dev/null 2>&1 && [ -x "$1/bin/pip" ] && return 0
  rm -rf "$1"
  "$PY" -m venv --without-pip "$1" >/dev/null 2>&1 || { rm -rf "$1"; return 1; }
  if curl -fsSL "${YGG_GET_PIP_URL:-https://bootstrap.pypa.io/get-pip.py}" -o "$1/get-pip.py" 2>"$1/get-pip.err" \
     && "$1/bin/python" "$1/get-pip.py" -q --disable-pip-version-check >>"$1/get-pip.err" 2>&1; then rm -f "$1/get-pip.py" "$1/get-pip.err"; return 0; fi
  warn "voice: fetching pip failed — $(tail -n 2 "$1/get-pip.err" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
  rm -rf "$1"; return 1
}
LIVEKIT_CONFIGURED=0 LIVEKIT_SVC_ON=0 VOICE_SVC_ON=0 AGENT_SVC_ON=0
LK_KEY='' LK_SECRET='' SPEACHES_URL=''
if [ "$VOICE_ENABLED" = 1 ]; then
  # LiveKit (transport for mic/STT + voice room)
  if have livekit; then
    if [ -f "$DIR/livekit.env" ]; then
      LK_KEY=$(brain_env_val LIVEKIT_API_KEY "$DIR/livekit.env")
      LK_SECRET=$(brain_env_val LIVEKIT_API_SECRET "$DIR/livekit.env")
    fi
    [ -n "$LK_KEY" ] || LK_KEY="API$(rand_hex 8)"
    [ -n "$LK_SECRET" ] || LK_SECRET="$(rand_hex 24)"
    put "$DIR/livekit.env" 600 <<EOF
# GENERATED by root.sh — LiveKit API credentials. Mode 600.
LIVEKIT_API_KEY=$LK_KEY
LIVEKIT_API_SECRET=$LK_SECRET
EOF
    put "$DIR/livekit.yaml" 600 <<YAML
# GENERATED by root.sh — LiveKit server config. Mode 600: holds the API secret.
port: $LK_PORT
bind_addresses:
  - 0.0.0.0
rtc:
  tcp_port: $LK_TCP
  udp_port: $LK_UDP
  use_external_ip: false
keys:
  $LK_KEY: $LK_SECRET
logging:
  level: info
YAML
    LIVEKIT_CONFIGURED=1
    LK_SRC=''
    for _cand in "$REL_BIN/livekit-server" "$REPO/bin/livekit-server" "$BIN/livekit-server"; do
      if [ -x "$_cand" ]; then LK_SRC=$_cand; break; fi
    done
    if [ -n "$LK_SRC" ]; then
      [ "$LK_SRC" = "$BIN/livekit-server" ] || copy "$LK_SRC" "$BIN/livekit-server" 755
      LIVEKIT_SVC_ON=1
    else
      warn "voice: livekit-server binary not found in $REL_BIN — LiveKit service will not start (use a release tarball for local LiveKit)"
    fi
  fi

  # Speech server (STT + TTS): remote --voice-url or local sherpa-onnx + Piper
  if [ -n "$VOICE_URL" ]; then
    SPEACHES_URL=$VOICE_URL
    say "voice   using external speech server: $SPEACHES_URL (skipping local voice server)"
  elif have voice; then
    if [ -f "$REPO/edge/voice_server.py" ] && [ -f "$REPO/edge/get_models.sh" ] && [ -f "$REPO/edge/requirements.txt" ]; then
      VDIR=$DIR/voice
      mkdir -p "$VDIR"
      copy "$REPO/edge/voice_server.py" "$VDIR/voice_server.py" 644
      copy "$REPO/edge/requirements.txt" "$VDIR/requirements.txt" 644
      copy "$REPO/edge/get_models.sh" "$VDIR/get_models.sh" 755
      VOICE_OK=1
      if [ ! -x "$VDIR/venv/bin/python" ]; then
        if ! mkvenv "$VDIR/venv"; then
          VOICE_OK=0
          warn "voice: could not make a python environment (python3 -m venv failed, and so did fetching pip)"
        fi
      fi
      if [ $VOICE_OK = 1 ]; then
        if [ ! -f "$VDIR/venv/.installed-requirements" ] || ! cmp -s "$VDIR/requirements.txt" "$VDIR/venv/.installed-requirements"; then
          say "voice   installing sherpa-onnx + speech server deps into $VDIR/venv"
          if "$VDIR/venv/bin/pip" install --disable-pip-version-check -q -r "$VDIR/requirements.txt"; then
            cp "$VDIR/requirements.txt" "$VDIR/venv/.installed-requirements"
            CHANGED=1
          else
            VOICE_OK=0
            warn "voice: pip could not install voice server deps — brain and app will still run (fix and re-run with --voice)"
          fi
        fi
      fi
      if [ $VOICE_OK = 1 ]; then
        say "voice   checking default local voice models (~200 MB: Whisper tiny + Piper EN/FR)"
        if "$VDIR/get_models.sh"; then
          put "$DIR/voice.env" 600 <<EOF
# GENERATED by root.sh — local voice server (sherpa-onnx STT + Piper TTS).
EDGE_PORT=$VOICE_PORT
EDGE_MODELS=$VDIR/models
EOF
          VOICE_SVC_ON=1
          SPEACHES_URL="http://127.0.0.1:$VOICE_PORT/v1"
        else
          VOICE_OK=0
          warn "voice: model download or unpack failed — brain and app will still run (fix and re-run with --voice)"
        fi
      fi
    else
      warn "voice: edge voice server files not found in $REPO/edge — skipping local voice server"
    fi
  fi

  # Voice agent (LiveKit worker: speech in -> brain -> speech out)
  if have agent && [ "$LIVEKIT_CONFIGURED" = 1 ]; then
    if [ -f "$REPO/branch/voice/pyproject.toml" ] && [ -f "$REPO/branch/voice/agent.py" ]; then
      ADIR=$DIR/agent
      mkdir -p "$ADIR/src"
      (cd "$REPO/branch/voice" && find . -path ./.venv -prune -o -name __pycache__ -prune -o -path ./tests -prune -o -type f -print0 |
        tar --null -cf - -T -) | tar -xf - -C "$ADIR/src"
      AGENT_OK=1
      if [ ! -x "$ADIR/venv/bin/python" ]; then
        if ! mkvenv "$ADIR/venv"; then
          AGENT_OK=0
          warn "voice agent: could not make a python environment (python3 -m venv failed, and so did fetching pip)"
        fi
      fi
      if [ $AGENT_OK = 1 ]; then
        if [ ! -f "$ADIR/venv/.installed-pyproject" ] || ! cmp -s "$ADIR/src/pyproject.toml" "$ADIR/venv/.installed-pyproject"; then
          say "voice   installing livekit-agents into $ADIR/venv"
          AGENT_DEPS=0
          # the agent's dependencies as pyproject.toml lists them, minus the turn-detector plugin (agent.py never loads it,
          # and it pulls a transformer): ~83 packages, 580 MB. uv when there is one, else the venv's own pip.
          mapfile -t _adeps < <(sed -n '/^dependencies = \[/,/^\]/p' "$ADIR/src/pyproject.toml" | sed -n 's/^ *"\(.*\)",\{0,1\}$/\1/p' | sed 's/,turn-detector//; s/\[turn-detector,/[/')
          if [ ${#_adeps[@]} -gt 0 ]; then
            if command -v uv >/dev/null 2>&1; then
              if uv pip install -q --python "$ADIR/venv/bin/python" "${_adeps[@]}"; then AGENT_DEPS=1; fi
            else
              if "$ADIR/venv/bin/pip" install --disable-pip-version-check -q "${_adeps[@]}"; then AGENT_DEPS=1; fi
            fi
          fi
          if [ $AGENT_DEPS = 1 ]; then
            (cd "$ADIR/src" && "$ADIR/venv/bin/python" agent.py download-files) || warn "voice agent: model pre-download failed — it retries on start"
            cp "$ADIR/src/pyproject.toml" "$ADIR/venv/.installed-pyproject"
            CHANGED=1
          else
            AGENT_OK=0
            warn "voice agent: could not install livekit-agents — brain and app will still run (fix and re-run with --voice)"
          fi
        fi
      fi
      if [ $AGENT_OK = 1 ]; then
        put "$DIR/agent.env" 600 <<EOF
# GENERATED by root.sh — LiveKit voice agent. Mode 600.
LIVEKIT_URL=ws://127.0.0.1:$LK_PORT
LIVEKIT_API_KEY=$LK_KEY
LIVEKIT_API_SECRET=$LK_SECRET
OPENCODE_URL=http://127.0.0.1:$BRAIN_PORT
SPEACHES_URL=${SPEACHES_URL:-http://127.0.0.1:$VOICE_PORT/v1}
APP_URL=http://127.0.0.1:$APP_PORT
AGENT_HTTP_PORT=$AGENT_PORT
AGENT_TTS=off
EOF
        AGENT_SVC_ON=1
      fi
    fi
  fi
fi

# Ready = all three parts stand: the transport (LiveKit), the speech server (or a --voice-url), the agent.
# A half-installed stack is switched off whole: a mic that connects to nothing is the dead button we remove.
VOICE_READY=0 VOICE_WHY=''
if [ "$VOICE_ENABLED" = 1 ]; then
  if [ "$LIVEKIT_SVC_ON" = 1 ] && [ "$AGENT_SVC_ON" = 1 ] && { [ "$VOICE_SVC_ON" = 1 ] || [ -n "$VOICE_URL" ]; }; then
    VOICE_READY=1
  else
    VOICE_WHY="LiveKit $([ "$LIVEKIT_SVC_ON" = 1 ] && echo ok || echo missing), speech server $({ [ "$VOICE_SVC_ON" = 1 ] || [ -n "$VOICE_URL" ]; } && echo ok || echo missing), agent $([ "$AGENT_SVC_ON" = 1 ] && echo ok || echo missing)"
    warn "voice is not complete ($VOICE_WHY) — left off, so no mic button points at nothing"
    LIVEKIT_CONFIGURED=0 LIVEKIT_SVC_ON=0 VOICE_SVC_ON=0 AGENT_SVC_ON=0 SPEACHES_URL=''
  fi
fi

# --------------------------------------------------------- 2. enroll: POST /t/roots/enroll
# The enrollment helper (python, no deps): makes the DTLS identity, calls the trunk, shows the code
# and the QR, polls every 2 s, writes root.json + bridge.toml + brain.env when approved.
HELPER=$BIN/rootjoin-v1.py
copy "$HERE/rootjoin-v1.py" "$HELPER" 755

if [ $JOINED = 1 ]; then
  # (a removed computer stopped above, before anything was written)
  say "already joined: root $(confget ROOT_ID) of $TRUNK (no new enrollment; --uninstall to leave; if the trunk removed this computer: $(again --rejoin -y))"
elif [ $V0JOIN = 1 ]; then
  # the old secret proves this root; the new root key signs it (bifrost-net root-rebind-sig). Nothing of the
  # v0.9 join is touched unless the trunk says yes.
  "$PY" "$HELPER" rebind --state "$DIR" --trunk "$TRUNK" --root-pub="$ROOT_PUB" --root-key "$ROOT_KEY" \
    --net-bin "$BIN/bifrost-net" || exit $?
  retire_v0
else
  say "asking $TRUNK to let this computer join as \"$NAME\" ($OS, host $HOSTN)"
  "$PY" "$HELPER" enroll --state "$DIR" --trunk "$TRUNK" --name="$NAME" --os "$OS" --host "$HOSTN" \
    --arch "$ARCH" --root-pub="$ROOT_PUB" --wg-pub="$WG_PUB" --dtls-fp="$DTLS_FP" --brain-port "$BRAIN_PORT" \
    --app-port "$APP_PORT" --bridge-port "$BRIDGE_PORT" --has-voice "$VOICE_READY" ${QR_PNG:+--qr-png "$QR_PNG"} \
    || exit $?
fi
[ -f "$DIR/root.json" ] || die "no root.json — the enrollment did not complete"

# root.json (written by the helper on approval): root_id, peer_token, trunk url + key, wg addr…
ROOT_ID=$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]))["root_id"])' "$DIR/root.json")
PEER_TOKEN=$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1])).get("peer_token",""))' "$DIR/root.json")
TRUNK_KEY=$("$PY" -c 'import json,sys; d=json.load(open(sys.argv[1])); t=d.get("trunk"); print(d.get("trunk_key") or (t.get("trunk_key","") if isinstance(t,dict) else ""))' "$DIR/root.json")
[ "$TRUNK_KEY_BAKED" = '@TRUNK_KEY@' ] && TRUNK_KEY_BAKED=${YGG_TRUNK_KEY_BAKED:-}
[ -n "$TRUNK_KEY_BAKED" ] && [ -z "$TRUNK_KEY" ] && TRUNK_KEY=$TRUNK_KEY_BAKED
[ -n "$TRUNK_KEY" ] || die "root.json has no trunk key — run root.sh again (the enrollment will resume)"

# ------------------------------------------------- 3. the config: bridge.toml, brain.env, app.env
PIN=${PIN:-$(confget PIN)}
PIN=${PIN:-${YGG_TRUNK_PIN:-}}
PIN_TOML=''
[ -n "$PIN" ] && PIN_TOML="pin = \"$PIN\""
cat >"$DIR/bridge.toml.new" <<TOML
# GENERATED by root.sh — the bridge: dials the trunk as root $ROOT_ID. Mode 600 (the node key).
[node]
name = "$HOSTN"
private_key = "$(sed -n '1p' "$WG_KEY")"

[bridge]
http = "127.0.0.1:$BRIDGE_PORT"
media = "127.0.0.1:$((BRIDGE_PORT + 4))"
tokens_file = "$DIR/devices.json"
opencode_url = "http://127.0.0.1:$BRAIN_PORT"
dtls_cert_file = "$DTLS_FILE"
public_url = "http://127.0.0.1:$BRIDGE_PORT"

[trunk]
url = "$TRUNK"
trunk_key = "$TRUNK_KEY"
root_key_file = "$ROOT_KEY"
root_id = "$ROOT_ID"
state_file = "$STATEF"
$PIN_TOML
upstream = "127.0.0.1:$APP_PORT"
wg_relay = "127.0.0.1:$WG_RELAY"
wg_local = "127.0.0.1:$WG_UDP"
TOML
if [ "$LIVEKIT_CONFIGURED" = 1 ]; then
  printf 'livekit = "127.0.0.1:%s"\ntcp = { livekit-ice = "%s:%s" }\n' "$LK_PORT" "$LAN" "$LK_TCP" >>"$DIR/bridge.toml.new"
fi
chmod 600 "$DIR/bridge.toml.new"
if [ -f "$DIR/bridge.toml" ] && cmp -s "$DIR/bridge.toml.new" "$DIR/bridge.toml"; then rm -f "$DIR/bridge.toml.new"
else mv -f "$DIR/bridge.toml.new" "$DIR/bridge.toml"; CHANGED=1; fi

cat >"$DIR/wg.toml.new" <<TOML
# GENERATED by root.sh — this root's WireGuard node (peers: the trunk's signed directory).
[wg]
key_file = "$WG_KEY"
udp = "127.0.0.1:$WG_UDP"
relay = "127.0.0.1:$WG_RELAY"
http = "127.0.0.1:$WG_HTTP"
brain = "http://127.0.0.1:$BRAIN_PORT"
trunk_state = "$STATEF"
TOML
chmod 600 "$DIR/wg.toml.new"
if [ -f "$DIR/wg.toml" ] && cmp -s "$DIR/wg.toml.new" "$DIR/wg.toml"; then rm -f "$DIR/wg.toml.new"
else mv -f "$DIR/wg.toml.new" "$DIR/wg.toml"; CHANGED=1; fi

# brain.env (600): the model + the tree's lines (A5: YGG_ROOT_NAME is the root id, YGG_PEER_TOKEN its own)
{
  echo "# yggdrasil-root brain — written by root.sh. The lines above the blank line are kept (add yours there); the rest is regenerated."
  [ -n "${YGG_UPSTREAM_BASE_URL:-}" ] && printf 'YGG_UPSTREAM_BASE_URL=%s\n' "$YGG_UPSTREAM_BASE_URL"
  [ -n "${YGG_UPSTREAM_STYLE:-}" ] && printf 'YGG_UPSTREAM_STYLE=%s\n' "$YGG_UPSTREAM_STYLE"
  [ -n "${YGG_UPSTREAM_MODEL:-}" ] && printf 'YGG_UPSTREAM_MODEL=%s\n' "$YGG_UPSTREAM_MODEL"
  [ -n "$MODEL_KEY" ] && printf 'YGG_UPSTREAM_API_KEY=%s\n' "$MODEL_KEY"
  [ -n "${YGG_MAX_TOKENS:-}" ] && printf 'YGG_MAX_TOKENS=%s\n' "$YGG_MAX_TOKENS"
  echo ""
  echo "YGG_LISTEN=127.0.0.1:$BRAIN_PORT"
  echo "YGG_DATA_DIR=$DIR/data"
  echo "YGG_PROJECT_DIR=$PROJECT_DIR"
  echo "YGG_ROOT_NAME=$ROOT_ID"
  echo "YGG_ROOT_MAIN=1"
  echo "YGG_PEER_TOKEN=$PEER_TOKEN"
  echo "YGG_PEERS_FROM=http://127.0.0.1:$WG_HTTP/_wg/_roots"
  echo "YGG_PEERS_VIA=http://127.0.0.1:$WG_HTTP/_wg/{id}"
  echo "YGG_EXTENSIONS=librarian=http://127.0.0.1:$LIB_PORT"
  echo "YGG_ARTIFACTS_DIR=$HOME/artifacts"
  echo "YGG_HARNESS_LIVE=$RUN/harness-live.json"
  echo "YGG_HARNESS_HELPER=http://127.0.0.1:$CCLIVE_PORT"
  echo "YGG_HARNESS_HELPER_TOKEN_FILE=$RUN/cclive.token"
} >"$DIR/brain.env.new"
chmod 600 "$DIR/brain.env.new"
if [ -f "$DIR/brain.env" ]; then
  # keep the model lines the owner set, replace the managed ones (a changed line restarts the brain)
  BRAIN_ENV_BEFORE=$(sha256 <"$DIR/brain.env")
  "$PY" - "$DIR/brain.env" "$DIR/brain.env.new" <<'PYEOF'
import sys, re
# the WHOLE old file: a v0.9 join (join.sh) keeps its model lines in paragraph 2, under a comment block
old, new = open(sys.argv[1]).read(), open(sys.argv[2]).read()
head, tail = new.split("\n\n", 1)
have = {l.split("=", 1)[0] for l in new.splitlines() if "=" in l and not l.startswith("#")}
# the old file's LAST paragraph is the generated one (root.sh's tail, or join.sh's join lines — its stale
# YGG_PEERS/YGG_HOME_ROOT go); every line above it is the owner's and is kept: the model lines, and whatever
# else they added there (12-15 lab: YGG_PROFILES was dropped, so the brain read a freshly seeded
# data/agents.json instead of the owner's roles; YGG_ROOT_NOTE, YGG_DEFAULT_VARIANT … with it)
paras = [p for p in re.split(r"\n[ \t\r]*\n", old.replace("\r", "")) if p.strip()]
owner = set()
for p in paras[:-1]:
    owner.update(l for l in p.splitlines() if "=" in l and not l.startswith("#"))
kept = {}
for l in old.splitlines():   # one line per key, the last one wins (a re-run never doubles them)
    l = l.rstrip("\r")
    if "=" not in l or l.startswith("#"):
        continue
    k = l.split("=", 1)[0]
    # (YGG_MODELS / YGG_VISION_MODELS: a v0.9-joined root's model list from its hub — kept across the rebind)
    model = (l.startswith("YGG_UPSTREAM") or l.startswith("YGG_MAX_TOKENS") or l.startswith("YGG_MODELS=")
             or l.startswith("YGG_VISION_MODELS="))
    if (model or l in owner) and k not in have:
        kept[k] = l
# a model typed at this run from ANOTHER server: the old model lists name the old server's models
def url(lines):
    got = [l.split("=", 1)[1].strip().strip("\"'").rstrip("/") for l in lines if l.startswith("YGG_UPSTREAM_BASE_URL=")]
    return got[-1] if got else ""
typed, before = url(new.splitlines()), url(old.replace("\r", "").splitlines())
if typed and before and typed != before:
    kept.pop("YGG_MODELS", None)
    kept.pop("YGG_VISION_MODELS", None)
kept = list(kept.values())
merged = head + ("\n" + "\n".join(kept) if kept else "") + "\n\n" + tail
open(sys.argv[1], "w").write(merged + "\n" if not merged.endswith("\n") else merged)
PYEOF
  rm -f "$DIR/brain.env.new"
  [ "$(sha256 <"$DIR/brain.env")" = "$BRAIN_ENV_BEFORE" ] || CHANGED=1
else
  mv -f "$DIR/brain.env.new" "$DIR/brain.env"; CHANGED=1
fi
# (no new key: the merge above kept the one already in brain.env — a re-run never drops it)
chmod 600 "$DIR/brain.env"
unset MODEL_KEY
# cc-live's token (fresh each install; the brain and the app read the file)
if [ ! -s "$RUN/cclive.token" ]; then
  (umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$RUN/cclive.token")
fi

# ------------------------------------------------------------------- 4. the app (optional)
APP_DIR=$DIR/app
if have app; then
  rm -rf "$APP_DIR.new"; mkdir -p "$APP_DIR.new"
  cp -a "$REPO/branch/." "$APP_DIR.new/" 2>/dev/null || die "no built app in the release ($REPO/branch)"
  [ -d "$APP_DIR.new/.next" ] || die "the release's app is not built"
  if [ -d "$APP_DIR" ] && [ -f "$APP_DIR/.next/BUILD_ID" ] && [ "$(cat "$APP_DIR/.next/BUILD_ID" 2>/dev/null)" = "$(cat "$APP_DIR.new/.next/BUILD_ID" 2>/dev/null)" ]; then
    rm -rf "$APP_DIR.new"
  else
    rm -rf "$APP_DIR"; mv "$APP_DIR.new" "$APP_DIR"; CHANGED=1
  fi
  NODE=$DIR/bin/node; copy "$REL_BIN/node" "$NODE" 755
  copy "$REPO/branch/server.mjs" "$APP_DIR/server.mjs" 644 2>/dev/null || true
  {
    echo "PORT=$APP_PORT"
    echo "HOST=127.0.0.1"
    echo "NODE_ENV=production"
    echo "OPENCODE_URL=http://127.0.0.1:$BRAIN_PORT"
    echo "BIFROST_AUTH=trunk"
    echo "BIFROST_TRUNK_STATE=$STATEF"
    echo "BIFROST_TRUNK_URL=$TRUNK"
    echo "BIFROST_PUBLIC_URL=$TRUNK"
    echo "BIFROST_TRUST_PROXY=1"
    echo "BIFROST_BRIDGE_URL=http://127.0.0.1:$BRIDGE_PORT"
    echo "CC_LIVE_URL=http://127.0.0.1:$CCLIVE_PORT"
    echo "CC_LIVE_TOKEN_FILE=$RUN/cclive.token"
    echo "ARTIFACTS_DIR=$HOME/artifacts"
    [ -n "$SPEACHES_URL" ] && echo "SPEACHES_URL=$SPEACHES_URL"
    if [ "$LIVEKIT_CONFIGURED" = 1 ]; then
      echo "BIFROST_TRUNK_ICE=auto"
      echo "LIVEKIT_URL=wss://$TRUNK_HOSTPORT"
      echo "LIVEKIT_API_URL=http://127.0.0.1:$LK_PORT"
      echo "LIVEKIT_API_KEY=$LK_KEY"
      echo "LIVEKIT_API_SECRET=$LK_SECRET"
    fi
  } >"$DIR/app.env.new"
  chmod 600 "$DIR/app.env.new"
  if [ -f "$DIR/app.env" ] && cmp -s "$DIR/app.env.new" "$DIR/app.env"; then rm -f "$DIR/app.env.new"
  else mv -f "$DIR/app.env.new" "$DIR/app.env"; CHANGED=1; fi
else
  rm -rf "$APP_DIR"
fi

# ------------------------------------------------------------ 5. the run scripts (supervisor-agnostic)
put "$BIN/run-brain" 755 <<EOF
#!/bin/sh
# yggdrasil-root: the brain, with $DIR/brain.env (generated by root.sh)
# a model set from home is saved to the file the brain starts from (without this the brain writes
# ~/.config/yggdrasil/yggdrasil.env, which nothing here reads); a line of brain.env's own still wins
export YGG_ENV_FILE='$DIR/brain.env'
while IFS= read -r l || [ -n "\$l" ]; do
  # shellcheck disable=SC2163
  case \$l in ''|'#'*) ;; *=*) export "\$l" ;; esac
done < '$DIR/brain.env'
cd "\$YGG_PROJECT_DIR" 2>/dev/null || cd || exit 1
exec '$BIN/yggdrasil'
EOF
put "$BIN/run-bridge" 755 <<EOF
#!/bin/sh
# yggdrasil-root: the bridge — dials the trunk as root $ROOT_ID (proto 2) (generated by root.sh)
exec '$BIN/bifrost-net' bridge -c '$DIR/bridge.toml'
EOF
put "$BIN/run-wg" 755 <<EOF
#!/bin/sh
# yggdrasil-root: this root's WireGuard node — its key never leaves $DIR/wg.key (generated by root.sh)
exec '$BIN/bifrost-net' wg -c '$DIR/wg.toml'
EOF
put "$BIN/run-app" 755 <<EOF
#!/bin/sh
# yggdrasil-root: the app (this root as a door) (generated by root.sh)
while IFS= read -r l || [ -n "\$l" ]; do
  # shellcheck disable=SC2163
  case \$l in ''|'#'*) ;; *=*) export "\$l" ;; esac
done < '$DIR/app.env'
cd '$APP_DIR' || exit 1
exec '$BIN/node' '$APP_DIR/server.mjs'
EOF
put "$BIN/run-librarian" 755 <<EOF
#!/bin/sh
# yggdrasil-root: the librarian (memory: index, recent, facts) (generated by root.sh)
exec '$PY' '$DIR/librarian/librarian.py' --root http://127.0.0.1:$BRAIN_PORT --port $LIB_PORT --db '$DIR/librarian.db' --artifacts '$HOME/artifacts'
EOF
put "$BIN/run-cclive" 755 <<EOF
#!/bin/sh
# yggdrasil-root: cc-live (the owner's terminal sessions, live on the phone) (generated by root.sh)
exec '$PY' '$DIR/cclive/cc_live.py' --port $CCLIVE_PORT --token-file '$RUN/cclive.token' --live-file '$RUN/harness-live.json' --claude claude
EOF
if [ "$LIVEKIT_SVC_ON" = 1 ]; then
  put "$BIN/run-livekit" 755 <<EOF
#!/bin/sh
# yggdrasil-root: LiveKit server (voice transport) (generated by root.sh)
exec '$BIN/livekit-server' --config '$DIR/livekit.yaml' --node-ip '$LAN'
EOF
fi
if [ "$VOICE_SVC_ON" = 1 ]; then
  put "$BIN/run-voice" 755 <<EOF
#!/bin/sh
# yggdrasil-root: local voice server (sherpa-onnx STT + Piper TTS) (generated by root.sh)
while IFS= read -r l || [ -n "\$l" ]; do
  # shellcheck disable=SC2163
  case \$l in ''|'#'*) ;; *=*) export "\$l" ;; esac
done < '$DIR/voice.env'
'$DIR/voice/get_models.sh' || true
cd '$DIR/voice' || exit 1
exec '$DIR/voice/venv/bin/python' -m uvicorn voice_server:app --host 127.0.0.1 --port "\$EDGE_PORT"
EOF
fi
if [ "$AGENT_SVC_ON" = 1 ]; then
  put "$BIN/run-agent" 755 <<EOF
#!/bin/sh
# yggdrasil-root: LiveKit voice agent (speech in -> brain -> speech out) (generated by root.sh)
while IFS= read -r l || [ -n "\$l" ]; do
  # shellcheck disable=SC2163
  case \$l in ''|'#'*) ;; *=*) export "\$l" ;; esac
done < '$DIR/agent.env'
cd '$DIR/agent/src' || exit 1
exec '$DIR/agent/venv/bin/python' agent.py start
EOF
fi
# cc-live + librarian: from the release (E7 fix: they are part of every root install now)
if have librarian && [ -f "$REPO/root/extensions/librarian/librarian.py" ]; then
  mkdir -p "$DIR/librarian"
  copy "$REPO/root/extensions/librarian/librarian.py" "$DIR/librarian/librarian.py" 755
fi
if have cclive && [ -f "$REPO/root/cc-live/cc_live.py" ]; then
  mkdir -p "$DIR/cclive"
  copy "$REPO/root/cc-live/cc_live.py" "$DIR/cclive/cc_live.py" 755
  for f in harness_agy.py harness_opencode.py transcript.py vt.py; do
    [ -f "$REPO/root/cc-live/$f" ] && copy "$REPO/root/cc-live/$f" "$DIR/cclive/$f" 644
  done
fi

# active services for this install
ACTIVE_SERVICES=(brain bridge wg)
have app && ACTIVE_SERVICES+=(app)
have librarian && ACTIVE_SERVICES+=(librarian)
have cclive && ACTIVE_SERVICES+=(cclive)
[ "$LIVEKIT_SVC_ON" = 1 ] && ACTIVE_SERVICES+=(livekit)
[ "$VOICE_SVC_ON" = 1 ] && ACTIVE_SERVICES+=(voice)
[ "$AGENT_SVC_ON" = 1 ] && ACTIVE_SERVICES+=(agent)
ACTIVE_UNITS=()
for _s in "${ACTIVE_SERVICES[@]}"; do ACTIVE_UNITS+=("yggdrasil-root-$_s.service"); done

# the nohup supervisor (no systemd / launchd): restarts each piece 5 s after it exits
put "$BIN/sup-pids" 755 <<EOF
#!/bin/sh
# yggdrasil-root: every live supervisor pid of this root — found by /proc scan, never by the pidfile
# alone: a dying generation races the pidfile away (its trap rm -f's the pid the fresh one just wrote),
# and a missing file made --update start a second supervisor while the old brain kept the port (h3k).
# Leaders only (the loop subshells share the cmdline), zombies never.
BIN='$BIN'; RUN='$RUN'
if [ ! -d /proc/self ]; then
  ps -axo pid=,ppid=,stat=,command= 2>/dev/null | awk -v b="\$BIN" '
    { cmd = \$0; sub(/^ *[0-9]+ +[0-9]+ +[^ ]+ /, "", cmd); pid[\$1] = \$2; st[\$1] = \$3; hit[\$1] = index(cmd, b "/supervise") > 0 }
    END { for (p in hit) if (hit[p] && st[p] !~ /^Z/ && !hit[pid[p]]) print p }'
fi
for d in /proc/[0-9]*; do
  p=\${d#/proc/}
  [ -r "\$d/cmdline" ] || continue
  grep -aq "\$BIN/supervise" "\$d/cmdline" 2>/dev/null || continue
  kill -0 "\$p" 2>/dev/null || continue
  grep -q '^State:[[:space:]]*Z' "\$d/status" 2>/dev/null && continue
  pp=\$(awk '/^PPid:/{print \$2}' "\$d/status" 2>/dev/null)
  [ -n "\$pp" ] && grep -aq "\$BIN/supervise" "/proc/\$pp/cmdline" 2>/dev/null && continue
  printf '%s\n' "\$p"
done
p=\$(cat "\$RUN/supervise.pid" 2>/dev/null)
if [ -n "\$p" ] && kill -0 "\$p" 2>/dev/null && ! grep -q '^State:[[:space:]]*Z' "/proc/\$p/status" 2>/dev/null &&
   tr '\0' ' ' <"/proc/\$p/cmdline" 2>/dev/null | grep -q "\$BIN/supervise"; then printf '%s\n' "\$p"; fi
EOF
put "$BIN/sup-start" 755 <<EOF
#!/bin/sh
# yggdrasil-root: start the nohup supervisor unless a live one is already running (found by
# \$BIN/sup-pids — the pidfile is only a hint) and make sure the pidfile names it.
running=''
for p in \$(sh '$BIN/sup-pids' | sort -u); do running=1; break; done
if [ -z "\$running" ]; then
  nohup \$(command -v setsid 2>/dev/null || echo '') '$BIN/supervise' >/dev/null 2>&1 </dev/null &
fi
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s '$RUN/supervise.pid' ] && break; sleep 0.2; done
if [ ! -s '$RUN/supervise.pid' ]; then
  p=\$(sh '$BIN/sup-pids' | head -1); [ -n "\$p" ] && echo "\$p" >'$RUN/supervise.pid'
fi
EOF
put "$BIN/supervise" 755 <<EOF
#!/bin/sh
# yggdrasil-root: keeps the root services alive (generated by root.sh)
echo \$\$ > '$RUN/supervise.pid'
pids=
loop() { # loop NAME CMD... — restart CMD 5 s after it exits
  name=\$1; shift
  ( child=
    trap '[ -n "\$child" ] && kill "\$child" 2>/dev/null; exit 0' TERM INT HUP
    while :; do
      "\$@" >>"$LOG/\$name.log" 2>&1 &
      child=\$!; wait "\$child"; rc=\$?
      echo "\$(date '+%F %T') \$name exited (\$rc), restarting in 5 s" >>"$LOG/\$name.log"
      sleep 5 & child=\$!; wait "\$child"
    done ) &
  pids="\$pids \$!"
}
loop brain '$BIN/run-brain'
loop bridge '$BIN/run-bridge'
loop wg '$BIN/run-wg'
$(have app && echo "loop app '$BIN/run-app'")
$(have librarian && echo "loop librarian '$BIN/run-librarian'")
$(have cclive && echo "loop cclive '$BIN/run-cclive'")
$([ "$LIVEKIT_SVC_ON" = 1 ] && echo "loop livekit '$BIN/run-livekit'")
$([ "$VOICE_SVC_ON" = 1 ] && echo "loop voice '$BIN/run-voice'")
$([ "$AGENT_SVC_ON" = 1 ] && echo "loop agent '$BIN/run-agent'")
trap 'kill \$pids 2>/dev/null; [ "\$(cat "$RUN/supervise.pid" 2>/dev/null)" = "\$\$" ] && rm -f "$RUN/supervise.pid"; exit 0' TERM INT HUP
wait
EOF
# bin/start and bin/stop name the supervisor's own commands. Picked here, not as a `case` inside $( ): macOS's
# /bin/bash 3.2 cannot parse a case pattern's `)` inside a command substitution, and wrote both scripts without them.
SUP_NOW=$(pick_supervisor 2>/dev/null || echo nohup)
if [ "$SUP_NOW" = systemd ]; then
  START_LINE="systemctl --user start ${ACTIVE_UNITS[*]}"
  STOP_LINE="systemctl --user stop ${ALL_UNITS[*]} >/dev/null 2>&1 || true"
elif [ "$SUP_NOW" = launchd ]; then
  # bin/stop boots the agents out (unloaded): start loads them again, then kickstarts the ones still loaded
  START_LINE="for s in ${ACTIVE_SERVICES[*]}; do launchctl print gui/\$(id -u)/$LABEL.\$s >/dev/null 2>&1 && launchctl kickstart gui/\$(id -u)/$LABEL.\$s || launchctl bootstrap gui/\$(id -u) '$AGENT_DIR/$LABEL.'\$s.plist; done"
  STOP_LINE="for s in ${ALL_SERVICES[*]}; do launchctl bootout gui/\$(id -u)/$LABEL.\$s 2>/dev/null || true; done"
else
  START_LINE="running=0; for p in \$(sh '$BIN/sup-pids' | sort -u); do running=1; break; done
    if [ \$running = 0 ]; then sh '$BIN/sup-start'; else sh '$BIN/sup-heal'; fi"
  STOP_LINE="sh '$BIN/sup-stop'"
fi
put "$BIN/start" 755 <<EOF
#!/bin/sh
# yggdrasil-root: start the services if they are not running. --hold: stay alive (WSL keepalive).
ours() { [ -n "\$1" ] && [ "\$1" != "\$\$" ] && kill -0 "\$1" 2>/dev/null || return 1
  { tr '\\0' ' ' <"/proc/\$1/cmdline" 2>/dev/null || ps -p "\$1" -o args= 2>/dev/null; } | grep -q -e "\$2" -e "\${3:-\$2}"; }
$START_LINE
[ "\${1:-}" = --hold ] || exit 0
h=\$(cat '$RUN/hold.pid' 2>/dev/null)
if ours "\$h" 'sleep infinity' 'start --hold'; then exit 0; fi
echo \$\$ > '$RUN/hold.pid'
[ "\$(uname -s)" = Linux ] && exec sleep infinity
while :; do sleep 3600; done
EOF
put "$BIN/sup-heal" 755 <<EOF
#!/bin/sh
# yggdrasil-root: the supervisor runs but the pidfile may be gone (a dying generation raced it away);
# the pidfile is only a hint — this restores it from the /proc scan. Part of the h3k fix (12-13).
for p in \$(sh '$BIN/sup-pids' | sort -u); do echo "\$p" >'$RUN/supervise.pid'; break; done
EOF
put "$BIN/sup-stop" 755 <<EOF
#!/bin/sh
# yggdrasil-root: TERM every supervisor of this root (the /proc scan finds them all) and wait —
# part of the h3k fix (12-13): only a pidfile-known sup was killed, and a lost pidfile meant the
# update started a second supervisor while the old brain kept the port.
for p in \$(sh '$BIN/sup-pids' | sort -u); do kill -TERM "\$p" 2>/dev/null || true; done
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -z "\$(sh '$BIN/sup-pids' | head -1)" ] && exit 0
  sleep 1
done
EOF
put "$BIN/stop" 755 <<EOF
#!/bin/sh
# yggdrasil-root: stop the services and the WSL keepalive hold (generated by root.sh)
ours() { [ -n "\$1" ] && [ "\$1" != "\$\$" ] && kill -0 "\$1" 2>/dev/null || return 1
  { tr '\\0' ' ' <"/proc/\$1/cmdline" 2>/dev/null || ps -p "\$1" -o args= 2>/dev/null; } | grep -q -e "\$2" -e "\${3:-\$2}"; }
$STOP_LINE
h=\$(cat '$RUN/hold.pid' 2>/dev/null); ours "\$h" 'sleep infinity' 'start --hold' && kill "\$h" 2>/dev/null; rm -f '$RUN/hold.pid'
exit 0
EOF

# ---------------------------------------------------------------- 6. supervisor units + start
SUP=$(pick_supervisor)
{
  echo "# yggdrasil-root — written by root.sh; re-runs read it (pass an option to change a value)"
  echo "TRUNK=$TRUNK"; echo "PIN=$PIN"; echo "NAME=$NAME"; echo "ROOT_ID=$ROOT_ID"; echo "BRAIN_PORT=$BRAIN_PORT"
  echo "APP_PORT=$APP_PORT"; echo "BRIDGE_PORT=$BRIDGE_PORT"; echo "LIB_PORT=$LIB_PORT"; echo "CCLIVE_PORT=$CCLIVE_PORT"
  if [ "$VOICE_ASKED" = 1 ] || [ -n "${CONF_VOICE:-}" ]; then echo "VOICE_ENABLED=$VOICE_ENABLED"; else echo "VOICE_ENABLED="; fi
  if [ "$VOICE_ENABLED" = 1 ]; then
    [ -n "$VOICE_URL" ] && echo "VOICE_URL=$VOICE_URL"
    echo "VOICE_PORT=$VOICE_PORT"; echo "AGENT_PORT=$AGENT_PORT"
    echo "LK_PORT=$LK_PORT"; echo "LK_TCP=$LK_TCP"; echo "LK_UDP=$LK_UDP"
  fi
  echo "PROJECT_DIR=$PROJECT_DIR"
  echo "SUPERVISOR=$SUP"; echo "VERSION=${YGG_RELEASE:-$(unpacked | tail -1)}"
} | put "$CONF" 600

unit() { # unit NAME SCRIPT DESC AFTER [EXTRA_SERVICE_LINE]
  put "$UNIT_DIR/yggdrasil-root-$1.service" 644 <<EOF
# yggdrasil-root: $4 (generated by root.sh)
[Unit]
Description=yggdrasil root $1 ($ROOT_ID @ $TRUNK)
$([ -n "${4:-}" ] && echo "After=$4" && echo "Wants=$4")

[Service]
Type=exec
ExecStart=$BIN/$2
${5:-}
Restart=always
RestartSec=3
StartLimitIntervalSec=0
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
EOF
}
plist() { # plist NAME KEEPALIVE EXTRA-XML ARG...
  local name=$1 keep=$2 extra=$3 a; shift 3
  {
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    printf '<!-- yggdrasil-root: generated by root.sh -->\n<plist version="1.0">\n<dict>\n'
    printf '  <key>Label</key><string>%s.%s</string>\n  <key>ProgramArguments</key>\n<array>\n' "$LABEL" "$name"
    for a in "$@"; do printf '    <string>%s</string>\n' "$a"; done
    printf '  </array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><%s/>\n%b' "$keep" "$extra"
    printf '  <key>ThrottleInterval</key><integer>10</integer>\n'
    printf '  <key>StandardOutPath</key><string>%s/%s.log</string>\n  <key>StandardErrorPath</key><string>%s/%s.log</string>\n' "$LOG" "$name" "$LOG" "$name"
    printf '</dict>\n</plist>\n'
  } | put "$AGENT_DIR/$LABEL.$name.plist" 644
}
if [ "$SUP" = systemd ]; then
  mkdir -p "$UNIT_DIR"
  unit brain run-brain "the brain" ""
  unit bridge run-bridge "the bridge (dials the trunk)" yggdrasil-root-brain.service
  unit wg run-wg "the WireGuard node" yggdrasil-root-bridge.service
  have app && unit app run-app "the app (door)" yggdrasil-root-brain.service
  have librarian && unit librarian run-librarian "the librarian" yggdrasil-root-brain.service
  have cclive && unit cclive run-cclive "cc-live" ""
  if [ "$LIVEKIT_SVC_ON" = 1 ]; then unit livekit run-livekit "LiveKit voice transport" ""
  else systemctl --user disable --now yggdrasil-root-livekit.service >/dev/null 2>&1 || true; rm -f "$UNIT_DIR/yggdrasil-root-livekit.service"; fi
  if [ "$VOICE_SVC_ON" = 1 ]; then unit voice run-voice "local voice server" "" "TimeoutStartSec=20min"
  else systemctl --user disable --now yggdrasil-root-voice.service >/dev/null 2>&1 || true; rm -f "$UNIT_DIR/yggdrasil-root-voice.service"; fi
  if [ "$AGENT_SVC_ON" = 1 ]; then unit agent run-agent "voice agent" yggdrasil-root-brain.service
  else systemctl --user disable --now yggdrasil-root-agent.service >/dev/null 2>&1 || true; rm -f "$UNIT_DIR/yggdrasil-root-agent.service"; fi
elif [ "$SUP" = launchd ]; then
  mkdir -p "$AGENT_DIR"
  plist brain true '' "$BIN/run-brain"
  plist bridge true '' "$BIN/run-bridge"
  plist wg true '' "$BIN/run-wg"
  have app && plist app true '' "$BIN/run-app"
  have librarian && plist librarian true '' "$BIN/run-librarian"
  have cclive && plist cclive true '' "$BIN/run-cclive"
  [ "$LIVEKIT_SVC_ON" = 1 ] && plist livekit true '' "$BIN/run-livekit"
  [ "$VOICE_SVC_ON" = 1 ] && plist voice true '' "$BIN/run-voice"
  [ "$AGENT_SVC_ON" = 1 ] && plist agent true '' "$BIN/run-agent"
fi
start_all() {
  [ $START = 1 ] || return 0
  local s dom; dom="gui/$(id -u)"
  case $SUP in
    systemd)
      systemctl --user daemon-reload
      systemctl --user enable --quiet ${ACTIVE_UNITS[@]+"${ACTIVE_UNITS[@]}"}
      if [ $CHANGED = 1 ] || ! systemctl --user is-active --quiet yggdrasil-root-brain.service; then
        systemctl --user restart ${ACTIVE_UNITS[@]+"${ACTIVE_UNITS[@]}"}; say "started ${ACTIVE_UNITS[*]}"
      else say "running (unchanged)"
      fi
      ;;
    launchd)
      for s in "${ACTIVE_SERVICES[@]}"; do
        if launchctl print "$dom/$LABEL.$s" >/dev/null 2>&1; then
          [ $CHANGED = 0 ] && continue
          launchctl bootout "$dom/$LABEL.$s" 2>/dev/null || true
        fi
        launchctl bootstrap "$dom" "$AGENT_DIR/$LABEL.$s.plist"
      done
      say "started (launchd)"
      ;;
    nohup)
      local p setsid_bin
      p=$(cat "$RUN/supervise.pid" 2>/dev/null || true)
      if [ $CHANGED = 0 ] && pid_alive "$p" && proc_args "$p" | grep -q "$BIN/supervise"; then
        say "supervisor already running (pid $p)"
      elif [ $CHANGED = 0 ] && [ -n "$(sup_pids | head -1)" ]; then
        # it runs, but the pidfile is gone (a dying generation raced it away) — heal the file, change nothing
        p=$(sup_pids | head -1)
        echo "$p" >"$RUN/supervise.pid"
        say "supervisor already running (pid $p, pidfile healed)"
      else
        # TERM every supervisor of this root and WAIT for them (a generation whose trap is still running
        # would rm -f the new pidfile right after the spawn — the bug behind h3k)
        sup_stop || true
        rm -f "$RUN/supervise.pid"
        setsid_bin=$(command -v setsid 2>/dev/null || true)
        nohup ${setsid_bin:+"$setsid_bin"} "$BIN/supervise" >/dev/null 2>&1 </dev/null &
        for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$RUN/supervise.pid" ] && break; sleep 0.2; done
        if [ ! -s "$RUN/supervise.pid" ]; then
          sleep 1
          p=$(sup_pids | head -1)
          [ -n "$p" ] && echo "$p" >"$RUN/supervise.pid"
        fi
        p=$(cat "$RUN/supervise.pid" 2>/dev/null || true)
        say "supervisor started (pid ${p:-?}, logs in $LOG)"
        if [ $OS = macos ]; then warn "no GUI session for this account (no launchd agents): after a reboot run $BIN/start, or keep a LaunchDaemon that runs $BIN/supervise"
        elif [ $OS != wsl ]; then warn "no systemd user session: after a reboot run $BIN/start (or root.sh again)"; fi
      fi
      ;;
  esac
}
# a root whose pieces shared a port (1.1.0: cc-live on the app's): stop them all first, so the app finds
# its port free when everything starts again
if [ $START = 1 ] && [ -n "$PORTS_MOVED" ] && [ -f "$DIR/root.json" ]; then stop_services; fi
# the link line below believes only what the bridge wrote from here on (ms; an old file may still say "up")
T_START=$("$PY" -c 'import time; print(int(time.time() * 1000))')
start_all

# ------------------------------------------------------------------------- 7. health
if [ $START = 1 ]; then
  say "health checks"
  wait_http() { local c=000 u=$1; for _ in $(seq "${2:-30}"); do c=$(curl -s -o /dev/null -m 3 -w '%{http_code}' "$u" 2>/dev/null || true); [ "$c" = 200 ] && break; sleep 1; done; echo "$c"; }
  if [ "$(wait_http "http://127.0.0.1:$BRAIN_PORT/root" 30)" = 200 ]; then say "  brain   http://127.0.0.1:$BRAIN_PORT/root → 200"
  else warn "  brain   not answering yet (model set? $DIR/brain.env)"; fi
  if have app; then
    # The app's port is what the trunk relays your phone to (bridge.toml upstream). Only the app's own
    # answer counts: /api/build naming THIS install's build. Anything else there (cc-live's 401 "not
    # allowed" on a 1.1.0 root, another program) is what the phone would see — stop here, loudly.
    APP_BUILD=$(cat "$APP_DIR/.next/BUILD_ID" 2>/dev/null || true)
    app_seen() { # → "app" | "none" | "HTTP <code> <first bytes>"
      local out code
      out=$(curl -s -m 3 -w '\n%{http_code}' "http://127.0.0.1:$APP_PORT/api/build" 2>/dev/null || true)
      code=${out##*$'\n'}; out=${out%$'\n'*}
      case $code in ''|000) echo none; return ;; esac
      if [ "$code" = 200 ] && "$PY" -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if d.get("id")==sys.argv[2] else 1)' "$out" "$APP_BUILD" 2>/dev/null; then
        echo app
      else
        printf 'HTTP %s %s' "$code" "$(printf '%s' "$out" | tr -d '\r\n' | cut -c1-80)"
      fi
    }
    APP_SEEN=none
    for _ in $(seq "${YGG_ROOT_APP_WAIT:-60}"); do APP_SEEN=$(app_seen); [ "$APP_SEEN" = app ] && break; sleep 1; done
    if [ "$APP_SEEN" = app ]; then
      say "  app     http://127.0.0.1:$APP_PORT/api/build → 200, build $APP_BUILD (this install's app)"
    else
      HOLDER=''
      if command -v ss >/dev/null; then HOLDER=$(ss -ltnpH "sport = :$APP_PORT" 2>/dev/null | sed -n 's/.*users:((\(.*\)))$/\1/p' | head -1)
      elif command -v lsof >/dev/null; then HOLDER=$(lsof -nP -iTCP:"$APP_PORT" -sTCP:LISTEN 2>/dev/null | awk 'NR==2 {print $1" pid "$2}'); fi
      if [ "$APP_SEEN" = none ]; then
        printf '\033[1;31mxx\033[0m  %s\n' "the app does not answer on 127.0.0.1:$APP_PORT after ${YGG_ROOT_APP_WAIT:-60} s — your phone cannot reach this root." >&2
        printf '    %s\n' "its log: $( [ "$SUP" = systemd ] && echo "journalctl --user -u yggdrasil-root-app" || echo "$LOG/app.log" )" >&2
      else
        printf '\033[1;31mxx\033[0m  %s\n' "something else answers on the app's port 127.0.0.1:$APP_PORT ($APP_SEEN)${HOLDER:+ — held by $HOLDER}." >&2
        printf '    %s\n' "Your phone would get that answer, not the app. Free that port, or give the app another one:" \
          "bash root.sh --app-port <a free port>   (this root's other ports: brain $BRAIN_PORT, librarian $LIB_PORT, cc-live $CCLIVE_PORT, bridge $BRIDGE_PORT-$((BRIDGE_PORT + 4)))" >&2
      fi
      printf '    %s\n' "The join is kept (root $ROOT_ID); once it is fixed, run the installer again: $(again)" >&2
      exit 1
    fi
  fi
  # The link to the trunk: the bridge's own word (trunk-state.json, rewritten on every change and at least
  # every 10 s), read until it is "up" or "revoked", for YGG_ROOT_LINK_WAIT s (default 30). Only what the
  # bridge wrote after this run started counts: a restarted bridge begins at "down", but its old file may still
  # say "up" (3 Dec: "link connecting…" read once, a second before the link came up). Only "up" earns the banner.
  link_now() { # → "STATE SECONDS-IN-IT" written at or after T_START · "stale 0" (not since) · "none 0" (no file)
    "$PY" - "$STATEF" "$T_START" <<'PY' 2>/dev/null || echo "none 0"
import json, sys, time
try:
    link = json.load(open(sys.argv[1]))["link"]
except Exception:
    print("none 0"); sys.exit()
if int(link.get("written") or 0) < int(sys.argv[2]):
    print("stale 0"); sys.exit()
print("%s %d" % (link.get("state") or "none", max(0, time.time() - int(link.get("since") or 0) / 1000)))
PY
  }
  LINK=none LINK_FOR=0 LINK_WAIT=${YGG_ROOT_LINK_WAIT:-30}
  for _ in $(seq "$LINK_WAIT"); do
    read -r LINK LINK_FOR < <(link_now)
    case $LINK in up|revoked) break ;; esac
    sleep 1
  done
  [ "$LINK" = up ] || { read -r LINK LINK_FOR < <(link_now); }
  case $LINK in
    up) say "  trunk   link up to $TRUNK (trunk-state.json)" ;;
    revoked) removed "(its bridge was refused just now)" ;;
    *)
      case $LINK in
        none) WHY="the bridge has written no trunk-state.json ($STATEF)" ;;
        stale) WHY="the bridge has not written trunk-state.json since it was started (is it running?)" ;;
        *) WHY="the bridge says \"$LINK\" (for $LINK_FOR s)" ;;
      esac
      if [ "$SUP" = systemd ]; then BLOG="journalctl --user -u yggdrasil-root-bridge -n 30"; LAST=$(journalctl --user -u yggdrasil-root-bridge -n 200 -o cat --no-pager 2>/dev/null | grep 'trunk:' | tail -1 || true)
      else BLOG="tail -n 30 $LOG/bridge.log"; LAST=$(grep 'trunk:' "$LOG/bridge.log" 2>/dev/null | tail -1 || true); fi
      printf '\033[1;31mxx\033[0m  %s\n' "joined and started, but the link to $TRUNK is not up after $LINK_WAIT s: $WHY." >&2
      [ -n "$LAST" ] && printf '    %s\n' "the bridge's last word: ${LAST#"${LAST%%[![:space:]]*}"}" >&2
      printf '    %s\n' "Your phone cannot reach this computer until it is. The bridge keeps trying by itself." \
        "Check: does the trunk answer from here?   curl -sS -o /dev/null -w '%{http_code}\\n' $TRUNK/t/state   (200)" \
        "       the bridge's log:                  $BLOG" \
        "The join is kept (root $ROOT_ID). Once the link is up, the installer says so: $(again)" >&2
      exit 8
      ;;
  esac
fi

# ------------------------------------------------------------------------------- the end
line() { printf '%s\n' "────────────────────────────────────────────────────────────────────────────────"; }
line
if [ $START = 0 ]; then   # nothing runs, so nothing is linked: no "This computer is a root" banner
  printf ' %s\n' "Written, not started (--no-start): root $ROOT_ID of $TRUNK, in $DIR." \
    "Start it with $BIN/start, then check the link: $(again)"
  line
  exit 0
fi
# voice: the last word is true too — "ready" only when speech server, LiveKit, and the registered voice agent all answer
VOICE_LINE="not installed — to add it (about 1 GB, a few minutes): $(again --voice)"
if [ "$VOICE_READY" = 1 ]; then
  VOICE_LINE="installed, still starting — the phone's mic works once it answers (logs: $LOG)"
  for _i in $(seq 1 "${YGG_ROOT_VOICE_WAIT:-45}"); do
    _vs=0 _ls=0 _as=0
    if [ -n "$VOICE_URL" ]; then _vs=1; elif curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$VOICE_PORT/healthz" 2>/dev/null; then _vs=1; fi
    curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$LK_PORT/" 2>/dev/null && _ls=1
    curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$AGENT_PORT/" 2>/dev/null && _as=1
    [ $_vs = 1 ] && [ $_ls = 1 ] && [ $_as = 1 ] && { VOICE_LINE="ready — press and hold the mic on your phone. Whisper listens and Piper speaks, here on this computer"; break; }
    sleep 1
  done
elif [ "$VOICE_ENABLED" = 1 ]; then
  VOICE_LINE="not installed ($VOICE_WHY) — fix it, then: $(again --voice)"
fi
cat <<EOF
 This computer is a root of your tree: $TRUNK

  root id:   $ROOT_ID (name: $NAME)
  model:     ${YGG_UPSTREAM_BASE_URL:-kept from the earlier run (to change it: bash "$0" --model-provider zai|openrouter|anthropic|openai|other)}
  What runs: the brain (:$BRAIN_PORT), the bridge (dials the trunk), the wg node$( [ -d "$APP_DIR" ] && echo ", the app (:$APP_PORT)")$( have librarian && echo ", the librarian")$( have cclive && echo ", cc-live")$( [ "$LIVEKIT_SVC_ON" = 1 ] && echo ", livekit (:$LK_PORT)")$( [ "$VOICE_SVC_ON" = 1 ] && echo ", voice (:$VOICE_PORT)")$( [ "$AGENT_SVC_ON" = 1 ] && echo ", voice-agent")
  voice:     $VOICE_LINE
  Reach it from your phone at $TRUNK — sign in there, this root appears under roots.

 Stop / start / remove:   $BIN/stop · $BIN/start · bash "$0" --uninstall
 Update:                  bash "$0" --update    (a major: --update --major)
EOF
if [ "$SUP" = nohup ] && [ $OS = macos ]; then echo " No launchd agents here: after a reboot, run $BIN/start (or a LaunchDaemon runs $BIN/supervise)"
elif [ "$SUP" = nohup ] && [ $OS != wsl ]; then echo " No systemd here: after a reboot, run $BIN/start"; fi
line
# Nobody could be asked about voice (no terminal, or -y with a "no" default): the run ends on the one step that
# adds it — the last line on the screen, not a line in the middle of the log (owner 12-09: "the models should
# have proposed to install on my root rejoin").
if [ "$VOICE_ASKED" = 0 ] && [ "$VOICE_ENABLED" = 0 ]; then
  printf '\033[1;33m>>\033[0m %s\n' "Next: voice is not installed (nobody could be asked here). To add it (about 1 GB, a few minutes), run in a terminal:  $(again --voice)"
fi
exit 0
