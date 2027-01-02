#!/usr/bin/env bash
# package.sh — the layer's release files, from the commit that is checked out:
#
#   layer/package.sh [--out DIR]     (default: <repo>/dist/omarchy-layer-<version>)
#     omarchy-layer-<version>.tar.gz    the layer, the brand mark and the tree drawing; no tests
#     omarchy-layer.sh                  the one command, stamped with this version
#     SHA256SUMS                        of both; signed afterwards, never here
#
# The same commit gives the same bytes. It reads the commit, never the working tree, and refuses when
# what it packs has changes that are not committed. --test marks the script as a test release, which may
# be pointed at a throwaway key (YGG_RELEASE_TEST_SIGNERS); never publish one.
set -euo pipefail
die() { printf 'package: %s\n' "$1" >&2; exit 1; }

here=$(dirname "$(readlink -f "$0")")
root=$(git -C "$here" rev-parse --show-toplevel)
out='' test=''
while [ $# -gt 0 ]; do
  case $1 in
    --out) out=${2:?--out needs a folder}; shift 2 ;;
    --test) test=1; shift ;;
    *) die "unknown option: $1" ;;
  esac
done
for tool in git tar gzip sha256sum python3; do command -v "$tool" >/dev/null || die "needs $tool"; done

PACKED=(layer docs/brand branch/components/ygg.tsx LICENSE)
[ -z "$(git -C "$root" status --porcelain -- "${PACKED[@]}")" ] || die "uncommitted changes in what is packed: commit them first"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/src"
git -C "$root" archive --format=tar HEAD -- "${PACKED[@]}" | tar -xf - -C "$work/src"
src=$work/src
version=$(sed -n 's/^VERSION = "\([0-9][0-9A-Za-z.+-]*\)"$/\1/p' "$src/layer/service/ygglayer/__init__.py")
[ -n "$version" ] || die "no VERSION in layer/service/ygglayer/__init__.py"
name=omarchy-layer-$version
top=$work/$name
mkdir -p "$top/omarchy"
cp -R "$src/layer/install.sh" "$src/layer/service" "$src/layer/tokens" "$src/layer/README.md" "$src/LICENSE" "$top/"
cp -R "$src/layer/omarchy/plugin" "$src/layer/omarchy/README.md" "$top/omarchy/"
rm -rf "$top/tokens/tests"
find "$top" \( -name '__pycache__' -o -name '*.pyc' -o -name '*.test.mjs' \) -prune -exec rm -rf {} +
mark=$(tr -d '[:space:]' <"$src/docs/brand/MARK")
cp "$src/docs/brand/$mark-16-mono.svg" "$top/mark.svg" || die "no brand mark $mark-16-mono.svg in docs/brand"
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$src/layer/service" python3 -P -c '
import sys
from ygglayer import page
tree = page.tree_svg(sys.argv[1])
sys.exit("package: no tree drawing in ygg.tsx") if not tree else open(sys.argv[2], "w").write(tree)
' "$src/branch/components/ygg.tsx" "$top/tree.svg"
printf '%s\n' "$version" >"$top/VERSION"
git -C "$root" rev-parse HEAD >"$top/COMMIT"

out=${out:-$root/dist/$name}
mkdir -p "$out"
rm -f "$out/$name.tar.gz" "$out/omarchy-layer.sh" "$out/SHA256SUMS" "$out/SHA256SUMS.sig"
epoch=$(git -C "$root" show -s --format=%ct HEAD)
tar --format=gnu --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$epoch" --mode='u+rwX,go+rX,go-w' \
  -C "$work" -cf - "$name" | gzip -n -9 >"$out/$name.tar.gz"
sed -e "s/^LAYER_RELEASE=''\$/LAYER_RELEASE='$version'/" -e "s/^LAYER_TEST=''\$/LAYER_TEST='$test'/" \
  "$src/layer/omarchy-layer.sh" >"$out/omarchy-layer.sh"
grep -q "^LAYER_RELEASE='$version'\$" "$out/omarchy-layer.sh" || die "omarchy-layer.sh has no LAYER_RELEASE line to stamp"
chmod 755 "$out/omarchy-layer.sh"
(cd "$out" && sha256sum "$name.tar.gz" omarchy-layer.sh >SHA256SUMS)
echo "packaged $name from $(git -C "$root" rev-parse --short HEAD) in $out"
