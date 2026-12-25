#!/bin/sh
# The Omarchy layer: install | rollback | uninstall [--root <scratch home>]. See README.md.
here=$(dirname "$(readlink -f "$0")")
exec env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$here/service" python3 -m ygglayer.install "$@"
