#!/usr/bin/env bash
# join.sh — make THIS machine (Linux, WSL2 Ubuntu, macOS) a root of an existing tree. No sudo, no docker.
#
#   bash join.sh --hub https://tree.example.org  ask the hub; a QR appears; scan it with your paired phone, approve
#   bash join.sh                                 re-run: keeps the join, refreshes files, makes sure it all runs
#   bash join.sh --rejoin --hub URL              join again (a new root id); the old join stays if this one fails
#   bash join.sh --stop                          stop this root's services (the join is kept)
#   bash join.sh --uninstall                     stop it and remove it all (lists what goes, asks first; -y: no question)
#
# The join.sh you download is small: it fetches the release it belongs to and checks it — SHA256SUMS must be
# signed by the yggdrasil release key embedded below (YGG_SIGNER, never fetched), the archive must match it —
# then runs that release's join.sh, with prebuilt binaries: no git, Rust or compiler needed (Linux/WSL x86_64,
# Apple-silicon Macs).
#
# This machine only DIALS OUT: its brain listens on loopback, root-dial.py carries it to the trunk through
# the hub's public access point (wss). Nothing here needs an open port, a public IP or a certificate.
# Brain calls with the other roots ride this root's own WireGuard node (trunk wg): its key is made
# here (mode 600), the phone shows the key's fingerprint next to the code, and approving pins it.
#
#   --hub URL             the hub your phone is paired with (needed for the first join only)
#   --invite URL|TOKEN    join with an invite the phone made (its "Make an invite": a link, https://<hub>/join?invite=…,
#                         or the bare token with --hub): approved on the spot, no second tap. Single use, 15 minutes.
#   --name NAME           this root's name in the tree (default: the hostname)
#   --dir DIR             everything this root keeps (default ~/.local/share/yggdrasil-root)
#   --model-provider P    the model this root thinks with: same (as the home root: handed over inside the tunnel
#                         once you approve — the default when joining) | zai | openrouter | anthropic | openai
#                         (the provider's address is filled in; its key comes from YGG_UPSTREAM_API_KEY in the
#                         environment, never the command line) | other (with --upstream-env). In a terminal
#                         join.sh asks instead. --model M: another model than the provider's default.
#   --upstream-env FILE   the model as YGG_UPSTREAM_BASE_URL / _API_KEY / _MODEL / _STYLE lines (or the same
#                         variables from the environment). Kept on re-runs.
#   --qr-png FILE         where the QR picture goes (default DIR/join-qr.png)   --open-qr   show it on screen
#   --brain-bin FILE      use this yggdrasil binary (default: DIR/bin, the release's, the repo's build, ~/.local/bin,
#                         PATH, else the signed release on Linux/WSL x86_64)
#   --net-bin FILE        use this trunk binary (the tunnel's node; default: DIR/bin, the release's root build,
#                         the repo's build, ~/.local/bin, PATH, else the signed release's — checked like the rest)
#   --build               developers, in a git checkout (Intel Macs, other CPUs: there is no release for them):
#                         build the brain and the node with cargo (the node's root build: no cmake, no libopus)
#   --brain-port P / --peer-port P   loopback ports (first join: 4180/4181, or the next free pair); the peer
#                         port is the node's door (tcp) and its udp, the brain port the dialer's udp too
#   --project-dir DIR     where the brain's tools work (default: your home)
#   --supervisor auto|systemd|launchd|nohup   auto = launchd on macOS, systemd --user when it answers, else a
#                         nohup loop (logs in DIR/log; re-run join.sh after a reboot)
#   --no-start            write everything, start nothing
#   --cacert FILE         trust this CA for the hub (tests with a self-signed hub ONLY)
#   --version vX.Y.Z      another release than this script's own
#
# Exit: 0 joined and running · 3 refused on the phone · 4 the request expired · 6 joined, but no model came from
# the home root (run join.sh again and pick a provider) · 64 usage · 1 anything else.
set -euo pipefail
umask 077

# ------------------------------------------------------------------------------ the release key
# scripts/release.sh stamps YGG_RELEASE with the release this file belongs to ('' = a source checkout).
# YGG_SIGNER is the release key's allowed_signers line (RELEASE-KEY.pub in the repo).
YGG_RELEASE=''
YGG_RELEASE_TEST=''
YGG_SIGNER='release@yggdrasil namespaces="yggdrasil-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJyKwTSmRf3Cy1cHpzKHl3teRvCQtgK8/dcFRvlNCDJg'
# A test release (signed by a throwaway key) is marked YGG_RELEASE_TEST=1 by scripts/release.sh: only it, or an
# unstamped script from a checkout, may be pointed at other signers. A real release's script refuses, loudly.
if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ] && [ -n "$YGG_RELEASE" ] && [ "$YGG_RELEASE_TEST" != 1 ]; then
  printf '\033[1;31mxx\033[0m  %s\n' "YGG_RELEASE_TEST_SIGNERS is set, but this is the v$YGG_RELEASE release's installer: it trusts only the yggdrasil release key. Unset it — it is for tests, from a checkout." >&2
  exit 64
fi

ARGS=("$@")
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$1" >&2; exit "${2:-1}"; }
usage() { sed -n '2,47p' "$0" | sed 's/^# \{0,1\}//'; }

HUB='' NAME='' DIR='' UPSTREAM_FILE='' QR_PNG='' OPEN_QR='' BRAIN_BIN=${YGG_BINARY:-} BUILD=0 BRAIN_PORT='' PEER_PORT='' NET_BIN=''
PROJECT_DIR='' SUPERVISOR=auto START=1 CACERT='' REJOIN=0 STOP=0 UNINSTALL=0 YES=0 WANT_VERSION=''
MODEL_PROVIDER_ARG='' MODEL_ARG='' INVITE=''
need() { [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value" 64; }
while [ $# -gt 0 ]; do
  case $1 in
    --hub) need "$@"; HUB=$2; shift ;;
    --invite) need "$@"; INVITE=$2; shift ;;
    --name) need "$@"; NAME=$2; shift ;;
    --dir) need "$@"; DIR=$2; shift ;;
    --upstream-env) need "$@"; UPSTREAM_FILE=$2; shift ;;
    --model-provider) need "$@"; MODEL_PROVIDER_ARG=$2; shift ;;
    --model) need "$@"; MODEL_ARG=$2; shift ;;
    --qr-png) need "$@"; QR_PNG=$2; shift ;;
    --open-qr) OPEN_QR=1 ;;
    --brain-bin) need "$@"; BRAIN_BIN=$2; shift ;;
    --net-bin) need "$@"; NET_BIN=$2; shift ;;
    --build) BUILD=1 ;;
    --brain-port) need "$@"; BRAIN_PORT=$2; shift ;;
    --peer-port) need "$@"; PEER_PORT=$2; shift ;;
    --project-dir) need "$@"; PROJECT_DIR=$2; shift ;;
    --supervisor) need "$@"; SUPERVISOR=$2; shift ;;
    --no-start) START=0 ;;
    --cacert) need "$@"; CACERT=$2; shift ;;
    --rejoin) REJOIN=1 ;;
    --stop) STOP=1 ;;
    --uninstall) UNINSTALL=1 ;;
    -y|--yes) YES=1 ;;
    --version) need "$@"; WANT_VERSION=${2#v}; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" 64 ;;
  esac
  shift
done
case $SUPERVISOR in auto|systemd|launchd|nohup) ;; *) die "--supervisor: auto, systemd, launchd or nohup" 64 ;; esac
if [ -n "$INVITE" ]; then # a link carries its hub; a bare token needs --hub. The token goes to rootjoin.py by environment, never argv.
  case $INVITE in
    http://*'/join?invite='*|https://*'/join?invite='*) [ -n "$HUB" ] || HUB=${INVITE%%/join\?invite=*}; INVITE=${INVITE##*invite=} ;;
  esac
  case $INVITE in *[!A-Za-z0-9_-]*|'') die "--invite: not an invite link or token" 64 ;; esac
  export YGG_JOIN_INVITE=$INVITE
fi

# ------------------------------------------------------------------------------- the machine
case $(uname -s) in
  Darwin) OS=macos ;;
  Linux) if [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft /proc/version 2>/dev/null; then OS=wsl; else OS=linux; fi ;;
  *) die "unsupported system $(uname -s): Linux, WSL2 or macOS" ;;
esac
pkg_hint() { # what to run to get the named packages (Debian names)
  if [ $OS = macos ]; then echo "xcode-select --install   (or: brew install $*)"
  elif command -v apt-get >/dev/null; then echo "sudo apt-get update && sudo apt-get install -y $*"
  elif command -v dnf >/dev/null; then echo "sudo dnf install -y $*"
  elif command -v pacman >/dev/null; then echo "sudo pacman -S --needed $*"
  else echo "install: $*"; fi
}
PY=$(command -v python3 || true)
if [ -z "$PY" ] || ! "$PY" -c 'import ssl, json, urllib.request, zlib, fcntl' 2>/dev/null; then
  die "python3 (with ssl) is needed — $(pkg_hint python3 ca-certificates)"
fi
ARCH=$(uname -m); case $ARCH in amd64) ARCH=x86_64 ;; arm64) ARCH=aarch64 ;; esac
# a shell under Rosetta on an Apple-silicon Mac says x86_64: the machine itself is arm64
[ $OS = macos ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] && ARCH=aarch64
case $OS/$ARCH in   # the release archive for this machine ('' = none: build from a checkout)
  linux/x86_64|wsl/x86_64) PLAT=linux-x86_64 ;;
  linux/aarch64|wsl/aarch64) PLAT=linux-aarch64 ;;   # Raspberry Pi OS (64-bit) and other arm64 Linux
  macos/aarch64) PLAT=macos-aarch64 ;;
  *) PLAT='' ;;
esac
sha256() { if command -v sha256sum >/dev/null; then sha256sum | cut -c1-64; else shasum -a 256 | cut -c1-64; fi; }   # stdin
RELEASES=${YGG_RELEASES:-${JOIN_RELEASES:-https://github.com/veraldar/yggdrasil/releases}}
REL_HOME=${XDG_DATA_HOME:-$HOME/.local/share}/yggdrasil/release   # unpacked releases (shared with install.sh)
MIN_GLIBC=2.31   # the release's binaries are built on Debian 11 (bullseye): Debian 11+, Ubuntu 20.04+

# ------------------------------------------------------------------ the release: signed, checked
fetch() { curl -fsSL --retry 3 --proto '=https,http' ${CACERT:+--cacert "$CACERT"} -o "$2" "$1"; }
REL_DIR=''
release_sums() { # BASE — BASE/SHA256SUMS into $REL_DIR, verified: signed by YGG_SIGNER, else stop here
  local base=$1 signers
  [ -n "$REL_DIR" ] || { REL_DIR=$(mktemp -d); trap 'rm -rf "$REL_DIR"' EXIT; }
  say "release: $base/SHA256SUMS (+ its signature)"
  fetch "$base/SHA256SUMS" "$REL_DIR/SHA256SUMS" || die "cannot download $base/SHA256SUMS — check the network and that the release exists"
  fetch "$base/SHA256SUMS.sig" "$REL_DIR/SHA256SUMS.sig" || die "the release at $base has no signature (SHA256SUMS.sig) — refusing it"
  signers=$REL_DIR/allowed_signers
  printf '%s\n' "$YGG_SIGNER" >"$signers"
  if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ]; then # tests only: their own throwaway release key
    warn "TEST ONLY: trusting the release signers in $YGG_RELEASE_TEST_SIGNERS (YGG_RELEASE_TEST_SIGNERS), not the built-in key"
    cat "$YGG_RELEASE_TEST_SIGNERS" >"$signers"
  fi
  ssh-keygen -Y verify -f "$signers" -I release@yggdrasil -n yggdrasil-release -s "$REL_DIR/SHA256SUMS.sig" \
    <"$REL_DIR/SHA256SUMS" >/dev/null 2>&1 \
    || die "the SHA256SUMS at $base is NOT signed by the yggdrasil release key — refusing it (a tampered or foreign release)"
  say "release: signature OK (the yggdrasil release key)"
}
sum_of() { sed -n "s/^\([0-9a-f]\{64\}\)  $1\$/\1/p" "$REL_DIR/SHA256SUMS" | head -1; }   # ASSET → its sha256
release_base() { if [ -n "$1" ]; then echo "$RELEASES/download/v${1#v}"; else echo "$RELEASES/latest/download"; fi; }
newer() { # A B — is version A newer than B? A pre-release is OLDER than its release: 0.9.1-rc.1 < 0.9.1
  [ "$1" = "$2" ] && return 1
  local a=${1%%-*} b=${2%%-*}
  if [ "$a" != "$b" ]; then [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -1)" = "$a" ]; return; fi
  case $1/$2 in
    *-*/*-*) [ "$(printf '%s\n%s\n' "${1#*-}" "${2#*-}" | sort -V | tail -1)" = "${1#*-}" ] ;;
    *-*/*) return 1 ;;
    *) return 0 ;;
  esac
}
unpacked() { local d; for d in "$REL_HOME"/*/.verified; do if [ -f "$d" ]; then basename "$(dirname "$d")"; fi; done | sort -V; }
bootstrap() { # WHY — the signed release (--version, else max(this script's, the newest unpacked)), unpacked, then
  #             ITS join.sh runs with our arguments: prebuilt brain + node, nothing to compile here
  local want base tgz newest
  [ -n "$PLAT" ] || die "$1, and there is no prebuilt release for $OS $ARCH:
    install Rust (your package manager, or https://rustup.rs) and a C compiler ($(pkg_hint build-essential)),
    then run join.sh from a git checkout with --build" 1
  # what this computer needs, all checked before anything is downloaded
  local g need=() d free_mb
  if [ $OS != macos ]; then
    g=$(ldd --version 2>&1 | head -1 | grep -o '[0-9][0-9]*\.[0-9][0-9]*$' || true)
    [ -n "$g" ] || die "$1, and this Linux has no glibc (musl? Alpine?): the release needs glibc $MIN_GLIBC or newer (Debian 11+, Ubuntu 20.04+)"
    [ "$(printf '%s\n%s\n' "$MIN_GLIBC" "$g" | sort -V | head -1)" = "$MIN_GLIBC" ] ||
      die "$1, and this Linux's C library is glibc $g: the release needs $MIN_GLIBC or newer (Debian 11+, Ubuntu 20.04+). Nothing was downloaded."
  fi
  command -v curl >/dev/null || need+=(curl ca-certificates)
  command -v ssh-keygen >/dev/null || need+=(openssh-client)
  { command -v sha256sum || command -v shasum; } >/dev/null && command -v tar >/dev/null || need+=(coreutils tar)
  [ ${#need[@]} = 0 ] || die "$1; fetching and checking the release needs: ${need[*]} — first: $(pkg_hint "${need[@]}"). Nothing was downloaded."
  d=${XDG_DATA_HOME:-$HOME/.local/share}; while [ ! -d "$d" ]; do d=$(dirname "$d"); done
  free_mb=$(( $(df -Pk "$d" | awk 'NR==2 {print $4}') / 1024 ))
  [ "$free_mb" -ge 600 ] || die "$1, and only $free_mb MB are free in $d: the release needs about 600 MB. Nothing was downloaded."
  newest=$(unpacked | tail -1)
  want=${WANT_VERSION:-$YGG_RELEASE}
  if [ -z "$WANT_VERSION" ] && [ -n "$newest" ] && { [ -z "$want" ] || newer "$newest" "$want"; }; then want=$newest; fi
  if [ -z "$want" ] || [ ! -f "$REL_HOME/$want/.verified" ]; then
    base=$(release_base "$want")
    release_sums "$base"
    [ -n "$want" ] || want=$(sed -n "s/^[0-9a-f]\{64\}  yggdrasil-\([0-9][0-9A-Za-z.+-]*\)-$PLAT\.tar\.gz\$/\1/p" "$REL_DIR/SHA256SUMS" | head -1)
    tgz=yggdrasil-$want-$PLAT.tar.gz
    [ -n "$want" ] && [ -n "$(sum_of "$tgz")" ] || die "the release${want:+ v$want} has no build for $OS $ARCH ($tgz) —
    from a git checkout, with Rust and a C compiler: bash root/install/join.sh --build …"
    # this very script, when it belongs to that release: the one the release signed, or stop here
    if [ -n "$YGG_RELEASE" ] && [ "$want" = "$YGG_RELEASE" ] && [ -f "$0" ] && [ -n "$(sum_of join.sh)" ] &&
       [ "$(sha256 <"$0")" != "$(sum_of join.sh)" ]; then
      die "this join.sh is not the one release v$YGG_RELEASE signed (its sha256 is not in SHA256SUMS) — download it again: $base/join.sh"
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
  exec bash "$REL_HOME/$want/root/install/join.sh" ${ARGS[@]+"${ARGS[@]}"}
}
# alone (downloaded): the release first; --version names another release than this one
if [ $UNINSTALL = 0 ] && [ $STOP = 0 ]; then
  if [ ! -f "$HERE/rootjoin.py" ]; then bootstrap "this join.sh came alone"
  elif [ -n "$WANT_VERSION" ] && [ "$(sed -n '1s/^yggdrasil //p' "$REPO/RELEASE" 2>/dev/null)" != "$WANT_VERSION" ]; then
    bootstrap "--version $WANT_VERSION"
  fi
fi

DIR=${DIR:-$HOME/.local/share/yggdrasil-root}
case $DIR in /*) ;; *) DIR=$PWD/$DIR ;; esac
case $DIR$PY in *[!A-Za-z0-9/._+@:,~-]*) die "paths with spaces or special characters are not supported: $DIR" 64 ;; esac
CONF=$DIR/root.conf
BIN=$DIR/bin
HELPER=$BIN/rootjoin.py
LOG=$DIR/log
RUN=$DIR/run

confget() { [ -f "$CONF" ] && sed -n "s/^$1=//p" "$CONF" | tail -1 || true; }
CHANGED=0
put() { # put FILE MODE < content — replace FILE only when the content differs; sets CHANGED
  local tmp; tmp=$(mktemp "$1.XXXXXX"); cat >"$tmp"; chmod "$2" "$tmp"
  if [ -f "$1" ] && cmp -s "$tmp" "$1"; then rm -f "$tmp"; else mv -f "$tmp" "$1"; CHANGED=1; fi
}
copy() { # copy SRC DEST MODE
  if [ -f "$2" ] && cmp -s "$1" "$2"; then return 0; fi
  cp "$1" "$2.new.$$"; chmod "$3" "$2.new.$$"; mv -f "$2.new.$$" "$2"; CHANGED=1
}
pid_alive() { [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null; }
hold_alive() { pid_alive "${1:-}" && proc_args "$1" | grep -q -e 'sleep infinity' -e 'start --hold'; }   # not a stale number
proc_args() { if [ -r "/proc/$1/cmdline" ]; then tr '\0' ' ' <"/proc/$1/cmdline"; else ps -p "$1" -o args= 2>/dev/null; fi; }

# ------------------------------------------------------------------------------- supervisors
UNIT_DIR=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
AGENT_DIR=$HOME/Library/LaunchAgents
UNITS=(yggdrasil-root-brain.service yggdrasil-root-dial.service)
LABEL=org.veraldar.yggdrasil-root
systemd_sees() { # the user manager answers AND reads the unit dir we write to
  local real; real=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f6 || true); real=${real:-$HOME}
  [ "$UNIT_DIR" = "$real/.config/systemd/user" ] && command -v systemctl >/dev/null \
    && systemctl --user show-environment >/dev/null 2>&1
}
pick_supervisor() {
  case $SUPERVISOR in
    systemd|launchd|nohup) echo "$SUPERVISOR" ;;
    auto) if [ $OS = macos ]; then echo launchd; elif systemd_sees; then echo systemd; else echo nohup; fi ;;
  esac
}
supervise_pid() { # the running nohup supervisor of THIS dir, if any
  local p; p=$(cat "$RUN/supervise.pid" 2>/dev/null || true)
  pid_alive "$p" && proc_args "$p" | grep -q "$BIN/supervise" && echo "$p" || true
}
stop_services() { # stop whatever supervisor this dir used
  local sup p u; sup=$(confget SUPERVISOR); u=("${UNITS[@]}")
  [ -f "$UNIT_DIR/yggdrasil-root-wg.service" ] && u+=(yggdrasil-root-wg.service)
  case $sup in
    systemd) systemctl --user disable --now "${u[@]}" yggdrasil-root-refill.timer >/dev/null 2>&1 || true ;;
    launchd) for s in brain dial refill wg; do launchctl bootout "gui/$(id -u)/$LABEL.$s" 2>/dev/null || true; done ;;
  esac
  p=$(supervise_pid)
  if [ -n "$p" ]; then
    kill -TERM "$p" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do pid_alive "$p" || break; sleep 0.5; done
  fi
  say "stopped${sup:+ ($sup)}"
}

if [ $STOP = 1 ]; then
  [ -f "$CONF" ] || die "nothing here to stop: $CONF missing"
  stop_services
  h=$(cat "$RUN/hold.pid" 2>/dev/null || true); if hold_alive "$h"; then kill "$h"; fi; rm -f "$RUN/hold.pid"
  exit 0
fi
if [ $UNINSTALL = 1 ]; then
  GONE=()
  for u in "${UNITS[@]}" yggdrasil-root-wg.service yggdrasil-root-refill.service yggdrasil-root-refill.timer; do
    [ -e "$UNIT_DIR/$u" ] && GONE+=("$UNIT_DIR/$u  (unit)")
  done
  for s in brain dial refill wg; do [ -e "$AGENT_DIR/$LABEL.$s.plist" ] && GONE+=("$AGENT_DIR/$LABEL.$s.plist"); done
  [ -e "$DIR" ] && GONE+=("$DIR/  (this root: its join, keys, link tokens, model key, brain data, logs)")
  OWN_REL=0   # the unpacked releases go too, unless the full stack (install.sh) uses them
  [ -d "$REL_HOME" ] && [ ! -d "${XDG_CONFIG_HOME:-$HOME/.config}/bifrost" ] && OWN_REL=1 && GONE+=("$REL_HOME/  (the unpacked releases)")
  if [ ${#GONE[@]} = 0 ]; then say "no joined root here — nothing to remove"; exit 0; fi
  echo "This removes this root from this host (the tree keeps the others; revoke it on the phone if you like):"
  printf '    %s\n' "${GONE[@]}"
  if [ $YES = 0 ]; then
    [ -t 0 ] || die "--uninstall asks first: add -y to remove without a question" 64
    read -r -p "remove all of this? [y/N] " a
    case $a in y|Y|yes|YES) ;; *) die "nothing removed" ;; esac
  fi
  [ -f "$CONF" ] && stop_services
  h=$(cat "$RUN/hold.pid" 2>/dev/null || true); if hold_alive "$h"; then kill "$h"; fi
  for u in "${UNITS[@]}" yggdrasil-root-wg.service yggdrasil-root-refill.service yggdrasil-root-refill.timer; do rm -f "$UNIT_DIR/$u"; done
  systemd_sees && systemctl --user daemon-reload
  for s in brain dial refill wg; do rm -f "$AGENT_DIR/$LABEL.$s.plist"; done
  rm -rf "$DIR"
  if [ $OWN_REL = 1 ]; then rm -rf "$REL_HOME"; rmdir "$(dirname "$REL_HOME")" 2>/dev/null || true; fi
  say "removed"
  exit 0
fi

# ------------------------------------------------------------------------------- what we join
mkdir -p "$DIR" "$BIN" "$LOG" "$RUN" "$DIR/data"
chmod 700 "$DIR"
cp "$HERE/rootjoin.py" "$HELPER.new.$$" && chmod 755 "$HELPER.new.$$" && mv -f "$HELPER.new.$$" "$HELPER"
JOINED=0; [ -f "$DIR/root.json" ] && JOINED=1
if [ $JOINED = 1 ]; then SAVED_HUB=$("$PY" "$HELPER" get --state "$DIR" hub); else SAVED_HUB=$("$PY" "$HELPER" get --state "$DIR" pending_hub); fi
OLD_SUP=$(confget SUPERVISOR)
HUB=${HUB%/}
if [ -z "$HUB" ]; then
  HUB=$SAVED_HUB
  [ -n "$HUB" ] || die "first join: pass --hub https://<your hub>  (the address your phone uses)" 64
fi
case $HUB in http://*|https://*) ;; *) die "--hub must start with https:// (got $HUB)" 64 ;; esac
case $HUB in *[!A-Za-z0-9:/._~%@+-]*) die "--hub: unexpected characters in $HUB" 64 ;; esac
if [ $JOINED = 1 ] && [ $REJOIN = 0 ] && [ -n "$SAVED_HUB" ] && [ "$HUB" != "$SAVED_HUB" ]; then
  die "already joined to $SAVED_HUB — to join $HUB instead, add --rejoin" 64
fi
HOSTN=${HOSTNAME:-$(uname -n)}; HOSTN=${HOSTN%%.*}
[ -n "$NAME" ] || NAME=$(confget NAME)
[ -n "$NAME" ] || NAME=$(printf '%s' "$HOSTN" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-48)
[ -n "$PROJECT_DIR" ] || PROJECT_DIR=$(confget PROJECT_DIR); PROJECT_DIR=${PROJECT_DIR:-$HOME}
[ -d "$PROJECT_DIR" ] || die "--project-dir $PROJECT_DIR: not a directory"
[ -n "$CACERT" ] || CACERT=$(confget CACERT)
if [ -n "$CACERT" ]; then
  case $CACERT in /*) ;; *) CACERT=$PWD/$CACERT ;; esac
  [ -r "$CACERT" ] || die "--cacert $CACERT: not readable"
fi
QR_PNG=${QR_PNG:-$DIR/join-qr.png}

port_free() { "$PY" -c 'import socket,sys; s=socket.socket(); s.bind(("127.0.0.1", int(sys.argv[1])))' "$1" 2>/dev/null; }
[ -n "$BRAIN_PORT" ] || BRAIN_PORT=$(confget BRAIN_PORT)
[ -n "$PEER_PORT" ] || PEER_PORT=$(confget PEER_PORT)
if [ -z "$BRAIN_PORT" ] || [ -z "$PEER_PORT" ]; then # first run: 4180/4181, or the next free pair
  p=4180
  while [ $p -lt 4300 ]; do
    if port_free $p && port_free $((p + 1)); then break; fi
    p=$((p + 2))
  done
  BRAIN_PORT=${BRAIN_PORT:-$p}; PEER_PORT=${PEER_PORT:-$((p + 1))}
fi
case $BRAIN_PORT$PEER_PORT in *[!0-9]*) die "ports must be numbers" 64 ;; esac

# --------------------------------------------------------------------------- 1. brain binary
REL_BIN=/nonexistent; [ -f "$REPO/RELEASE" ] && [ -d "$REPO/bin" ] && REL_BIN=$REPO/bin   # an unpacked release
find_brain() {
  local c
  if [ -n "$BRAIN_BIN" ]; then echo "$BRAIN_BIN"; return; fi
  [ $BUILD = 1 ] && return 0
  # run from a release: ITS brain (a re-run of a newer release's join.sh is the update); else the one installed
  for c in "$REL_BIN/yggdrasil" "$BIN/yggdrasil" "$REPO/root/target/release/yggdrasil" "$HOME/.local/bin/yggdrasil" "$(command -v yggdrasil || true)"; do
    [ -n "$c" ] && [ -x "$c" ] && { echo "$c"; return; }
  done
  return 0   # none found: the caller builds one (a failing $(…) would end the script under set -e)
}
SRC=$(find_brain)
[ -z "$SRC" ] && [ $BUILD = 0 ] && bootstrap "no yggdrasil binary here"
if [ -z "$SRC" ]; then
  # shellcheck disable=SC1091
  command -v cargo >/dev/null || { [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"; } || true
  if ! command -v cargo >/dev/null || ! command -v cc >/dev/null; then
    die "--build: no Rust or no C compiler here. Install them (your package manager, or https://rustup.rs;
      $(pkg_hint build-essential pkg-config | sed 's/xcode-select --install.*/xcode-select --install/')), then re-run
    (or pass --brain-bin /path/to/yggdrasil built elsewhere for this OS/CPU)"
  fi
  [ -f "$REPO/root/Cargo.toml" ] || die "no root/Cargo.toml in $REPO to build the brain from"
  say "building the brain (cargo build --release in $REPO/root — a few minutes the first time)"
  cargo build --release --manifest-path "$REPO/root/Cargo.toml"
  SRC=$REPO/root/target/release/yggdrasil
fi
[ -x "$SRC" ] || die "brain binary not found or not executable: $SRC"
[ "$SRC" = "$BIN/yggdrasil" ] || copy "$SRC" "$BIN/yggdrasil" 755
DIAL_SRC=$REPO/trunk/scripts/root-dial.py
[ -f "$DIAL_SRC" ] || die "missing $DIAL_SRC (the dialer) — is this a full checkout?"
copy "$DIAL_SRC" "$BIN/root-dial.py" 755

# ---------------------------------------------------------------- 1b. the tunnel's node binary
# trunk runs this root's WireGuard node: a given binary, the one installed before, the repo's build,
# ~/.local/bin or PATH; else the release (Linux/WSL x86_64, checked against the release's SHA256SUMS: the
# root binary trunk-root-<ver>-linux-x86_64 when the release has one, else the full trunk, which
# needs libopus0) or, on macOS and other CPUs, the ROOT build from trunk/ (--no-default-features: the node,
# keys and link tokens only — no WebRTC or audio, so no cmake and no libopus).
find_net() {
  local c
  if [ -n "$NET_BIN" ]; then echo "$NET_BIN"; return; fi
  for c in "$REL_BIN/trunk-root" "$REL_BIN/trunk" "$BIN/trunk" \
    "$REPO/trunk/target/release/trunk" "$REPO/trunk/target/root/release/trunk" \
    "$HOME/.local/bin/trunk" "$(command -v trunk || true)"; do
    [ -n "$c" ] && [ -x "$c" ] && { echo "$c"; return; }
  done
  return 0   # none found: the release, or a build
}
NET_SRC=$(find_net)
if [ -z "$NET_SRC" ] && [ $OS != macos ] && [ "$ARCH" = x86_64 ]; then
  NBASE=$(release_base "${WANT_VERSION:-$YGG_RELEASE}")
  say "downloading trunk (this root's WireGuard node) from $NBASE: SHA256SUMS signed by the release key, then checked"
  if "$PY" "$HELPER" fetch-net --base "$NBASE" --arch "$ARCH" --out "$BIN/trunk.dl" ${CACERT:+--cacert "$CACERT"}; then
    NET_SRC=$BIN/trunk.dl
  else
    [ $BUILD = 1 ] || die "no trunk from the release (above) — or pass --net-bin FILE"
    warn "no trunk from the release: building the root build instead (--build)"
  fi
fi
if [ -z "$NET_SRC" ]; then
  [ $BUILD = 1 ] || die "no trunk binary for $OS/$ARCH here — pass --net-bin FILE, or build it: join.sh --build (a checkout, Rust)"
  # shellcheck disable=SC1091
  command -v cargo >/dev/null || { [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"; } || true
  [ -f "$REPO/trunk/Cargo.toml" ] || die "no trunk here and no trunk/ to build it from: pass --net-bin FILE"
  command -v cargo >/dev/null || die "--build: no Rust here to build trunk (your package manager, or https://rustup.rs) — or pass --net-bin FILE"
  command -v cc >/dev/null || die "building trunk needs a C compiler (for ring): $(pkg_hint build-essential)"
  # the root build (its own target dir: a full build there is never overwritten)
  say "building trunk, the root build (cargo build --release --no-default-features in $REPO/trunk — about 1-2 minutes the first time)"
  cargo build --release --no-default-features --manifest-path "$REPO/trunk/Cargo.toml" --target-dir "$REPO/trunk/target/root"
  NET_SRC=$REPO/trunk/target/root/release/trunk
fi
[ -x "$NET_SRC" ] || die "trunk not found or not executable: $NET_SRC"
[ "$NET_SRC" = "$BIN/trunk" ] || copy "$NET_SRC" "$BIN/trunk" 755
rm -f "$BIN/trunk.dl"
NET_OUT=$("$BIN/trunk" 2>&1 || true)   # usage (exit 2) when it runs; the loader's error when it cannot
case $NET_OUT in # the Linux build links libopus
  *'error while loading shared libraries'*) die "trunk cannot start: ${NET_OUT%%$'\n'*} — $(pkg_hint libopus0)" ;;
esac

# ------------------------------------------------------------------------------ 2. the model
# The model step (model-step.sh: the same choices and words as install.sh and the Windows installer). What is
# given wins (--upstream-env, --model-provider, YGG_UPSTREAM_* in the environment, a model this root already
# has); else a terminal is asked; else — no terminal, nothing given — "Same as the home root": MODEL_SRC=home,
# the join request says so, and the settings come over the root link (inside WireGuard) once you approve.
# shellcheck source=root/install/model-step.sh
. "$HERE/model-step.sh"
UP_ARGS=() UP_TMP='' MODEL_SRC=''
cleanup() { [ -n "$UP_TMP" ] && rm -f "$UP_TMP"; return 0; }
trap cleanup EXIT
up_tmp() { # the model's lines into a file of ours (600), handed to rootjoin.py
  UP_TMP=$(mktemp "$DIR/.upstream.XXXXXX")
  { printf 'YGG_UPSTREAM_BASE_URL=%s\n' "${YGG_UPSTREAM_BASE_URL:-}"
    [ -z "${YGG_UPSTREAM_STYLE:-}" ] || printf 'YGG_UPSTREAM_STYLE=%s\n' "$YGG_UPSTREAM_STYLE"
    [ -z "${YGG_UPSTREAM_MODEL:-}" ] || printf 'YGG_UPSTREAM_MODEL=%s\n' "$YGG_UPSTREAM_MODEL"
    printf 'YGG_UPSTREAM_API_KEY=%s\n' "${YGG_UPSTREAM_API_KEY:-}"   # (empty: a model on your own network — and no old key kept)
  } >"$UP_TMP"
  UP_ARGS=(--upstream "$UP_TMP")
}
HAD_MODEL=0; grep -q '^YGG_UPSTREAM_BASE_URL=.' "$DIR/brain.env" 2>/dev/null && HAD_MODEL=1
[ -z "$MODEL_ARG" ] || [ -n "$MODEL_PROVIDER_ARG" ] || die "--model goes with --model-provider" 64
if [ -n "$UPSTREAM_FILE" ]; then
  [ -r "$UPSTREAM_FILE" ] || die "--upstream-env $UPSTREAM_FILE: not readable"
  [ "$MODEL_PROVIDER_ARG" != same ] || die "--model-provider same takes the home root's model: not with --upstream-env" 64
  if [ -n "$MODEL_PROVIDER_ARG" ]; then # a provider by name, its key (and anything else) from the file
    while IFS= read -r l || [ -n "$l" ]; do
      l=${l%$'\r'}; l=${l#export }
      case $l in YGG_UPSTREAM_*=*) ;; *) continue ;; esac
      k=${l%%=*} v=${l#*=}
      case $v in \"*\") v=${v#\"}; v=${v%\"} ;; \'*\') v=${v#\'}; v=${v%\'} ;; esac
      printf -v "$k" '%s' "$v"
    done <"$UPSTREAM_FILE"
  fi
fi
if [ "$MODEL_PROVIDER_ARG" = same ]; then
  MODEL_SRC=home
elif [ -n "$MODEL_PROVIDER_ARG" ]; then
  model_from_provider "$MODEL_PROVIDER_ARG" "$MODEL_ARG" || die "$MODEL_ERR" 64
  up_tmp
elif [ -n "$UPSTREAM_FILE" ]; then
  UP_ARGS=(--upstream "$UPSTREAM_FILE")   # your file as it is (any other YGG_* line in it is kept too)
elif [ -n "${YGG_UPSTREAM_BASE_URL:-}" ]; then
  up_tmp                                  # given in the environment
elif [ $HAD_MODEL = 1 ]; then
  :                                       # this root already has its model: kept
elif model_input; then   # a terminal — or /dev/tty when stdin is a pipe (curl … | bash)
  model_step join || die "no model chosen" 64
  if [ "$MODEL_PROVIDER" = same ]; then MODEL_SRC=home; else up_tmp; fi
else
  MODEL_SRC=home
fi
# from here on the key lives in a file only: nothing this script starts (the helper, the node, the services)
# inherits it from the environment
unset YGG_UPSTREAM_API_KEY YGG_UPSTREAM_BASE_URL YGG_UPSTREAM_STYLE YGG_UPSTREAM_MODEL
brain_env() { # write DIR/brain.env: the upstream now; plus the join's lines once joined
  local rc=0 out
  local home=(); [ "$MODEL_SRC" = home ] && home=(--no-upstream-ok)   # the model comes after the approval
  out=$("$PY" "$HELPER" brain-env --state "$DIR" --out "$DIR/brain.env" --listen "127.0.0.1:$BRAIN_PORT" \
    --data "$DIR/data" --project "$PROJECT_DIR" --peer-port "$PEER_PORT" ${UP_ARGS[@]+"${UP_ARGS[@]}"} \
    ${home[@]+"${home[@]}"}) || rc=$?
  [ $rc = 5 ] && die "no model upstream: pass --upstream-env FILE (see --help)" 64
  [ $rc = 0 ] || die "could not write $DIR/brain.env"
  if [ "$out" = changed ]; then CHANGED=1; fi
}
brain_env   # before the join: a bad upstream fails here, and a resumed join remembers it
if [ -n "$UP_TMP" ]; then rm -f "$UP_TMP"; UP_TMP=''; UP_ARGS=(); fi   # brain.env (600) holds it now: kept from there
write_conf() { # write_conf HUB SUPERVISOR — the settings re-runs read (no secrets)
  {
    echo "# yggdrasil-root — written by join.sh; re-runs read it (pass an option to change a value)"
    echo "HUB=$1"; echo "NAME=$NAME"; echo "BRAIN_PORT=$BRAIN_PORT"; echo "PEER_PORT=$PEER_PORT"
    echo "PROJECT_DIR=$PROJECT_DIR"; echo "CACERT=$CACERT"; echo "SUPERVISOR=$2"
  } | put "$CONF" 600
}
write_conf "$HUB" "$OLD_SUP"   # so an interrupted join resumes with the same name, ports and CA

# ------------------------------------------------------------------------ 2b. the tunnel's key
# Made here, mode 600; only the public half leaves (the phone shows its fingerprint next to the code, and
# approving pins it). A join again gets a fresh key, kept apart until it is approved (the old join keeps
# its own). A root that joined before the tunnel has no key: it joins again, with one.
if [ $JOINED = 1 ] && [ $REJOIN = 0 ] && [ -z "$("$PY" "$HELPER" get --state "$DIR" wg_pub)" ]; then
  say "this root joined before the tunnel: joining again with a WireGuard key — approve it on the phone"
  REJOIN=1
fi
KEYFILE=$DIR/wg.key; [ $JOINED = 1 ] && [ $REJOIN = 1 ] && KEYFILE=$DIR/wg-next.key
WG_PUB=$("$BIN/trunk" wg-key "$KEYFILE" 2>/dev/null | sed -n 's/^public_key = "\(.*\)"$/\1/p')
[ -n "$WG_PUB" ] || die "could not make the WireGuard key ($KEYFILE) with $BIN/trunk"
if [ $JOINED = 1 ] && [ $REJOIN = 0 ] && [ "$("$PY" "$HELPER" get --state "$DIR" wg_pub)" != "$WG_PUB" ]; then
  say "this root's WireGuard key is not the one the hub pinned: joining again with it — approve it on the phone"
  REJOIN=1
fi

# --------------------------------------------------------------------------------- 3. join
if [ $JOINED = 1 ] && [ $REJOIN = 0 ]; then
  say "already joined: root $("$PY" "$HELPER" get --state "$DIR" root_id) of $HUB (no new join; --rejoin to join again)"
else
  [ $REJOIN = 1 ] && [ $JOINED = 1 ] && say "rejoin: asking $HUB for a new join (the current one stays until this is approved)"
  rc=0 NEW_FLAG=; [ $REJOIN = 1 ] && NEW_FLAG=--new
  MODEL_FLAG=; [ "$MODEL_SRC" = home ] && MODEL_FLAG='--model home'
  # shellcheck disable=SC2086  # the two flags are words on purpose
  "$PY" "$HELPER" join --state "$DIR" --hub "$HUB" --name "$NAME" --os "$OS" --host "$HOSTN" --wg-pub "$WG_PUB" \
    --qr-png "$QR_PNG" ${OPEN_QR:+--open-qr} ${CACERT:+--cacert "$CACERT"} $NEW_FLAG $MODEL_FLAG || rc=$?
  case $rc in
    0) CHANGED=1
       if [ "$KEYFILE" != "$DIR/wg.key" ]; then mv -f "$KEYFILE" "$DIR/wg.key"; mv -f "$KEYFILE.pub" "$DIR/wg.key.pub"; fi ;;
    3|4|130) exit $rc ;;
    *) die "join failed (exit $rc)" ;;
  esac
fi
ROOT_ID=$("$PY" "$HELPER" get --state "$DIR" root_id)
HUB=$("$PY" "$HELPER" get --state "$DIR" hub)
HUB_NAME=$("$PY" "$HELPER" get --state "$DIR" hub_name); HUB_NAME=${HUB_NAME:-hub}   # the hub brain's root name
TUNNEL=$("$PY" "$HELPER" get --state "$DIR" tunnel)   # 1 = the approval granted the WireGuard tunnel
WG_AGENT='' WG_LOOP=''
if [ "$TUNNEL" = 1 ]; then
  UNITS+=(yggdrasil-root-wg.service) WG_AGENT=' wg' WG_LOOP="loop wg '$BIN/run-wg'"
fi
SUP=$(pick_supervisor)
[ -n "$OLD_SUP" ] && [ "$OLD_SUP" != "$SUP" ] && stop_services
write_conf "$HUB" "$SUP"

# ---------------------------------------------------------------------------- 4. brain env
brain_env
if [ "$TUNNEL" = 1 ]; then # this root's WireGuard node: its listener + udp on the peer port, the dialer's udp on the brain port
  out=$("$PY" "$HELPER" wg-config --state "$DIR" --out "$DIR/wg.toml" --brain-port "$BRAIN_PORT" --peer-port "$PEER_PORT") \
    || die "could not write $DIR/wg.toml"
  [ "$out" = changed ] && CHANGED=1
else
  warn "the hub granted no WireGuard tunnel (it runs no node): brain calls with other roots use the old plaintext path"
fi

# ----------------------------------------------------------------------- 5. the run scripts
DIAL=$("$PY" "$HELPER" dial --state "$DIR")
dget() { printf '%s\n' "$DIAL" | sed -n "s/^$1=//p"; }
D_TLS=$(dget TLS) D_HOST=$(dget HOST) D_PORT=$(dget PORT) D_PATH=$(dget PATH)
[ "$D_TLS" = 1 ] || warn "the hub gave a plaintext ws:// root link — the dialer allows that only to private addresses"
BRAIN_URL=http://127.0.0.1:$BRAIN_PORT
CA_LINE=; [ -n "$CACERT" ] && CA_LINE="export SSL_CERT_FILE='$CACERT'   # trust the test hub's CA (--cacert)"
TLS_FLAG=; [ "$D_TLS" = 1 ] && TLS_FLAG='--tls '
SETSID=$(command -v setsid || true)
# the tunnel's datagrams ride the dialer's link (opaque); without a tunnel, the old plaintext peer port
if [ "$TUNNEL" = 1 ]; then PEER_FLAGS="--wg-udp 127.0.0.1:$BRAIN_PORT --wg-node 127.0.0.1:$PEER_PORT"; else PEER_FLAGS="--peer-port $PEER_PORT"; fi

put "$BIN/run-brain" 755 <<EOF
#!/bin/sh
# yggdrasil-root: the brain, with $DIR/brain.env (generated by join.sh)
# no model yet ("Same as the home root": it comes over the root link once the join is approved): wait for it
n=0
while ! grep -q '^YGG_UPSTREAM_BASE_URL=.' '$DIR/brain.env' 2>/dev/null; do
  [ \$((n % 150)) = 0 ] && echo "\$(date '+%F %T') no model yet: waiting for it (join.sh asks the home root; or run join.sh again and pick a provider)"
  n=\$((n + 1)); sleep 2
done
while IFS= read -r l || [ -n "\$l" ]; do   # KEY=value lines, taken literally (no expansion)
  # shellcheck disable=SC2163
  case \$l in ''|'#'*) ;; *=*) export "\$l" ;; esac
done < '$DIR/brain.env'
cd "\$YGG_PROJECT_DIR" 2>/dev/null || cd || exit 1
exec '$BIN/yggdrasil'
EOF
put "$BIN/run-dialer" 755 <<EOF
#!/bin/sh
# yggdrasil-root: top up the single-use link tokens (< 5 left), then dial the trunk (generated by join.sh)
'$PY' '$HELPER' refill --state '$DIR' || echo "refill failed — dialing with the tokens left" >&2
$CA_LINE
exec '$PY' '$BIN/root-dial.py' $TLS_FLAG--host '$D_HOST' --port $D_PORT --path '$D_PATH' --token-file '$DIR/link-tokens' --brain '$BRAIN_URL' $PEER_FLAGS --probe-exec '$PY $HELPER probe $BRAIN_URL/root'
EOF
if [ "$TUNNEL" = 1 ]; then
put "$BIN/run-wg" 755 <<EOF
#!/bin/sh
# yggdrasil-root: this root's WireGuard node — brain calls with the other roots ride it; its key never
# leaves $DIR/wg.key (generated by join.sh)
exec '$BIN/trunk' wg -c '$DIR/wg.toml'
EOF
fi
put "$BIN/supervise" 755 <<EOF
#!/bin/sh
# yggdrasil-root: keeps the brain, the dialer and the 5-minute token refill alive without systemd/launchd
# (generated by join.sh; started with nohup; logs in $LOG)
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
$WG_LOOP
loop dial '$BIN/run-dialer'
loop refill '$PY' '$HELPER' refill --state '$DIR' --every 300
trap 'kill \$pids 2>/dev/null; rm -f "$RUN/supervise.pid"; exit 0' TERM INT HUP
wait
EOF

case $SUP in
  systemd) START_CMD="systemctl --user start ${UNITS[*]} yggdrasil-root-refill.timer"
           STOP_CMD="systemctl --user stop ${UNITS[*]} yggdrasil-root-refill.timer" ;;
  launchd) START_CMD="for s in brain dial refill$WG_AGENT; do launchctl kickstart gui/\$(id -u)/$LABEL.\$s; done"
           STOP_CMD="for s in brain dial refill$WG_AGENT; do launchctl bootout gui/\$(id -u)/$LABEL.\$s; done" ;;
  nohup)   START_CMD="p=\$(cat '$RUN/supervise.pid' 2>/dev/null); ours \"\$p\" '$BIN/supervise' || { nohup $SETSID '$BIN/supervise' >/dev/null 2>&1 </dev/null & }"
           STOP_CMD="p=\$(cat '$RUN/supervise.pid' 2>/dev/null); ours \"\$p\" '$BIN/supervise' && kill \"\$p\"" ;;
esac
put "$BIN/start" 755 <<EOF
#!/bin/sh
# yggdrasil-root: start the services if they are not running ($SUP). --hold: then stay alive
# (the Windows keepalive runs this inside WSL so WSL does not shut the root down). Generated by join.sh.
# a pid file can outlive a reboot or a WSL restart: its number then belongs to some other process — only ours counts
ours() { [ -n "\$1" ] && [ "\$1" != "\$\$" ] && kill -0 "\$1" 2>/dev/null || return 1
  { tr '\\0' ' ' <"/proc/\$1/cmdline" 2>/dev/null || ps -p "\$1" -o args= 2>/dev/null; } | grep -q -e "\$2" -e "\${3:-\$2}"; }
$START_CMD
[ "\${1:-}" = --hold ] || exit 0
h=\$(cat '$RUN/hold.pid' 2>/dev/null)
if ours "\$h" 'sleep infinity' 'start --hold'; then exit 0; fi
echo \$\$ > '$RUN/hold.pid'
[ "\$(uname -s)" = Linux ] && exec sleep infinity
while :; do sleep 3600; done
EOF
put "$BIN/stop" 755 <<EOF
#!/bin/sh
# yggdrasil-root: stop the services ($SUP) and the WSL keepalive hold, if any. Generated by join.sh.
# a pid file can outlive a reboot or a WSL restart: its number then belongs to some other process — only ours counts
ours() { [ -n "\$1" ] && [ "\$1" != "\$\$" ] && kill -0 "\$1" 2>/dev/null || return 1
  { tr '\\0' ' ' <"/proc/\$1/cmdline" 2>/dev/null || ps -p "\$1" -o args= 2>/dev/null; } | grep -q -e "\$2" -e "\${3:-\$2}"; }
$STOP_CMD
h=\$(cat '$RUN/hold.pid' 2>/dev/null); ours "\$h" 'sleep infinity' 'start --hold' && kill "\$h" 2>/dev/null; rm -f '$RUN/hold.pid'
exit 0
EOF

# ---------------------------------------------------------------------- 6. supervisor + start
start_systemd() {
  mkdir -p "$UNIT_DIR"
  put "$UNIT_DIR/yggdrasil-root-brain.service" 644 <<EOF
# yggdrasil-root: this machine's brain, root $ROOT_ID of $HUB (generated by join.sh)
[Unit]
Description=yggdrasil root brain ($ROOT_ID)

[Service]
Type=exec
ExecStart=$BIN/run-brain
Restart=on-failure
RestartSec=3
RestartPreventExitStatus=2
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
EOF
  put "$UNIT_DIR/yggdrasil-root-dial.service" 644 <<EOF
# yggdrasil-root: dials the trunk at $D_HOST:$D_PORT$D_PATH, refilling link tokens first (generated by join.sh)
[Unit]
Description=yggdrasil root dialer ($ROOT_ID -> $D_HOST)
After=yggdrasil-root-brain.service
Wants=yggdrasil-root-brain.service
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=$BIN/run-dialer
Restart=always
RestartSec=10
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
EOF
  if [ "$TUNNEL" = 1 ]; then
  put "$UNIT_DIR/yggdrasil-root-wg.service" 644 <<EOF
# yggdrasil-root: this root's WireGuard node — brain calls with the other roots (generated by join.sh)
[Unit]
Description=yggdrasil root WireGuard node ($ROOT_ID)
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=$BIN/run-wg
Restart=always
RestartSec=3
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
EOF
  fi
  put "$UNIT_DIR/yggdrasil-root-refill.service" 644 <<EOF
# yggdrasil-root: top up the link tokens when fewer than 5 are left (generated by join.sh)
[Unit]
Description=yggdrasil root link-token refill ($ROOT_ID)

[Service]
Type=oneshot
ExecStart=$PY $HELPER refill --state $DIR
EOF
  put "$UNIT_DIR/yggdrasil-root-refill.timer" 644 <<EOF
# yggdrasil-root: every 5 minutes (generated by join.sh)
[Unit]
Description=yggdrasil root link-token refill, every 5 minutes

[Timer]
OnActiveSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
  [ $START = 1 ] || return 0
  systemctl --user daemon-reload
  systemctl --user enable "${UNITS[@]}" yggdrasil-root-refill.timer >/dev/null
  if [ $CHANGED = 1 ]; then systemctl --user restart "${UNITS[@]}"; else systemctl --user start "${UNITS[@]}"; fi
  systemctl --user start yggdrasil-root-refill.timer
  if command -v loginctl >/dev/null && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" != yes ]; then
    loginctl enable-linger "$(id -un)" 2>/dev/null \
      || warn "could not enable lingering: the root runs only while you are logged in (sudo loginctl enable-linger $(id -un))"
  fi
}
plist() { # plist NAME KEEPALIVE(true|false) EXTRA-XML ARG...
  local name=$1 keep=$2 extra=$3 a; shift 3
  {
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    printf '<!-- yggdrasil-root: generated by join.sh -->\n<plist version="1.0">\n<dict>\n'
    printf '  <key>Label</key><string>%s.%s</string>\n  <key>ProgramArguments</key>\n  <array>\n' "$LABEL" "$name"
    for a in "$@"; do printf '    <string>%s</string>\n' "$a"; done
    printf '  </array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><%s/>\n%b' "$keep" "$extra"
    printf '  <key>ThrottleInterval</key><integer>10</integer>\n'
    printf '  <key>StandardOutPath</key><string>%s/%s.log</string>\n  <key>StandardErrorPath</key><string>%s/%s.log</string>\n' "$LOG" "$name" "$LOG" "$name"
    printf '</dict>\n</plist>\n'
  } | put "$AGENT_DIR/$LABEL.$name.plist" 644
}
start_launchd() {
  mkdir -p "$AGENT_DIR"
  local s dom; dom=gui/$(id -u)
  plist brain true '' "$BIN/run-brain"
  plist dial true '' "$BIN/run-dialer"
  [ "$TUNNEL" = 1 ] && plist wg true '' "$BIN/run-wg"
  plist refill false '  <key>StartInterval</key><integer>300</integer>\n' "$PY" "$HELPER" refill --state "$DIR"
  [ $START = 1 ] || return 0
  for s in brain dial refill$WG_AGENT; do
    if launchctl print "$dom/$LABEL.$s" >/dev/null 2>&1; then
      [ $CHANGED = 0 ] && continue
      launchctl bootout "$dom/$LABEL.$s" 2>/dev/null || true
    fi
    launchctl bootstrap "$dom" "$AGENT_DIR/$LABEL.$s.plist"
  done
}
start_nohup() {
  [ $START = 1 ] || return 0
  local p; p=$(supervise_pid)
  if [ -n "$p" ] && [ $CHANGED = 0 ]; then say "supervisor already running (pid $p)"; return 0; fi
  if [ -n "$p" ]; then kill -TERM "$p" 2>/dev/null || true; for _ in 1 2 3 4 5 6 7 8 9 10; do pid_alive "$p" || break; sleep 0.5; done; fi
  rm -f "$RUN/supervise.pid"
  nohup ${SETSID:+"$SETSID"} "$BIN/supervise" >/dev/null 2>&1 </dev/null &
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$RUN/supervise.pid" ] && break; sleep 0.2; done
  say "supervisor started (pid $(cat "$RUN/supervise.pid" 2>/dev/null || echo '?'), logs in $LOG)"
  [ $OS = wsl ] || warn "no systemd user session: after a reboot, run join.sh again (or $BIN/start) to bring the root back"
}
case $SUP in
  systemd) start_systemd ;;
  launchd) start_launchd ;;
  nohup) start_nohup ;;
esac

# ---------------------------------------------------------------------------- 7. the result
# "Same as the home root": the services are up (the dialer links, the WireGuard node shakes hands) — ask the home
# brain for its model INSIDE the tunnel, write it to brain.env, and the waiting brain starts. Never over the
# plaintext peer path: without a tunnel there is no "same".
NO_MODEL=''
if [ "$MODEL_SRC" = home ]; then
  if [ "$TUNNEL" != 1 ]; then
    NO_MODEL="the home root runs no WireGuard node, and its model is only ever sent inside one"
  elif [ $START = 0 ]; then
    NO_MODEL="--no-start: the home root is asked for its model when the services run"
  else
    say "model: asking the home root for its own (over the root link, inside WireGuard)"
    UP_TMP=$(mktemp "$DIR/.upstream.XXXXXX"); rc=0
    "$PY" "$HELPER" model-fetch --state "$DIR" --peer-port "$PEER_PORT" --out "$UP_TMP" --wait "${JOIN_MODEL_WAIT:-90}" || rc=$?
    case $rc in
      0) UP_ARGS=(--upstream "$UP_TMP"); MODEL_SRC=''; brain_env; rm -f "$UP_TMP"; UP_TMP=''; UP_ARGS=()
         if [ $HAD_MODEL = 1 ]; then # it was running on its old model: restart it on the new one
           case $SUP in
             systemd) systemctl --user restart yggdrasil-root-brain.service ;;
             launchd) launchctl kickstart -k "gui/$(id -u)/$LABEL.brain" ;;
             nohup) CHANGED=1; start_nohup ;;
           esac
         fi ;;
      130) exit 130 ;;
      7) NO_MODEL="the home root is an older version: it cannot hand its model over" ;;
      8) NO_MODEL="the home root refused to hand its model to this host" ;;
      9) NO_MODEL="the home root's model runs on the home host itself, so this host cannot use it" ;;
      *) NO_MODEL="the home root did not answer inside the tunnel" ;;
    esac
  fi
fi
if [ $START = 1 ] && [ -z "$NO_MODEL" ]; then
  up=0
  for _ in $(seq 1 "${JOIN_BRAIN_WAIT:-30}"); do "$PY" "$HELPER" probe "$BRAIN_URL/root" 2>/dev/null && { up=1; break; }; sleep 0.5; done
  if [ $up = 1 ]; then say "brain up on $BRAIN_URL"; else warn "the brain is not answering on $BRAIN_URL yet — see the log ($SUP)"; fi
fi
cat <<EOF

  root      $ROOT_ID  ($NAME on $OS) of $HUB
  home      the hub brain "$HUB_NAME" ($(if [ "$TUNNEL" = 1 ]; then echo "inside WireGuard: http://127.0.0.1:$PEER_PORT/_wg/local; the other roots: /_wg/<root>"; else echo "YGG_PEERS $HUB_NAME=http://127.0.0.1:$PEER_PORT/local, plaintext"; fi): reports go home there)
  tunnel    $(if [ "$TUNNEL" = 1 ]; then echo "trunk wg on 127.0.0.1:$PEER_PORT · key $DIR/wg.key (mode 600)"; else echo "none: the hub runs no WireGuard node"; fi)
  services  $SUP: brain $BRAIN_URL · dialer -> $([ "$D_TLS" = 1 ] && echo wss || echo ws)://$D_HOST:$D_PORT$D_PATH · token refill every 5 min
  files     $DIR  (root.json, link-tokens, brain.env: mode 600)
  logs      $(case $SUP in systemd) echo "journalctl --user -u yggdrasil-root-brain -u yggdrasil-root-dial -f" ;; *) echo "$LOG/" ;; esac)
  stop      $0 --stop     re-run: $0 (keeps this join)     remove: $0 --uninstall
EOF
if [ -n "$NO_MODEL" ]; then
  warn "joined, but this root has no model yet: $NO_MODEL."
  warn "Run join.sh again and pick a provider (the join is kept; the brain starts as soon as it has a model)."
  exit 6
fi
