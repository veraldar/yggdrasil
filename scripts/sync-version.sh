#!/usr/bin/env bash
# prebuild: make package.json version = the git tag the build comes from
# (settings page displays it — must never drift from the release, again). Release tags only
# (v1.2.3): another tag on the way (12-14: tombstone/…) made "tombstone/…-2-g…", which npm refuses.
set -e
cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
V="$(git describe --tags --match 'v[0-9]*' --always 2>/dev/null | sed 's/^v//' | head -1)"
[ -z "$V" ] && exit 0
cd branch && npm version --no-git-tag-version --allow-same-version "$V" >/dev/null
