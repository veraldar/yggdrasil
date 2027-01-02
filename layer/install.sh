#!/bin/sh
# The Omarchy layer: install | rollback | uninstall [--root <scratch home>]. See README.md.
here=$(dirname "$(readlink -f "$0")")
# -P: never a module that lies in the folder this is run from (a download folder)
exec env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$here/service" python3 -P -m ygglayer.install "$@"
