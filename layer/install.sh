#!/bin/sh
# The Omarchy layer: install | rollback | uninstall [--root <scratch home>]. See README.md.
here=$(dirname "$(readlink -f "$0")")
# -P: never a module that lies in the folder this is run from (a download folder)
# one python for the installer and the unit: Omarchy's own, when it is new enough
new() { "$1" -c 'import sys; sys.exit(sys.version_info < (3, 11))' >/dev/null 2>&1; }
python=/usr/bin/python3
new "$python" || python=python3
new "$python" || { echo "ygg-layer: this needs Python 3.11 or newer, and the python3 found here is older or missing. Nothing was changed." >&2; exit 1; }
exec env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$here/service" "$python" -P -m ygglayer.install "$@"
