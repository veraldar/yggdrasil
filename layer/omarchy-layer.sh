#!/usr/bin/env bash
# omarchy-layer.sh — your Yggdrasil roots on the Omarchy desktop (read-only).
#
#   bash omarchy-layer.sh              install; run again to repair, run a newer one to update
#   bash omarchy-layer.sh rollback     back to the release installed before
#   bash omarchy-layer.sh uninstall    the desktop as it was
#
# Options of install (all optional, the root on this computer is found by itself):
#   --brain URL   the root's brain here           --app URL    the root's app here
#   --door URL    the address links open          --page URL   the address of the layer's page
#   --brand DIR   another mark for the bar        --no-panel   no bar widget
#
# The script is small: it downloads the package of its own version, checks it — SHA256SUMS must be signed
# by the yggdrasil release key below (never fetched), the package must match SHA256SUMS — and only then
# unpacks and installs it. It needs Omarchy 4 or newer, and curl, ssh-keygen, sha256sum, tar, python3.
set -euo pipefail

# layer/package.sh stamps the version this file belongs to ('' = a source checkout).
LAYER_RELEASE=''
LAYER_TEST=''
YGG_SIGNER='release@yggdrasil namespaces="yggdrasil-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJyKwTSmRf3Cy1cHpzKHl3teRvCQtgK8/dcFRvlNCDJg'

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mxx\033[0m  %s\n' "$1" >&2; exit "${2:-1}"; }
fetch() { curl -fsSL --retry 3 --proto '=https,http' -o "$2" "$1"; }

main() {
  local command=install root='' a prev=''
  case ${1:-} in install|rollback|uninstall) command=$1; shift ;; esac
  for a in "$@"; do
    case $a in
      -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; return 0 ;;
      --root=*) root=${a#--root=} ;;
    esac
    [ "$prev" = --root ] && root=$a
    prev=$a
  done
  # a test release (signed by a throwaway key) is stamped LAYER_TEST=1: only it, or a checkout, takes other signers
  if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ] && [ -n "$LAYER_RELEASE" ] && [ "$LAYER_TEST" != 1 ]; then
    die "YGG_RELEASE_TEST_SIGNERS is set, but this is a real release's script: it trusts only the yggdrasil release key. Unset it." 64
  fi
  [ "$(id -u)" != 0 ] || die "do not run this as root: it installs into your own desktop, as your own user. Nothing was changed."

  export YGG_LAYER_PROG="bash omarchy-layer.sh"
  local data=${XDG_DATA_HOME:-$HOME/.local/share} state=${XDG_STATE_HOME:-$HOME/.local/state}
  [ -z "$root" ] || { data=$root/.local/share; state=$root/.local/state; }
  local tool installed
  if [ "$command" != install ]; then   # what was kept at the install does it: no download, works offline
    # the kept copy is the newest installed, and stays when the root's own --uninstall took the releases
    for installed in "$state/yggdrasil/layer-install/program/install.sh" "$data/yggdrasil/layer/current/install.sh"; do
      [ ! -f "$installed" ] || exec sh "$installed" "$command" "$@"
    done
    # a record with no program left beside it is undone by this release's own, downloaded below
    [ -f "$state/yggdrasil/layer-install/installed.json" ] && [ -n "$LAYER_RELEASE" ] ||
      die "the layer is not installed here. Nothing was changed."
  else
    for tool in omarchy-shell omarchy-plugin-validate; do
      command -v "$tool" >/dev/null ||
        die "this needs Omarchy with its shell (Omarchy 4 or newer); $tool was not found. Nothing was changed."
    done
  fi
  for tool in curl ssh-keygen sha256sum tar python3; do
    command -v "$tool" >/dev/null || die "$tool is needed and was not found. Nothing was changed."
  done

  if [ -z "$LAYER_RELEASE" ]; then   # a source checkout: the installer is beside this file
    local here
    here=$(dirname "$(readlink -f "$0")")
    [ -f "$here/install.sh" ] || die "this copy of omarchy-layer.sh belongs to no release: download it from the releases page"
    exec sh "$here/install.sh" "$command" "$@"
  fi

  local base=${YGG_LAYER_RELEASES:-https://github.com/veraldar/yggdrasil/releases/download/omarchy-layer-v$LAYER_RELEASE}
  local package=omarchy-layer-$LAYER_RELEASE.tar.gz want
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  say "release: $base/SHA256SUMS (+ its signature)"
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || die "cannot download $base/SHA256SUMS. Nothing was changed."
  fetch "$base/SHA256SUMS.sig" "$tmp/SHA256SUMS.sig" || die "the release has no signature (SHA256SUMS.sig): refusing it. Nothing was changed."
  printf '%s\n' "$YGG_SIGNER" >"$tmp/allowed_signers"
  if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ]; then
    echo "!!  TEST ONLY: trusting the signers in $YGG_RELEASE_TEST_SIGNERS, not the built-in key" >&2
    cat "$YGG_RELEASE_TEST_SIGNERS" >"$tmp/allowed_signers"
  fi
  ssh-keygen -Y verify -f "$tmp/allowed_signers" -I release@yggdrasil -n yggdrasil-release -s "$tmp/SHA256SUMS.sig" \
    <"$tmp/SHA256SUMS" >/dev/null 2>&1 ||
    die "SHA256SUMS is NOT signed by the yggdrasil release key: refusing it. Nothing was changed."
  say "release: signature OK"

  sum_of() { sed -n "s/^\([0-9a-f]\{64\}\)  $1\$/\1/p" "$tmp/SHA256SUMS" | head -1; }
  matches() { [ "$(sha256sum <"$2" | cut -c1-64)" = "$(sum_of "$1")" ]; }
  # this very script, when it was run from a file: the one the release signed
  if [ -f "$0" ] && grep -q "^LAYER_RELEASE='$LAYER_RELEASE'\$" "$0"; then
    matches omarchy-layer.sh "$0" || die "this omarchy-layer.sh is not the one release $LAYER_RELEASE signed: download it again. Nothing was changed."
  fi
  want=$(sum_of "$package")
  [ -n "$want" ] || die "the release has no $package. Nothing was changed."
  say "release: $base/$package"
  fetch "$base/$package" "$tmp/$package" || die "cannot download $base/$package. Nothing was changed."
  matches "$package" "$tmp/$package" || die "$package does not match SHA256SUMS: refusing to install it. Nothing was changed."
  mkdir "$tmp/unpacked"
  tar -xzf "$tmp/$package" -C "$tmp/unpacked" --no-same-owner || die "could not unpack $package. Nothing was changed."
  local top=$tmp/unpacked/omarchy-layer-$LAYER_RELEASE
  [ "$(cat "$top/VERSION" 2>/dev/null)" = "$LAYER_RELEASE" ] || die "$package holds another release than $LAYER_RELEASE. Nothing was changed."
  sh "$top/install.sh" "$command" "$@"
}

# all of it is read before any of it runs: the braces keep a script cut off anywhere from running a
# shorter command than was meant (`main` without its words would install)
{ main "$@"; exit; }
