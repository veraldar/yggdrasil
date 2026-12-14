#!/usr/bin/env bash
# release-gate-test.sh — scripts/release-gate.sh on a scratch repo + a local "door": the v1.1.9 failure (same trunk
# bytes as the previous release while trunk/ changed) must be refused, and a door that still offers the passkey must fail.
# Also pins that release.sh and publish.sh call the gate and that release.sh stages the compiled `trunk` binary.
#   scripts/release-gate-test.sh           (no docker, no network, ~5 s)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
GATE=$HERE/release-gate.sh
T=$(mktemp -d); trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT
SRV=''
PASS=0 FAIL=0
t() { # NAME EXPECTED-EXIT CMD… — runs CMD, checks the exit status (and prints its output on a surprise)
  local name=$1 want=$2; shift 2
  local out rc; out=$("$@" 2>&1); rc=$?
  if { [ "$want" = 0 ] && [ $rc = 0 ]; } || { [ "$want" != 0 ] && [ $rc != 0 ]; }; then PASS=$((PASS+1)); printf '  ok    %s\n' "$name"
  else FAIL=$((FAIL+1)); printf '  FAIL  %s (exit %s, wanted %s)\n%s\n' "$name" "$rc" "$want" "$(printf '%s\n' "$out" | sed 's/^/        /')"; fi
}

# ---- binaries: a scratch repo with v1.0.0 and v1.0.1 tags, the trunk changing between v1.0.1 and HEAD
R=$T/repo; mkdir -p "$R/trunk/src/v1" "$R/trunk/deploy" "$R/frontend/trunk" "$R/root/install"; cd "$R"
git init -q . && git config user.email t@t && git config user.name t
echo a >trunk/src/a.rs; echo t >trunk/src/v1/tests_v11.rs; echo d >trunk/deploy/up.sh; echo j >frontend/trunk/shell.js
echo r >root/install/root.sh; git add -A; git commit -qm one; git tag v1.0.0
echo b >>trunk/src/a.rs; git commit -qam two; git tag v1.0.1
export YGG_GATE_ROOT=$R DIST=$T/nodist
mkdir -p "$T/d"; D=$T/d
mkdir "$T/prev"; printf 'old trunk bytes' >"$T/prev/bn"; printf 'old root bytes' >"$T/prev/bnr"
{ echo "$(sha256sum <"$T/prev/bn" | cut -c1-64)  bifrost-net-1.0.1-linux-x86_64"
  echo "$(sha256sum <"$T/prev/bnr" | cut -c1-64)  bifrost-net-root-1.0.1-linux-x86_64"; } >"$T/prev.sums"
stage() { cp "$1" "$D/bifrost-net-1.0.2-linux-x86_64"; cp "$2" "$D/bifrost-net-root-1.0.2-linux-x86_64"; }
printf 'new trunk bytes' >"$T/bn2"; printf 'new root bytes' >"$T/bnr2"
export YGG_PREV_SUMS=$T/prev.sums

echo b2 >>trunk/src/a.rs; git commit -qam three; git tag three   # trunk sources changed since v1.0.1
stage "$T/bn2" "$T/bnr2";            t "fresh binaries pass"                                   0 "$GATE" binaries 1.0.2 "$D"
stage "$T/prev/bn" "$T/bnr2";        t "v1.1.9 case: trunk binary identical, trunk/ changed → refused" 1 "$GATE" binaries 1.0.2 "$D"
stage "$T/bn2" "$T/prev/bnr";        t "root build identical while the full build is fresh (trunk-only change) → passes" 0 "$GATE" binaries 1.0.2 "$D"
stage "$T/prev/bn" "$T/prev/bnr"
YGG_ALLOW_SAME_TRUNK=1 t "same bytes on purpose (override)"                           0 "$GATE" binaries 1.0.2 "$D"
t "both builds identical, trunk/src changed → refused"                              1 "$GATE" binaries 1.0.2 "$D"
# what counts as "compiled into the full build" (each case: one commit on top of v1.0.1, same bytes staged)
src_case() { # NAME WANT FILE — FILE changed since v1.0.1, the binaries identical to v1.0.1's
  git reset -q --hard v1.0.1; echo x >>"$3"; git commit -qam "$1"
  t "$1" "$2" "$GATE" binaries 1.0.2 "$D"
}
src_case "only frontend/trunk/ changed (embedded) → refused"     1 frontend/trunk/shell.js
src_case "only root.sh changed (embedded) → refused"             1 root/install/root.sh
src_case "only a test file changed → passes"                     0 trunk/src/v1/tests_v11.rs
src_case "only trunk/deploy/ changed (not compiled) → passes"    0 trunk/deploy/up.sh
git reset -q --hard v1.0.1
YGG_GATE_REF=three t "YGG_GATE_REF: the release's commit, not HEAD (publish.sh after HEAD moved) → refused" 1 "$GATE" binaries 1.0.2 "$D"
stage "$T/prev/bn" "$T/prev/bnr"
git reset -q --hard v1.0.1;          t "same bytes, trunk sources unchanged since the tag → passes" 0 "$GATE" binaries 1.0.2 "$D"
git reset -q --hard three
YGG_PREV_SUMS=$T/none t "no previous sums → refused, never skipped"                    1 "$GATE" binaries 1.0.2 "$D"
echo 'x' >"$T/empty.sums"; YGG_PREV_SUMS=$T/empty.sums t "previous sums without the binary's line → refused" 1 "$GATE" binaries 1.0.2 "$D"
t "no tag below the version → refused"                                              1 "$GATE" binaries 0.0.1 "$D"
YGG_GATE_NO_PREV=1 t "no tag below the version, on purpose → passes"                0 "$GATE" binaries 0.0.1 "$D"
rm "$D/bifrost-net-root-1.0.2-linux-x86_64"; t "missing dist file → refused"        1 "$GATE" binaries 1.0.2 "$D"

# ---- door: a local page that offers the passkey only where the owner can see it
unset YGG_GATE_ROOT; mkdir "$T/www"
cat >"$T/www/old.html" <<'EOF'
<html><body><h2>sign in to your trunk</h2><button id="l-passkey">Sign in with a passkey</button></body></html>
EOF
cat >"$T/www/new.html" <<'EOF'
<html><body><h2>sign in to your trunk</h2><!-- PASSKEY (deferred): <button id="l-passkey">Sign in with a passkey</button> -->
<form>email + password + 2FA</form></body></html>
EOF
printf '<html><body>welcome</body></html>' >"$T/www/other.html"
PORT=$(python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
python3 -I -m http.server "$PORT" --bind 127.0.0.1 --directory "$T/www" >/dev/null 2>&1 & SRV=$!
for _ in $(seq 30); do curl -s -o /dev/null "http://127.0.0.1:$PORT/new.html" && break; sleep 0.2; done
U=http://127.0.0.1:$PORT
t "door still offering the passkey (v1.1.8/v1.1.9 page) → fails"      1 "$GATE" door --url "$U/old.html"
t "door with the passkey only inside an HTML comment → passes"        0 "$GATE" door --url "$U/new.html"
t "door missing the sign-in text → fails"                             1 "$GATE" door --url "$U/other.html"
t "custom --absent/--present"                                         0 "$GATE" door --url "$U/new.html" --present 'email \+ password' --absent 'oauth'
t "custom --absent that is visible → fails"                           1 "$GATE" door --url "$U/new.html" --absent 'email \+ password'
t "404 → fails"                                                       1 "$GATE" door --url "$U/nope"
t "unreachable door → fails"                                          1 "$GATE" door --url "http://127.0.0.1:1/x"
if command -v chromium >/dev/null; then
  t "--render: the page the owner sees (passkey absent) → passes"     0 "$GATE" door --url "$U/new.html" --render
  t "--render: still offering the passkey → fails"                    1 "$GATE" door --url "$U/old.html" --render
fi

# ---- the gate is wired in, and release.sh stages the compiled binary
R=$(cd "$HERE/.." && pwd)
t "release.sh runs the binaries gate before it signs"  0 bash -c "awk '/release-gate.sh\" binaries/{g=NR} /sha256sum -- \\* \\| LC_ALL=C sort/{s=NR} END{exit !(g && s && g<s)}' '$R/scripts/release.sh'"
t "publish.sh runs the binaries gate"                  0 grep -q 'release-gate.sh" binaries' "$R/scripts/publish.sh"
t "release.sh stages release/trunk, never release/bifrost-net" 0 bash -c "grep -q 'install -m 755 \"\$T/trunk/release/trunk\"' '$R/scripts/release.sh' && ! grep -q 'install -m 755 \"\$T/trunk[a-z-]*/release/bifrost-net\"' '$R/scripts/release.sh'"
t "release.sh tells the next steps incl. the door check" 0 grep -q 'release-gate.sh door' "$R/scripts/release.sh"
t "publish.sh compares the release tag's sources"      0 grep -q 'YGG_GATE_REF=\$GREF' "$R/scripts/publish.sh"
# every file the trunk embeds from outside trunk/src must be in the gate's source list (else a change there
# would let a stale binary through as "nothing changed")
t "the gate's source list covers every include_str!/include_bytes! outside trunk/src" 0 bash -c "
  cd '$R/trunk/src' && grep -rhoE 'include_(str|bytes)!\(\"[^\"]+\"' --include='*.rs' . | sed -E 's/.*\"(.*)\"/\1/' | grep '^\.\./' | sort -u |
  while read -r inc; do
    f=\$(grep -rl --include='*.rs' -F \"\$inc\" . | head -1); abs=\$(realpath -m \"\$(dirname \"\$f\")/\$inc\"); rel=\${abs#'$R'/}
    case \$rel in trunk/src/*|frontend/trunk/*|root/install/root.sh) ;; *) echo \"not in the gate's list: \$rel\"; exit 1 ;; esac
  done"

echo; echo "release-gate-test: $PASS passed, $FAIL failed"; [ $FAIL = 0 ]
