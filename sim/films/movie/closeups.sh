#!/usr/bin/env bash
# The three close-up films (talk, tree, file) for veraldar.org, from one films run.
# Usage: closeups.sh RUN [OUTROOT]   → OUTROOT/cu-<name>/<name>.{mp4,webm,jpg} (default ~/.cache/movie-revamp)
# RUN is a films run dir (raw/<film>.ffconcat + json, state/films-qr.png), as for make.sh.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
RUN=${1:?usage: closeups.sh RUN [OUTROOT]}
OUT=${2:-$HOME/.cache/movie-revamp}
rc=0
# poster second · webm CRF (talk's dark bar wash makes VP9 at 38 bigger than the mp4)
for spec in "talk 7.2 48" "tree 2.6 38" "file 8.5 38"; do
  set -- $spec
  POSTER_AT=$2 FILMS_WEBM_CRF=$3 STORY=$1 "$HERE/make.sh" "$RUN" "$OUT/cu-$1"; r=$?
  echo "$1 exit $r"; [ $r -eq 0 ] || rc=1
done
exit $rc
