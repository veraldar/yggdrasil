#!/usr/bin/env bash
# run-package.sh [REF]   the real package on the clean machine: take REF (default origin/layer-public, fetched
# now), build its package with its own layer/package.sh, sign it with a throwaway key, make the machine if it is
# not there, and walk the package through it as a stranger would (omarchy-layer.sh from a local address).
# A second package, one version higher, is built for the update step.
# Exit 3: REF is not there or does not build: nothing was walked (the machine is still made, for the next run).
# Heavy: run it through scripts/heavy.sh.
set -uo pipefail
here=$(dirname "$(readlink -f "$0")")
cache=${LAYER_CLEAN_CACHE:-$HOME/.cache/layer-clean}
ref=${1:-origin/layer-public}
export PYTHONDONTWRITEBYTECODE=1
src=$cache/src pkg=$cache/pkg
results=$cache/results/package-$(date +%Y%m%d-%H%M%S)
# No machine from the time written in $cache/no-vm-from (as `date -d` reads it), when that file is there: too late
# to be done before it = nothing runs and the lock goes straight back (exit 5); a run still going stops 5 min before.
from=''
if [ -s "$cache/no-vm-from" ]; then
  from=$(date -d "$(cat "$cache/no-vm-from")" +%s) || exit 1
  need=5400; [ -e "$cache/img/rooted.qcow2" ] || need=7200  # the machine has still to be made
  if [ $((from - $(date +%s))) -lt "$need" ]; then
    echo "== TOO LATE at $(date '+%F %H:%M'): no machine from $(cat "$cache/no-vm-from") and this run may take $((need / 60)) min. Nothing run: queue it again after the word."
    exit 5
  fi
fi
capped() {
  [ -n "$from" ] || { "$@"; return; }
  local left=$((from - 300 - $(date +%s)))
  timeout -s INT -k 60 "$((left > 1 ? left : 1))" "$@"
}
trap 'docker ps -aq --filter label=layer-clean=1 | xargs -r docker rm -f >/dev/null' EXIT

make_packages() {
  git -C "$here" fetch -q origin || echo "== the fetch failed: using what is here"
  sha=$(git -C "$here" rev-parse --verify -q "$ref^{commit}") || { echo "== NO SUCH REF: $ref"; return 1; }
  echo "== the package: $ref = $(git -C "$here" log -1 --format='%h %s' "$sha")"
  rm -rf "$src" "$pkg" && mkdir -p "$pkg" || return 1
  git clone -q --shared --no-checkout "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)" "$src" &&
    git -C "$src" sparse-checkout set layer docs/brand branch/components &&
    git -C "$src" checkout -q --detach "$sha" || return 1
  "$src/layer/package.sh" --test --out "$pkg/now" || return 1
  init=$src/layer/service/ygglayer/__init__.py
  version=$(sed -n 's/^VERSION = "\(.*\)"$/\1/p' "$init")
  sed -i "s/^VERSION = \".*\"\$/VERSION = \"$version.1\"/" "$init"
  git -C "$src" -c user.name=test -c user.email=test@example.invalid commit -qam 'test: a newer version for the update step' &&
    "$src/layer/package.sh" --test --out "$pkg/next" || return 1
  # a key made here and thrown away: the release key is never read
  ssh-keygen -q -t ed25519 -N '' -C throwaway -f "$pkg/key" || return 1
  for d in "$pkg/now" "$pkg/next"; do
    ssh-keygen -Y sign -f "$pkg/key" -n yggdrasil-release "$d/SHA256SUMS" 2>/dev/null || return 1
    printf 'release@yggdrasil namespaces="yggdrasil-release" %s\n' "$(cut -d' ' -f1,2 "$pkg/key.pub")" >"$d/signers"
    ssh-keygen -Y verify -f "$d/signers" -I release@yggdrasil -n yggdrasil-release -s "$d/SHA256SUMS.sig" <"$d/SHA256SUMS" || return 1
  done
  rm -f "$pkg/key" "$pkg/key.pub"
}

packaged=0
make_packages || packaged=$?
[ "${PACKAGE_ONLY:-}" = 1 ] && exit $((packaged ? 3 : 0))

echo "== the machine $(date)"
capped python3 "$here/build.py" || { echo "== the machine could not be made (124 = stopped for the time)"; exit 1; }
if [ "$packaged" != 0 ]; then
  echo "== $ref does not build: nothing walked"; exit 3
fi
echo "== the walk $(date), results in $results"
capped python3 "$here/walk.py" "$pkg/now" --update "$pkg/next" --out "$results" \
  --env 'YGG_LAYER_RELEASES={url}' --env 'YGG_RELEASE_TEST_SIGNERS={dir}/signers' \
  --note "Package built from $ref at $(git -C "$here" rev-parse --short "$sha") with its layer/package.sh --test, signed with a throwaway key." \
  --note "Not as a stranger: the package is downloaded from a local address (YGG_LAYER_RELEASES) and the script, stamped as a test release, is told to trust the throwaway key (YGG_RELEASE_TEST_SIGNERS). The public release does not exist yet." \
  --note "Not as a stranger: the root is the public v1.2.2, whose install.sh fails on a fresh computer; it was run again with BRIDGE_BINARY=…/bin/bifrost-net."
