#!/usr/bin/env bash
# preview-backup.sh — the preview brain's data, before every brain deploy (plan §6.1).
# Session JSONs + librarian.db + agents.json → ~/.cache/root-sim/backups/<ts>/
# Kept: the newest 12 (about a month at the phase-5+ deploy pace); older ones pruned.
set -euo pipefail
SRC="${PREVIEW_DIR:-$HOME/.cache/root-sim/preview}"
BACKUPS="${BACKUP_ROOT:-$HOME/.cache/root-sim/backups}"
DEST="$BACKUPS/$(date +%Y%m%d-%H%M%S)"
[ -d "$SRC/data/session" ] || { echo "no preview data at $SRC"; exit 1; }
mkdir -p "$DEST"
# a frozen copy first: the brain rewrites session files while a deploy waits on this (busy turns),
# and tar of the live folder exits 1 "file changed as we read it" — which refused the 12-01 and the
# 12-02 23:52 deploys. A reflink copy is instant on btrfs and each file in it is whole (the brain
# writes a temp file and renames it into place); tar then reads a folder nobody writes.
SNAP=$(mktemp -d "$BACKUPS/.snap.XXXXXX")
trap 'rm -rf "$SNAP"' EXIT
mkdir -p "$SNAP/data"
cp -a --reflink=auto "$SRC/data/session" "$SNAP/data/session"
rc=0; tar -C "$SNAP" -czf "$DEST/sessions.tgz" data/session || rc=$?
# GNU tar: 1 = some file changed while read (the archive is complete) — a warning, not a failure
[ "$rc" -le 1 ] || exit "$rc"
[ "$rc" = 0 ] || echo "backup: tar warned (exit 1, a file changed while read) — archive kept" >&2
# the librarian writes its SQLite file while we read it (23:51 deploy refused on it): take an
# online, consistent copy with SQLite's own backup API, then tar that copy
if [ -f "$SRC/librarian.db" ]; then
  python3 -I -c 'import sqlite3, sys
s = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True, timeout=30); d = sqlite3.connect(sys.argv[2])
s.backup(d); d.close(); s.close()' "$SRC/librarian.db" "$SNAP/librarian.db" 2>/dev/null \
    || cp --reflink=auto "$SRC/librarian.db" "$SNAP/librarian.db"
  rc=0; tar -C "$SNAP" -czf "$DEST/librarian.tgz" librarian.db || rc=$?
  [ "$rc" -le 1 ] || exit "$rc"
fi
[ -f "$SRC/agents.json" ] && cp "$SRC/agents.json" "$DEST/agents.json"
echo "backup: $DEST ($(tar -tzf "$DEST/sessions.tgz" | grep -c '\.json$') sessions, $(du -sh "$DEST" | cut -f1))"
ls -1dt "$BACKUPS"/20* 2>/dev/null | tail -n +13 | xargs -r rm -rf
