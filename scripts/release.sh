#!/usr/bin/env bash
# release.sh — build, stage and SIGN a yggdrasil release in dist/VERSION/ (what goes on the GitHub release).
#
#   scripts/release.sh 0.9.0             build from HEAD (the tree must be clean), stage, sign
#   scripts/release.sh 0.9.0 --no-build  re-stage + re-sign from the last build of this very HEAD
#   scripts/release.sh 1.2.0 --no-arm64  skip the linux-aarch64 asset (cross-built in docker)
#   scripts/release.sh 0.9.1 --mac-host mac   also build the macOS arm64 brain + node ON that Mac (ssh), pull
#                                        them back, and sign them with the rest (the key never leaves here)
#
# A real release is tagged here: v<VERSION> is created at HEAD (annotated, local: push it with the release),
# and an existing v<VERSION> that points at another commit stops it — a published tag is never moved.
# It also stops when the tree holds anything that looks like a private key (private_key = <40+ base64>).
#
# TEST releases: YGG_RELEASE_KEY=<a throwaway key> (any key that is not RELEASE-KEY.pub's). Only then are
# --dirty (the working tree as it is), --no-build of another tree and X.Y.Z-tag versions allowed, and the
# installers are stamped YGG_RELEASE_TEST=1: they trust the signers in YGG_RELEASE_TEST_SIGNERS (a release
# signed with the real key never does). The real key never signs a test release: it refuses all three.
#
# dist/VERSION/
#   yggdrasil-VERSION-linux-x86_64.tar.gz   everything a home computer or another root needs, prebuilt (glibc 2.31+):
#       bin/ yggdrasil · bifrost-net (full) · bifrost-net-root (root build: no WebRTC/audio, no libopus)
#            livekit-server (install.sh's LIVEKIT_VERSION, sha256-checked) · node (official Node 24, sha256-checked)
#       branch/ the BUILT app (Next standalone + server.mjs) · branch/voice/ the voice agent's source + uv.lock
#       edge/ the local speech server · root/install/ · trunk/install/trunk.sh · trunk/deploy/sni-443.py
#       trunk/scripts/root-dial.py · RELEASE (what is inside) · RELEASE-KEY.pub · allowed_signers
#   install.sh · join.sh · trunk.sh         the three entry points, standalone (each pinned to VERSION)
#   bifrost-net-VERSION-linux-x86_64        the trunk's binary (trunk.sh on the VPS fetches only this)
#   bifrost-net-root-VERSION-linux-x86_64   the root build (older join.sh fetch it alone)
#   sni-443.py                              the :443 router trunk.sh --behind-proxy installs
#   yggdrasil-VERSION-macos-aarch64.tar.gz  (--mac-host) a root on an Apple-silicon Mac: the linux-x86_64 layout with
#       the Mac's own bin/ (yggdrasil · bifrost-net full · bifrost-net-root · node · livekit-server), built ON that Mac
#   yggdrasil-VERSION-linux-aarch64.tar.gz  a root on a Raspberry Pi / any arm64 Linux (glibc 2.31+): the same layout,
#       cross-compiled in docker (rust:1-bullseye + gcc-aarch64-linux-gnu), smoke-run under qemu-user; --no-arm64 skips it
#       (libopus is linked in statically on both: a root needs no libopus0 / Homebrew)
#   Veraldar-Setup-VERSION.exe              the Windows installer (scripts/build-win.sh; embeds this root.sh)
#   SHA256SUMS · SHA256SUMS.sig             an OpenSSH signature (ssh-keygen -Y sign -n yggdrasil-release)
#
# Every installer embeds the release key's allowed_signers line (YGG_SIGNER=…) and refuses a release whose
# SHA256SUMS is not signed by it; this script refuses to sign when an installer's line differs from
# allowed_signers in the repo root.
#
# Env: YGG_RELEASE_KEY (default ~/.config/yggdrasil-release/release_ed25519: made here if absent — no passphrase,
#      mode 600; its public half goes in RELEASE-KEY.pub + allowed_signers, commit those). A passphrase-protected
#      key works too: loaded in ssh-agent (SSH_AUTH_SOCK) it signs through the agent, else ssh-keygen asks.
#      YGG_RELEASE_CACHE (~/.cache/yggdrasil-release: sources, cargo + npm caches, build dirs, downloads)
#      NODE_VERSION (default: the newest v24.x on nodejs.org) · LIVEKIT_VERSION (default: install.sh's)
#      DIST (default <repo>/dist)
# Needs: docker, git, curl, ssh-keygen, sha256sum, tar, xz.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$*" >&2; exit 1; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }

VERSION='' DIRTY=0 BUILD=1 MAC_HOST='' ARM64=1
while [ $# -gt 0 ]; do
  case $1 in
    --dirty) DIRTY=1 ;;
    --mac-host) [ -n "${2:-}" ] || die "--mac-host needs an ssh host"; MAC_HOST=$2; shift ;;
    --no-build) BUILD=0 ;;
    --no-arm64) ARM64=0 ;;
    -h|--help) sed -n '2,52p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown option $1 (see --help)" ;;
    *) VERSION=${1#v} ;;
  esac
  shift
done
[ -n "$VERSION" ] || die "which version? scripts/release.sh 0.9.0"
printf '%s' "$VERSION" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?' || die "version '$VERSION': X.Y.Z or X.Y.Z-tag"
for t in docker git curl ssh-keygen sha256sum tar xz; do command -v $t >/dev/null || die "needs $t"; done

KEY=${YGG_RELEASE_KEY:-$HOME/.config/yggdrasil-release/release_ed25519}
CACHE=${YGG_RELEASE_CACHE:-$HOME/.cache/yggdrasil-release}
DIST=${DIST:-$ROOT/dist}
OUT=$DIST/$VERSION
STAGE=$CACHE/stage/yggdrasil-$VERSION
SRC=$CACHE/src
UIDGID="$(id -u):$(id -g)"
mkdir -p "$CACHE"/{cargo,npm,target-bullseye,dl,app} "$DIST"
export TMPDIR=${TMPDIR:-$HOME/.cache/tmp}; mkdir -p "$TMPDIR"

# ------------------------------------------------------------------------------- the signing key
PROD_KEY=$HOME/.config/yggdrasil-release/release_ed25519
if [ ! -f "$KEY" ]; then
  [ "$KEY" = "$PROD_KEY" ] || die "no key at YGG_RELEASE_KEY=$KEY"
  [ -f "$ROOT/RELEASE-KEY.pub" ] && die "no release key at $KEY, but the repo's RELEASE-KEY.pub names one —
    copy that key here (YGG_RELEASE_KEY=…), or replace RELEASE-KEY.pub + allowed_signers + every YGG_SIGNER line on purpose"
  say "no release key yet: making $KEY (ed25519, no passphrase, mode 600 — decide where it lives)"
  mkdir -p "$(dirname "$KEY")"; chmod 700 "$(dirname "$KEY")"
  ssh-keygen -q -t ed25519 -N '' -C release@yggdrasil -f "$KEY"
fi
chmod 600 "$KEY"
# the public half: KEY.pub when it is there (no passphrase asked), else derived from the key
if [ -f "$KEY.pub" ]; then PUB=$(cut -d' ' -f1-2 "$KEY.pub"); else PUB=$(ssh-keygen -y -f "$KEY" | cut -d' ' -f1-2); fi
SIGNER="release@yggdrasil namespaces=\"yggdrasil-release\" $PUB"
if [ ! -f "$ROOT/RELEASE-KEY.pub" ]; then
  printf '%s release@yggdrasil\n' "$PUB" >"$ROOT/RELEASE-KEY.pub"; printf '%s\n' "$SIGNER" >"$ROOT/allowed_signers"
  say "wrote RELEASE-KEY.pub + allowed_signers — commit them, and set YGG_SIGNER in the installers to:"
  printf '    %s\n' "$SIGNER"
fi
REAL_SIGNER=$(cat "$ROOT/allowed_signers")
INSTALLERS=(root/install/install.sh root/install/join.sh root/install/root.sh trunk/install/trunk.sh root/install/rootjoin.py root/install/rootjoin-v1.py)
for f in "${INSTALLERS[@]}"; do   # every installer embeds the REAL key, whatever signs this release
  got=$(sed -n "s/^YGG_SIGNER *= *'\(.*\)'\$/\1/p" "$ROOT/$f" | head -1)
  [ "$got" = "$REAL_SIGNER" ] || die "$f embeds another release key (YGG_SIGNER) than allowed_signers — refusing to sign"
done
TEST=0
if [ "$(cut -d' ' -f1-2 "$ROOT/RELEASE-KEY.pub")" = "$PUB" ]; then
  [ "$SIGNER" = "$REAL_SIGNER" ] || die "allowed_signers does not hold: $SIGNER"
  # the real key signs real releases only: from a clean HEAD, a plain X.Y.Z
  [ $DIRTY = 0 ] || die "--dirty is for TEST releases: the release key never signs one (YGG_RELEASE_KEY=<a throwaway key>)"
  case $VERSION in *-*) die "$VERSION is a pre-release/test version: the release key never signs one (YGG_RELEASE_KEY=<a throwaway key>)" ;; esac
  [ -z "$(git -C "$ROOT" status --porcelain)" ] || die "the tree has changes: the release key signs a clean HEAD only (commit them)"
  if [ $BUILD = 0 ] && [ "$(cat "$CACHE/commit" 2>/dev/null)" != "$(git -C "$ROOT" rev-parse HEAD)" ]; then
    die "--no-build: the last build ($(cat "$CACHE/describe" 2>/dev/null || echo none)) is not this HEAD — build it (no --no-build)"
  fi
else
  TEST=1
  printf '\033[1;33m!!\033[0m  %s\n' "TEST release: signed by $KEY, not the release key — its installers are marked YGG_RELEASE_TEST=1 and trust" \
    "    only YGG_RELEASE_TEST_SIGNERS. Never publish it." >&2
fi
sign() { # FILE → FILE.sig: through ssh-agent when it holds the key (a passphrase-protected key), else the key file
  local pubfile
  if [ -n "${SSH_AUTH_SOCK:-}" ] && ssh-add -L 2>/dev/null | cut -d' ' -f1-2 | grep -qxF "$PUB"; then
    pubfile=$(mktemp); printf '%s release@yggdrasil\n' "$PUB" >"$pubfile"
    ssh-keygen -q -Y sign -f "$pubfile" -n yggdrasil-release "$1"; rm -f "$pubfile"
  else
    ssh-keygen -q -Y sign -f "$KEY" -n yggdrasil-release "$1"
  fi
}

# ------------------------------------------------------------------------------------- guards
# AP-21: no private key in what is built (the all-A / all-0 placeholders of the tests are not keys). Only the
# place is printed, never the line.
if [ $DIRTY = 1 ]; then GREP_IN=(--untracked); else GREP_IN=(HEAD); fi
KEYRE="private_key[[:space:]]*[:=][[:space:]]*[\"']?"
leaks=$(git -C "$ROOT" grep -nE "${KEYRE}[A-Za-z0-9+/]{40,}" "${GREP_IN[@]}" -- . 2>/dev/null |
  grep -vE "${KEYRE}(A{40,}|0{40,})=*[\"']?[[:space:]]*\$" |
  sed -nE 's/^(HEAD:)?(.*):([0-9]+):[^:]*private_key.*/\2:\3/p' || true)
[ -z "$leaks" ] || die "a private key is in the tree — remove it (and rotate it) before any release: $(echo $leaks)"
# AP-30: a real release's tag is made here, at the commit it is built from; one that points elsewhere stops it
TAG=v$VERSION
if [ $TEST = 0 ]; then
  HEAD_COMMIT=$(git -C "$ROOT" rev-parse HEAD)
  if t=$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}"); then
    [ "$t" = "$HEAD_COMMIT" ] || die "tag $TAG already points at ${t:0:12}, not at HEAD ${HEAD_COMMIT:0:12} — a tag is never moved: release another version"
  fi
  if r=$(git -C "$ROOT" ls-remote --tags origin "refs/tags/$TAG^{}" "refs/tags/$TAG" 2>/dev/null); then
    rt=$(printf '%s\n' "$r" | awk -v t="refs/tags/$TAG^{}" '$2==t {print $1}'); [ -n "$rt" ] || rt=$(printf '%s\n' "$r" | awk '{print $1; exit}')
    [ -z "$rt" ] || [ "$rt" = "$HEAD_COMMIT" ] || die "origin's tag $TAG points at ${rt:0:12}, not at HEAD ${HEAD_COMMIT:0:12} — release another version"
  else
    warn "could not ask origin about tag $TAG (offline?): checked the local tag only"
  fi
fi
make_tag() { # the real release's tag, at the commit it was built from — made once the release is signed
  [ $TEST = 0 ] || return 0
  if [ -z "$(git -C "$ROOT" tag -l "$TAG")" ]; then
    if [ -n "${rt:-}" ]; then   # origin has it (at HEAD, checked above): take that one, never a second tag object
      git -C "$ROOT" fetch -q origin "refs/tags/$TAG:refs/tags/$TAG" || die "could not fetch origin's tag $TAG"
    else
      git -C "$ROOT" tag -a "$TAG" -m "yggdrasil $VERSION" HEAD || die "could not create tag $TAG"
      say "tag $TAG made at ${HEAD_COMMIT:0:12} (local: push it with the release — git push origin $TAG)"
    fi
  fi
  [ "$(git -C "$ROOT" rev-parse "$TAG^{commit}")" = "$HEAD_COMMIT" ] || die "tag $TAG is not HEAD"
}

# ------------------------------------------------------------------------------------- sources
if [ $BUILD = 1 ]; then
  if [ $DIRTY = 0 ]; then
    [ -z "$(git -C "$ROOT" status --porcelain)" ] || die "the tree has changes: commit them (or --dirty, for a TEST release)"
    DESCRIBE=$(git -C "$ROOT" describe --tags --match 'v[0-9]*' --always)
    say "sources: HEAD ($DESCRIBE)"
    rm -rf "$SRC"; mkdir -p "$SRC"
    git -C "$ROOT" archive --format=tar HEAD | tar -xf - -C "$SRC"
  else
    DESCRIBE="$(git -C "$ROOT" describe --tags --match 'v[0-9]*' --always)-dirty"
    say "sources: the working tree as it is ($DESCRIBE)"
    rm -rf "$SRC"; mkdir -p "$SRC"
    (cd "$ROOT" && git ls-files -co --exclude-standard -z | tar --null -cf - -T -) | tar -xf - -C "$SRC"
  fi
  # every source file NOW: git archive stamps them with the commit's time, and cargo trusts mtimes — a rehearsal's
  # newer commit built in this same cache (12-14: v1.2.0's first build) made HEAD's files look older than its outputs,
  # so the trunk kept the rehearsal's embedded root.sh (another key's YGG_SIGNER). Fresh mtimes force the rebuild.
  find "$SRC" -exec touch -h -d "@$(date +%s)" {} +
  printf '%s\n' "$DESCRIBE" >"$CACHE/describe"
  # which build the cache holds: written only once the build below has succeeded (a failed one leaves none)
  rm -f "$CACHE/commit"
  if [ $DIRTY = 0 ]; then BUILD_COMMIT=$(git -C "$ROOT" rev-parse HEAD); else BUILD_COMMIT="dirty-$(date +%s)"; fi
  EPOCH=$(git -C "$ROOT" log -1 --format=%ct); printf '%s\n' "$EPOCH" >"$CACHE/epoch"
  # the brain's build stamp (root/build.rs): the copies below have no git, so it comes in by env. A
  # --dirty tree whose root part has changes is no commit's build: dev (never a clean id)
  RP=$("$ROOT/scripts/root-part-id.sh" --paths)
  # shellcheck disable=SC2086
  if [ $DIRTY = 0 ] || [ -z "$(git -C "$ROOT" status --porcelain --untracked-files=all -- $RP)" ]; then
    "$ROOT/scripts/root-part-id.sh" --env HEAD >"$CACHE/build-env"
  else
    printf 'YGG_BUILD_ID=dev\nYGG_BUILD_DESCRIBE=%s\n' "$DESCRIBE" >"$CACHE/build-env"
  fi
else
  [ -d "$SRC" ] && [ -x "$CACHE/target-bullseye/root/release/yggdrasil" ] && [ -x "$CACHE/target-bullseye/trunk/release/trunk" ] && [ -x "$CACHE/target-bullseye/trunk-root/release/trunk" ] && [ -d "$CACHE/app/standalone" ] || die "--no-build: nothing built yet"
  DESCRIBE=$(cat "$CACHE/describe"); EPOCH=$(cat "$CACHE/epoch")
  say "--no-build: the last build ($DESCRIBE); scripts and docs from the working tree"
fi

# --------------------------------------------------------------------------------- the binaries
if [ $BUILD = 1 ]; then
  # built on Debian 11 (glibc 2.31): the binaries then run on Debian 11+ / Ubuntu 20.04+ (the installers check it)
  say "rust: yggdrasil, bifrost-net (full), bifrost-net (root build) — docker rust:1-bullseye (glibc 2.31)"
  printf 'FROM rust:1-bullseye\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libopus-dev pkg-config >/dev/null && rm -rf /var/lib/apt/lists/*\n' |
    docker build -q -t ygg-release-build:bullseye - >/dev/null
  # Remove previously staged release binaries before compiling so a binary rename or partial build
  # can never silently package a stale binary from an earlier release (12-13: v1.1.9 packed v1.1.8).
  rm -f "$CACHE/target-bullseye/root/release/yggdrasil" \
        "$CACHE/target-bullseye/trunk/release/trunk" "$CACHE/target-bullseye/trunk/release/bifrost-net" \
        "$CACHE/target-bullseye/trunk-root/release/trunk" "$CACHE/target-bullseye/trunk-root/release/bifrost-net"
  docker run --rm -v "$SRC:/src" -v "$CACHE/cargo:/usr/local/cargo/registry" -v "$CACHE/target-bullseye:/target" \
    --env-file "$CACHE/build-env" ygg-release-build:bullseye bash -c "
      set -e; rc=0
      (cd /src/root && cargo build --release --locked -q --target-dir /target/root) &&
      (cd /src/trunk && cargo build --release --locked -q --target-dir /target/trunk) &&
      (cd /src/trunk && cargo build --release --locked -q --no-default-features --target-dir /target/trunk-root) || rc=\$?
      chown -R $UIDGID /target /usr/local/cargo/registry; exit \$rc" || die "cargo build failed"

  say "app: npm ci + next build (standalone) — docker node:24-bookworm"
  rm -rf "$CACHE/app"; mkdir -p "$CACHE/app"
  docker run --rm -v "$SRC:/src" -v "$CACHE/npm:/root/.npm" -v "$CACHE/app:/out" -w /src/branch \
    -e NEXT_TELEMETRY_DISABLED=1 node:24-bookworm bash -c "
      set -e; rc=0
      { npm ci --no-audit --no-fund --loglevel=error &&
        npm version --no-git-tag-version --allow-same-version '$VERSION' >/dev/null &&
        NEXT_OUTPUT=standalone npx next build >/out/build.log 2>&1 &&
        cp -a .next/standalone /out/standalone && cp -a .next/static /out/standalone/.next/static &&
        cp -a public artifacts-builtin server.mjs /out/standalone/; } || rc=\$?
      chown -R $UIDGID /src /root/.npm /out; exit \$rc" || { tail -30 "$CACHE/app/build.log" 2>/dev/null; die "app build failed"; }
  printf '%s\n' "$BUILD_COMMIT" >"$CACHE/commit"
fi
[ -s "$CACHE/commit" ] || die "--no-build: the last build did not finish — build it (no --no-build)"

# macOS arm64 (AP-32): the brain and the node's root build, compiled ON the Mac from the same sources, pulled back
# here; the signing key never leaves this machine. --no-build reuses them when they were built from this commit.
MAC=$CACHE/mac MREM=.cache/yggdrasil-release-mac
if [ $BUILD = 1 ]; then rm -rf "$MAC"; fi
# --no-build --mac-host: the Mac part alone, from the same cached sources, when it is not there for this build
if [ -n "$MAC_HOST" ] && { [ $BUILD = 1 ] || [ "$(cat "$MAC/commit" 2>/dev/null)" != "$(cat "$CACHE/commit")" ]; }; then
  rm -rf "$MAC"
  say "macOS arm64: yggdrasil + bifrost-net (full + root build), cargo on $MAC_HOST (~/$MREM)"
  [ "$(ssh -o BatchMode=yes -o ConnectTimeout=15 "$MAC_HOST" 'uname -sm')" = "Darwin arm64" ] || die "$MAC_HOST: not an Apple-silicon Mac, or ssh does not answer"
  tar -C "$SRC" -cf - root trunk frontend/trunk | ssh -o BatchMode=yes "$MAC_HOST" "rm -rf ~/$MREM/src && mkdir -p ~/$MREM/src && tar -xf - -C ~/$MREM/src" ||
    die "could not copy the sources to $MAC_HOST"
  # its own cargo home (the Mac's ~/.cargo registry is left alone); rustup's toolchain is the Mac's own
  ssh -o BatchMode=yes "$MAC_HOST" "set -e; B=\$HOME/$MREM; export $(tr '\n' ' ' <"$CACHE/build-env" 2>/dev/null) PATH=\$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin CARGO_HOME=\$B/cargo-home
    # the Mac's own stale outputs go too (the same trap as the Linux build above: only what this build makes is pulled back)
    rm -f \$B/target/root/release/yggdrasil \$B/target/trunk-root/release/trunk \$B/target/trunk-root/release/bifrost-net \$B/target/trunk/release/trunk
    # libopus: Homebrew's static archive is linked IN (a Mac root needs no Homebrew); none there → stop, never a dylib
    OP=\${YGG_MAC_OPUS_PREFIX:-/opt/homebrew}; [ -f \$OP/lib/libopus.a ] || { echo \"no \$OP/lib/libopus.a on the Mac (brew install opus)\"; exit 1; }
    (cd \$B/src/root && cargo build --release --locked -q --target-dir \$B/target/root)
    (cd \$B/src/trunk && LIBOPUS_STATIC=1 LIBOPUS_NO_PKG=1 LIBOPUS_LIB_DIR=\$OP cargo build --release --locked -q --target-dir \$B/target/trunk)
    (cd \$B/src/trunk && cargo build --release --locked -q --no-default-features --target-dir \$B/target/trunk-root)
    ! otool -L \$B/target/trunk/release/trunk | grep -q opus || { echo 'bifrost-net links a libopus dylib'; exit 1; }
    \$B/target/trunk/release/trunk 2>&1 | grep -q bridge || { echo 'bifrost-net (full) does not run on the Mac'; exit 1; }
    env -i \$B/target/root/release/yggdrasil --version | grep -q '^yggdrasil ' || { echo 'yggdrasil does not run on the Mac'; exit 1; }
    sw_vers -productVersion >\$B/macos-version; rustc --version >\$B/rustc-version" || die "the macOS build failed on $MAC_HOST"
  mkdir -p "$MAC"
  scp -q -o BatchMode=yes "$MAC_HOST:$MREM/target/root/release/yggdrasil" "$MAC/yggdrasil" &&
    scp -q -o BatchMode=yes "$MAC_HOST:$MREM/target/trunk-root/release/trunk" "$MAC/bifrost-net-root" &&
    scp -q -o BatchMode=yes "$MAC_HOST:$MREM/target/trunk/release/trunk" "$MAC/bifrost-net" &&
    scp -q -o BatchMode=yes "$MAC_HOST:$MREM/macos-version" "$MAC_HOST:$MREM/rustc-version" "$MAC/" || die "could not pull the macOS binaries back"
  for b in yggdrasil bifrost-net bifrost-net-root; do
    case $(file -b "$MAC/$b") in   # "Mach-O 64-bit executable arm64" (macOS) · "Mach-O 64-bit arm64 executable, …" (Linux)
      Mach-O\ 64-bit*arm64*) case $(file -b "$MAC/$b") in *executable*) ;; *) die "macOS $b is not an executable: $(file -b "$MAC/$b")" ;; esac ;;
      *) die "macOS $b is not a Mach-O arm64 executable: $(file -b "$MAC/$b")" ;;
    esac
  done
  cat "$CACHE/commit" >"$MAC/commit"
fi
MAC_OK=0
[ -x "$MAC/yggdrasil" ] && [ -x "$MAC/bifrost-net" ] && [ -x "$MAC/bifrost-net-root" ] && [ "$(cat "$MAC/commit" 2>/dev/null)" = "$(cat "$CACHE/commit")" ] && MAC_OK=1

# linux aarch64 (Raspberry Pi OS 64-bit, any arm64 Linux with glibc 2.31+): the same three binaries, cross-compiled from
# the same sources in docker (Debian 11 + gcc-aarch64-linux-gnu: glibc 2.31 headers). libopus: built from the opus
# crate's bundled source (cmake) and linked in statically (a Pi needs no libopus0). --no-build reuses them when they were built from this commit.
A64=$CACHE/linux-aarch64-full A64T=$CACHE/target-bullseye-arm64-full
A64_IMAGE=ygg-release-build:bullseye-arm64-full
if [ $BUILD = 1 ]; then rm -rf "$A64"; fi
if [ $ARM64 = 1 ] && [ "$(cat "$A64/commit" 2>/dev/null)" != "$(cat "$CACHE/commit")" ]; then
  [ -d "$SRC" ] || die "no sources for the linux-aarch64 build"
  say "linux aarch64: yggdrasil + bifrost-net (full + root build) — docker rust:1-bullseye + gcc-aarch64-linux-gnu"
  rm -rf "$A64"; mkdir -p "$A64" "$A64T"
  # (12-14: Debian 11's security archive no longer serves its last updates, so nothing comes from it here: the
  #  cross toolchain and cmake come from bullseye's main archive, and libopus is built from the source the opus
  #  crate bundles — no arm64 packages, no multiarch)
  printf '%s\n' 'FROM rust:1-bullseye' \
    "RUN sed -i '/debian-security/d' /etc/apt/sources.list /etc/apt/sources.list.d/* 2>/dev/null; apt-get update -qq && apt-get install -y -qq --no-install-recommends gcc-aarch64-linux-gnu g++-aarch64-linux-gnu libc6-dev-arm64-cross cmake >/dev/null && rm -rf /var/lib/apt/lists/* && rustup target add aarch64-unknown-linux-gnu" |
    docker build -q -t "$A64_IMAGE" - >/dev/null || die "could not build the aarch64 cross image"
  [ -e "$CACHE/build-env" ] || : >"$CACHE/build-env"
  rm -f "$A64T"/{root,trunk,trunk-root}/aarch64-unknown-linux-gnu/release/{yggdrasil,trunk}
  docker run --rm -v "$SRC:/src" -v "$CACHE/cargo:/usr/local/cargo/registry" -v "$A64T:/target" -v "$A64:/out" \
    --env-file "$CACHE/build-env" -e CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    -e CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc -e CXX_aarch64_unknown_linux_gnu=aarch64-linux-gnu-g++ \
    -e AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar \
    -e LIBOPUS_STATIC=1 -e LIBOPUS_NO_PKG=1 "$A64_IMAGE" bash -c "
      set -e; rc=0; t=aarch64-unknown-linux-gnu
      { (cd /src/root && cargo build --release --locked -q --target \$t --target-dir /target/root) &&
        (cd /src/trunk && cargo build --release --locked -q --target \$t --target-dir /target/trunk) &&
        (cd /src/trunk && cargo build --release --locked -q --no-default-features --target \$t --target-dir /target/trunk-root) &&
        cp /target/root/\$t/release/yggdrasil /out/yggdrasil &&
        cp /target/trunk/\$t/release/trunk /out/bifrost-net &&
        cp /target/trunk-root/\$t/release/trunk /out/bifrost-net-root &&
        aarch64-linux-gnu-strip /out/bifrost-net /out/bifrost-net-root &&
        rm -rf /out/sysroot && cp -a /usr/aarch64-linux-gnu /out/sysroot && rustc --version >/out/rustc-version; } || rc=\$?
      chown -R $UIDGID /target /out /usr/local/cargo/registry; exit \$rc" || die "the linux-aarch64 cargo build failed"
  for b in yggdrasil bifrost-net bifrost-net-root; do
    case $(file -b "$A64/$b") in
      ELF\ 64-bit*ARM\ aarch64*) ;;
      *) die "linux-aarch64 $b is not an ELF aarch64 binary: $(file -b "$A64/$b")" ;;
    esac
  done
  ! readelf -d "$A64/bifrost-net" | grep -q 'libopus' || die "linux-aarch64 bifrost-net links libopus.so (it must be static)"
  cat "$CACHE/commit" >"$A64/commit"
fi
A64_OK=0
[ $ARM64 = 1 ] && [ -x "$A64/yggdrasil" ] && [ -x "$A64/bifrost-net" ] && [ -x "$A64/bifrost-net-root" ] && [ "$(cat "$A64/commit" 2>/dev/null)" = "$(cat "$CACHE/commit")" ] && A64_OK=1

# node: the newest 24.x (or NODE_VERSION), checked against nodejs.org's SHASUMS256.txt
NODE_VERSION=${NODE_VERSION:-$(curl -fsSL https://nodejs.org/dist/index.json | python3 -c \
  'import json,sys; print(next(r["version"] for r in json.load(sys.stdin) if r["version"].startswith("v24.")))')}
NODE_VERSION=v${NODE_VERSION#v}
NTAR=node-$NODE_VERSION-linux-x64.tar.xz
if [ ! -s "$CACHE/dl/$NTAR.ok" ]; then
  say "node $NODE_VERSION from nodejs.org (sha256 against SHASUMS256.txt)"
  curl -fsSL -o "$CACHE/dl/node-SHASUMS256-$NODE_VERSION.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
  curl -fsSL -o "$CACHE/dl/$NTAR" "https://nodejs.org/dist/$NODE_VERSION/$NTAR"
  want=$(grep "  $NTAR\$" "$CACHE/dl/node-SHASUMS256-$NODE_VERSION.txt" | cut -c1-64)
  [ -n "$want" ] && [ "$(sha256sum <"$CACHE/dl/$NTAR" | cut -c1-64)" = "$want" ] || die "$NTAR does not match nodejs.org's SHASUMS256.txt"
  echo "$want" >"$CACHE/dl/$NTAR.ok"
fi
# livekit-server: the version install.sh pins, checked against the release's checksums.txt
# shellcheck disable=SC2016  # the ${…} is install.sh's text, matched literally
LIVEKIT_VERSION=${LIVEKIT_VERSION:-$(sed -n 's/^LIVEKIT_VERSION=\${LIVEKIT_VERSION:-\(.*\)}$/\1/p' "$ROOT/root/install/install.sh")}
[ -n "$LIVEKIT_VERSION" ] || die "no LIVEKIT_VERSION in root/install/install.sh"
LTGZ=livekit_${LIVEKIT_VERSION}_linux_amd64.tar.gz
if [ ! -s "$CACHE/dl/$LTGZ.ok" ]; then
  say "livekit-server $LIVEKIT_VERSION from github.com/livekit/livekit (sha256 against checksums.txt)"
  LREL=https://github.com/livekit/livekit/releases/download/v$LIVEKIT_VERSION
  curl -fsSL -o "$CACHE/dl/livekit-checksums-$LIVEKIT_VERSION.txt" "$LREL/checksums.txt"
  curl -fsSL -o "$CACHE/dl/$LTGZ" "$LREL/$LTGZ"
  want=$(grep " $LTGZ\$" "$CACHE/dl/livekit-checksums-$LIVEKIT_VERSION.txt" | cut -c1-64)
  [ -n "$want" ] && [ "$(sha256sum <"$CACHE/dl/$LTGZ" | cut -c1-64)" = "$want" ] || die "$LTGZ does not match its checksums.txt"
  echo "$want" >"$CACHE/dl/$LTGZ.ok"
fi

# the same two, for the arm64 platforms (nodejs.org / livekit's own sha256 lists)
fetch_node() { # PLAT (linux-arm64 | darwin-arm64) → $CACHE/dl/node-$NODE_VERSION-PLAT.tar.xz, sha256-checked
  local f=node-$NODE_VERSION-$1.tar.xz want
  [ -s "$CACHE/dl/$f.ok" ] && return 0
  [ -s "$CACHE/dl/node-SHASUMS256-$NODE_VERSION.txt" ] || curl -fsSL -o "$CACHE/dl/node-SHASUMS256-$NODE_VERSION.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
  curl -fsSL -o "$CACHE/dl/$f" "https://nodejs.org/dist/$NODE_VERSION/$f" || die "could not download $f"
  want=$(grep "  $f\$" "$CACHE/dl/node-SHASUMS256-$NODE_VERSION.txt" | cut -c1-64)
  [ -n "$want" ] && [ "$(sha256sum <"$CACHE/dl/$f" | cut -c1-64)" = "$want" ] || die "$f does not match nodejs.org's SHASUMS256.txt"
  echo "$want" >"$CACHE/dl/$f.ok"
}
fetch_livekit() { # PLAT (linux_arm64 | darwin_arm64) → $CACHE/dl/livekit_V_PLAT.tar.gz, sha256-checked
  # (livekit publishes no build for every platform — 1.13.7 has no darwin one: then that archive has no
  #  livekit-server, and root.sh says so if voice is ever asked for there)
  local f=livekit_${LIVEKIT_VERSION}_$1.tar.gz want
  [ -s "$CACHE/dl/$f.ok" ] && return 0
  [ -s "$CACHE/dl/livekit-checksums-$LIVEKIT_VERSION.txt" ] || curl -fsSL -o "$CACHE/dl/livekit-checksums-$LIVEKIT_VERSION.txt" "https://github.com/livekit/livekit/releases/download/v$LIVEKIT_VERSION/checksums.txt"
  grep -q " $f\$" "$CACHE/dl/livekit-checksums-$LIVEKIT_VERSION.txt" || { warn "livekit $LIVEKIT_VERSION has no $1 build: that archive carries no livekit-server"; return 0; }
  curl -fsSL -o "$CACHE/dl/$f" "https://github.com/livekit/livekit/releases/download/v$LIVEKIT_VERSION/$f" || die "could not download $f"
  want=$(grep " $f\$" "$CACHE/dl/livekit-checksums-$LIVEKIT_VERSION.txt" | cut -c1-64)
  [ -n "$want" ] && [ "$(sha256sum <"$CACHE/dl/$f" | cut -c1-64)" = "$want" ] || die "$f does not match its checksums.txt"
  echo "$want" >"$CACHE/dl/$f.ok"
}
[ $MAC_OK = 1 ] && { fetch_node darwin-arm64; fetch_livekit darwin_arm64; }
[ $A64_OK = 1 ] && { fetch_node linux-arm64; fetch_livekit linux_arm64; }

# ------------------------------------------------------------------------------------- the stage
stamp() { # FILE — this release's version into an installer (YGG_RELEASE='' → YGG_RELEASE='VERSION'); a test release
  #          is marked too (YGG_RELEASE_TEST='' → '1': only then does it trust YGG_RELEASE_TEST_SIGNERS)
  sed -i "s/^YGG_RELEASE=''/YGG_RELEASE='$VERSION'/" "$1"
  grep -q "^YGG_RELEASE='$VERSION'" "$1" || die "could not stamp the version into $1"
  grep -q "^YGG_RELEASE_TEST=''" "$1" || die "$1 has no YGG_RELEASE_TEST line"
  if [ $TEST = 1 ]; then sed -i "s/^YGG_RELEASE_TEST=''/YGG_RELEASE_TEST='1'/" "$1"; fi
}
say "stage $STAGE"
rm -rf "$STAGE"; mkdir -p "$STAGE"/{bin,branch,edge,root/install,trunk/install,trunk/deploy,trunk/scripts}
T=$CACHE/target-bullseye
install -m 755 "$T/root/release/yggdrasil" "$STAGE/bin/yggdrasil"
install -m 755 "$T/trunk/release/trunk" "$STAGE/bin/bifrost-net"
install -m 755 "$T/trunk-root/release/trunk" "$STAGE/bin/bifrost-net-root"
tar -xJf "$CACHE/dl/$NTAR" -C "$TMPDIR" "node-$NODE_VERSION-linux-x64/bin/node" "node-$NODE_VERSION-linux-x64/LICENSE"
install -m 755 "$TMPDIR/node-$NODE_VERSION-linux-x64/bin/node" "$STAGE/bin/node"
install -m 644 "$TMPDIR/node-$NODE_VERSION-linux-x64/LICENSE" "$STAGE/bin/node.LICENSE"
rm -rf "$TMPDIR/node-$NODE_VERSION-linux-x64"
tar -xzf "$CACHE/dl/$LTGZ" -C "$STAGE/bin" livekit-server && chmod 755 "$STAGE/bin/livekit-server"
cp -a "$CACHE/app/standalone/." "$STAGE/branch/"
rm -f "$STAGE/branch/server.js"   # Next's own entry: ours is server.mjs (peer-stamped, see its header)
# the voice agent's source + lock (its venv is made at install time, as before)
(cd "$SRC/branch/voice" && find . -path ./.venv -prune -o -name __pycache__ -prune -o -path ./tests -prune -o -type f -print0 |
  tar --null -cf - -T -) | tar -xf - -C "$STAGE/branch" --one-top-level=voice
for f in voice_server.py get_models.sh requirements.txt; do install -m 644 "$SRC/edge/$f" "$STAGE/edge/$f"; done
chmod 755 "$STAGE/edge/get_models.sh"
# installers and scripts: from the working tree (--no-build re-stages edited scripts), same as HEAD otherwise
for f in "$ROOT"/root/install/*; do
  [ -f "$f" ] || continue
  case $(basename "$f") in join-test.*|rootjoin-v1-test.py|PKGBUILD) continue ;; esac
  install -m "$( [ -x "$f" ] && echo 755 || echo 644 )" "$f" "$STAGE/root/install/"
done
mkdir -p "$STAGE/root/extensions/librarian" "$STAGE/root/cc-live"
install -m 755 "$ROOT/root/extensions/librarian/librarian.py" "$STAGE/root/extensions/librarian/librarian.py"
install -m 755 "$ROOT/root/cc-live/cc_live.py" "$STAGE/root/cc-live/cc_live.py"
for f in harness_agy.py harness_opencode.py transcript.py vt.py; do
  [ -f "$ROOT/root/cc-live/$f" ] && install -m 644 "$ROOT/root/cc-live/$f" "$STAGE/root/cc-live/$f"
done
install -m 755 "$ROOT/trunk/install/trunk.sh" "$STAGE/trunk/install/trunk.sh"
install -m 755 "$ROOT/trunk/deploy/sni-443.py" "$STAGE/trunk/deploy/sni-443.py"
install -m 755 "$ROOT/trunk/scripts/root-dial.py" "$STAGE/trunk/scripts/root-dial.py"
install -m 644 "$ROOT/LICENSE" "$ROOT/RELEASE-KEY.pub" "$ROOT/allowed_signers" "$STAGE/"
for f in "${INSTALLERS[@]}"; do stamp "$STAGE/$f"; done
cat >"$STAGE/RELEASE" <<EOF
yggdrasil $VERSION
source $DESCRIBE (commit $(cat "$CACHE/commit"))
node $NODE_VERSION (nodejs.org, sha256 checked)
livekit-server $LIVEKIT_VERSION (github.com/livekit/livekit, sha256 checked)
built rust:1-bullseye (glibc 2.31: Debian 11+, Ubuntu 20.04+) · node:24-bookworm (Next standalone)
EOF
# what runs must run: the binaries start, node runs the app's server module far enough to load Next
# (RN 12-06: never in the caller's env — from a session's shell that env named the live brain's data
# folder, and a brain before `--version` existed booted on it; env -i keeps any binary off it)
env -i "$STAGE/bin/yggdrasil" --version | grep -q '^yggdrasil ' || die "bin/yggdrasil does not run (--version)"
"$STAGE/bin/node" --version | grep -q "^$NODE_VERSION\$" || die "bin/node is not $NODE_VERSION"
"$STAGE/bin/livekit-server" --version | grep -q "$LIVEKIT_VERSION" || die "bin/livekit-server is not $LIVEKIT_VERSION"
[ -f "$STAGE/branch/.next/BUILD_ID" ] && [ -d "$STAGE/branch/node_modules/next" ] || die "the app build is incomplete"
# nothing in the release may need a newer glibc than the installers promise (MIN_GLIBC: Debian 11, Ubuntu 20.04)
MIN_GLIBC=$(sed -n 's/^MIN_GLIBC=\([0-9.]*\).*/\1/p' "$ROOT/root/install/install.sh")
if command -v objdump >/dev/null; then
  while IFS= read -r -d '' f; do
    g=$(objdump -T "$f" 2>/dev/null | grep -o 'GLIBC_[0-9.]*' | sed 's/GLIBC_//' | sort -Vu | tail -1 || true)
    [ -z "$g" ] || [ "$(printf '%s\n%s\n' "$g" "$MIN_GLIBC" | sort -V | tail -1)" = "$MIN_GLIBC" ] ||
      die "${f#"$STAGE"/} needs glibc $g, newer than the $MIN_GLIBC the installers promise"
  done < <(find "$STAGE/bin" "$STAGE/branch/node_modules" -type f \( -perm -u+x -o -name '*.node' -o -name '*.so*' \) -print0)
else
  printf '\033[1;33m!!\033[0m  %s\n' "no objdump here: the glibc needs of the binaries are not checked (binutils)" >&2
fi
for f in root/install/install.sh root/install/join.sh root/install/root.sh trunk/install/trunk.sh root/install/pair.sh; do bash -n "$STAGE/$f" || die "$f: syntax"; done
python3 -c "import ast,sys; ast.parse(open(sys.argv[1]).read())" "$STAGE/root/install/rootjoin.py" || die "rootjoin.py: syntax"
python3 -c "import ast,sys; ast.parse(open(sys.argv[1]).read())" "$STAGE/root/install/rootjoin-v1.py" || die "rootjoin-v1.py: syntax"

# the arm64 stages: the linux-x86_64 stage (app, voice sources, installers, scripts: all portable) with the platform's
# own bin/ — the same layout, so root.sh installs a Pi or a Mac exactly as it installs a PC
plat_stage() { # DIR BINS NODEPLAT LKPLAT BUILT-LINE
  local d=$1 bins=$2 np=$3 lp=$4 built=$5 nd
  rm -rf "$(dirname "$d")"; mkdir -p "$(dirname "$d")"
  cp -a "$STAGE" "$d"
  rm -f "$d/bin/yggdrasil" "$d/bin/bifrost-net" "$d/bin/bifrost-net-root" "$d/bin/node" "$d/bin/node.LICENSE" "$d/bin/livekit-server"
  install -m 755 "$bins/yggdrasil" "$d/bin/yggdrasil"
  install -m 755 "$bins/bifrost-net" "$d/bin/bifrost-net"
  install -m 755 "$bins/bifrost-net-root" "$d/bin/bifrost-net-root"
  nd=node-$NODE_VERSION-$np
  tar -xJf "$CACHE/dl/$nd.tar.xz" -C "$TMPDIR" "$nd/bin/node" "$nd/LICENSE"
  install -m 755 "$TMPDIR/$nd/bin/node" "$d/bin/node"
  install -m 644 "$TMPDIR/$nd/LICENSE" "$d/bin/node.LICENSE"
  rm -rf "${TMPDIR:?}/$nd"
  local lk="livekit-server $LIVEKIT_VERSION $lp (github.com/livekit/livekit, sha256 checked)"
  if [ -s "$CACHE/dl/livekit_${LIVEKIT_VERSION}_$lp.tar.gz.ok" ]; then
    tar -xzf "$CACHE/dl/livekit_${LIVEKIT_VERSION}_$lp.tar.gz" -C "$d/bin" livekit-server && chmod 755 "$d/bin/livekit-server"
  else lk="livekit-server: none (livekit $LIVEKIT_VERSION publishes no $lp build)"; fi
  cat >"$d/RELEASE" <<EOF
yggdrasil $VERSION
source $DESCRIBE (commit $(cat "$CACHE/commit"))
node $NODE_VERSION $np (nodejs.org, sha256 checked)
$lk
built $built · node:24-bookworm (Next standalone, no native modules)
EOF
}
MSTAGE=$CACHE/stage-macos/yggdrasil-$VERSION
rm -rf "$CACHE/stage-macos"
if [ $MAC_OK = 1 ]; then
  say "stage $MSTAGE (macOS arm64)"
  plat_stage "$MSTAGE" "$MAC" darwin-arm64 darwin_arm64 \
    "on macOS $(cat "$MAC/macos-version") arm64 with $(cat "$MAC/rustc-version") (libopus static)"
fi
ASTAGE=$CACHE/stage-linux-aarch64/yggdrasil-$VERSION
rm -rf "$CACHE/stage-linux-aarch64"
if [ $A64_OK = 1 ]; then
  say "stage $ASTAGE (linux aarch64)"
  plat_stage "$ASTAGE" "$A64" linux-arm64 linux_arm64 \
    "cross-compiled aarch64-unknown-linux-gnu on rust:1-bullseye (glibc 2.31: Debian 11+ / Raspberry Pi OS 64-bit) with $(cat "$A64/rustc-version") (libopus static)"
  # nothing may need a newer glibc than the installers promise (readelf: any architecture)
  while IFS= read -r -d '' f; do
    g=$(readelf --version-info "$f" 2>/dev/null | grep -o 'GLIBC_[0-9.]*' | sed 's/GLIBC_//' | sort -Vu | tail -1 || true)
    [ -z "$g" ] || [ "$(printf '%s\n%s\n' "$g" "$MIN_GLIBC" | sort -V | tail -1)" = "$MIN_GLIBC" ] ||
      die "linux-aarch64 ${f#"$ASTAGE"/} needs glibc $g, newer than the $MIN_GLIBC the installers promise"
  done < <(find "$ASTAGE/bin" -type f -perm -u+x -print0)
  # smoke: the binaries RUN (arm64 under qemu-user). Never the live environment: env -i, a scratch dir, a free port.
  if command -v qemu-aarch64-static >/dev/null; then
    Q=(env -i PATH=/usr/bin:/bin qemu-aarch64-static -L "$A64/sysroot")
    out=$("${Q[@]}" "$ASTAGE/bin/bifrost-net" 2>&1 || true)
    case $out in *bridge*) ;; *) die "linux-aarch64 bifrost-net did not run under qemu: ${out:0:200}" ;; esac
    "${Q[@]}" "$ASTAGE/bin/yggdrasil" --version | grep -q '^yggdrasil ' || die "linux-aarch64 yggdrasil did not run under qemu (--version)"
    "${Q[@]}" "$ASTAGE/bin/node" --version | grep -q "^$NODE_VERSION\$" || die "linux-aarch64 node did not run under qemu"
    say "linux-aarch64 smoke under qemu: bifrost-net · yggdrasil --version · node $NODE_VERSION"
  else
    warn "no qemu-aarch64-static here: the linux-aarch64 binaries are not smoke-run (pacman -S qemu-user-static)"
  fi
fi

# what the trunk serves must be what ships: every full bifrost-net embeds root/install/root.sh (GET /install/root.sh),
# so each must hold THIS tree's YGG_SIGNER line verbatim — a stale embed (12-14, above) is refused before signing
SIGNER_LINE=$(grep -m1 '^YGG_SIGNER=' "$SRC/root/install/root.sh") || die "no YGG_SIGNER line in the sources' root.sh"
for b in "$STAGE/bin/bifrost-net" "$MSTAGE/bin/bifrost-net" "$ASTAGE/bin/bifrost-net"; do
  [ -f "$b" ] || continue
  grep -aqF "$SIGNER_LINE" "$b" || die "${b#"$CACHE"/} does not embed this tree's root.sh (YGG_SIGNER differs): a stale build — nothing is signed"
done
say "every bifrost-net embeds this tree's root.sh (its YGG_SIGNER line)"

# ------------------------------------------------------------------------------- dist/VERSION
say "dist $OUT"
rm -rf "$OUT"; mkdir -p "$OUT"
TGZ=yggdrasil-$VERSION-linux-x86_64.tar.gz
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$EPOCH" -C "$(dirname "$STAGE")" -cf - "yggdrasil-$VERSION" |
  gzip -n -6 >"$OUT/$TGZ"
install -m 755 "$STAGE/root/install/install.sh" "$OUT/install.sh"
install -m 755 "$STAGE/root/install/join.sh" "$OUT/join.sh"
install -m 755 "$STAGE/root/install/root.sh" "$OUT/root.sh"
install -m 755 "$STAGE/trunk/install/trunk.sh" "$OUT/trunk.sh"
install -m 755 "$STAGE/bin/bifrost-net" "$OUT/bifrost-net-$VERSION-linux-x86_64"
install -m 755 "$STAGE/bin/bifrost-net-root" "$OUT/bifrost-net-root-$VERSION-linux-x86_64"
install -m 644 "$STAGE/trunk/deploy/sni-443.py" "$OUT/sni-443.py"
if [ $MAC_OK = 1 ]; then
  tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$EPOCH" -C "$(dirname "$MSTAGE")" -cf - "yggdrasil-$VERSION" |
    gzip -n -6 >"$OUT/yggdrasil-$VERSION-macos-aarch64.tar.gz"
else
  warn "no macOS asset in this release (build it with --mac-host <ssh host of an Apple-silicon Mac>)"
fi
if [ $A64_OK = 1 ]; then
  tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$EPOCH" -C "$(dirname "$ASTAGE")" -cf - "yggdrasil-$VERSION" |
    gzip -n -6 >"$OUT/yggdrasil-$VERSION-linux-aarch64.tar.gz"
else
  warn "no linux-aarch64 asset in this release (--no-arm64, or no build from this commit)"
fi
# Windows: the installer embeds this release's stamped join.sh, so it is built here, before SHA256SUMS is signed
if [ -x "$ROOT/scripts/build-win.sh" ]; then
  "$ROOT/scripts/build-win.sh" "$VERSION" "$STAGE/root/install/root.sh" "$OUT" || die "the Windows installer did not build"
  [ -s "$OUT/Veraldar-Setup-$VERSION.exe" ] || die "scripts/build-win.sh made no $OUT/Veraldar-Setup-$VERSION.exe"
else
  warn "no Windows installer in this release (scripts/build-win.sh is missing)"
fi
# the gate that would have caught v1.1.9 (12-12: it packaged v1.1.8's trunk binary from a stale cache): a real release's trunk
# binaries must differ from the previous release's while the trunk's sources changed (scripts/release-gate.sh)
if [ $TEST = 0 ]; then "$ROOT/scripts/release-gate.sh" binaries "$VERSION" "$OUT" || die "the trunk binary gate refused v$VERSION (above): nothing is signed"; fi
(cd "$OUT" && sha256sum -- * | LC_ALL=C sort -k2 >SHA256SUMS)
sign "$OUT/SHA256SUMS"   # → SHA256SUMS.sig
VERIFY_SIGNERS=$ROOT/allowed_signers
if [ $TEST = 1 ]; then VERIFY_SIGNERS=$(mktemp); printf '%s\n' "$SIGNER" >"$VERIFY_SIGNERS"; fi
ssh-keygen -Y verify -f "$VERIFY_SIGNERS" -I release@yggdrasil -n yggdrasil-release -s "$OUT/SHA256SUMS.sig" \
  <"$OUT/SHA256SUMS" >/dev/null || die "the fresh signature does not verify (signer: $SIGNER)"
(cd "$OUT" && sha256sum -c --quiet SHA256SUMS) || die "SHA256SUMS does not match dist"
make_tag
echo
(cd "$OUT" && for f in *; do printf '    %8s  %s\n' "$(du -k "$f" | cut -f1)K" "$f"; done)
# the lay guides name the release in their download lines: say so when they name another one
for d in docs/own-trunk.md root/install/README.md; do
  other=$(grep -o 'releases/download/v[0-9][0-9A-Za-z.+-]*/' "$ROOT/$d" | grep -v "/v$VERSION/" | sort -u | tr '\n' ' ' || true)
  [ -z "$other" ] || printf '\033[1;33m!!\033[0m  %s still downloads from %s— point it at v%s before publishing\n' "$d" "$other" "$VERSION"
done
if [ $TEST = 1 ]; then
  printf '\n  dist/%s is a TEST release, signed by %s (a throwaway key). NEVER publish it.\n' "$VERSION" "$KEY"
  printf '  Walk it: sim/onboarding-walk.sh --dist dist/%s --dist-key %s\n' "$VERSION" "$KEY"
  exit 0
fi
# the v0.9.0 tag predates its own release (AP-30): the notes of the next release say so
NOTE="Tag v0.9.0 predates the v0.9.0 release: its assets were built from 0c4ede5c, not from the commit the tag names."
cat <<EOF

  dist/$VERSION is signed (SHA256SUMS.sig, key $(ssh-keygen -lf "$KEY" | awk '{print $2}')).
  Tag:     $TAG at $(git -C "$ROOT" rev-parse --short=12 "$TAG^{commit}") (local) — push it before the release: git push origin $TAG
  Next, in this order (nothing else uploads a release):
    1. walk these very files:  sim/onboarding-walk.sh --dist dist/$VERSION        (writes dist/$VERSION/walk-result.json)
    1b. the simulator walks them too: in the simulator's checkout (on its main),  scripts/sim-gate.sh $ROOT/dist/$VERSION
                               (writes sim-result.json + sim-suite.json, ~45 min; publish.sh needs both gates)
    2. publish:                scripts/publish.sh $VERSION --dry-run, then scripts/publish.sh $VERSION
                               (refuses without a green walk; draft → downloaded back and checked → Latest)
    3. upgrade the door's trunk (ljoolq), then prove the promised change is what the owner SEES — the release is not done before:
                               scripts/release-gate.sh door --url https://ljoolq.veraldar.org/login --absent '<what was removed>' --present '<what stays>'
                               (no flags: the passkey must be gone and the sign-in page still there)
$( [ "$VERSION" = 0.9.1 ] && printf '  Notes:   add the line: %s' "$NOTE")
  Check one:  ssh-keygen -Y verify -f allowed_signers -I release@yggdrasil -n yggdrasil-release \\
                -s SHA256SUMS.sig < SHA256SUMS && sha256sum -c SHA256SUMS
EOF
