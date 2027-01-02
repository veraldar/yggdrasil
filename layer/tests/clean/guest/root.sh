#!/bin/bash
# Runs as the user inside the clean machine, in the desktop session: a root as a stranger installs it,
# from the public v1.2.2 release, home network only, with the made-up model server as its provider.
# Without the speech parts (--skip voice,agent): the layer never touches them, and they cost 2 GB.
set -euo pipefail
here=$(dirname "$(readlink -f "$0")")
tools=$HOME/.local/share/clean-test
version=${ROOT_VERSION:-v1.2.2}
mkdir -p "$tools" "$HOME/.config/systemd/user" "$HOME/Downloads"
cp "$here/fake_model.py" "$here/manifest.py" "$here/shim.py" "$here/ask.sh" "$tools/"

cat >"$HOME/.config/systemd/user/clean-fake-model.service" <<EOF
[Service]
ExecStart=/usr/bin/python3 $tools/fake_model.py --log $tools/fake-model.log
Restart=on-failure
[Install]
WantedBy=default.target
EOF
cp "$here/clean-notify-log.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now clean-fake-model.service clean-notify-log.service

cd "$HOME/Downloads"
curl -fsSL --retry 3 -o install.sh "https://github.com/veraldar/yggdrasil/releases/download/$version/install.sh"
printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:11555/v1\nYGG_UPSTREAM_API_KEY=\nYGG_UPSTREAM_MODEL=pretend-1\n' >"$tools/upstream.env"

# exactly as a stranger would; what stops it is kept
if bash install.sh --skip voice,agent --upstream-env "$tools/upstream.env" </dev/null >"$tools/root-install-1.log" 2>&1; then
  echo "ROOT-INSTALL: first run ok"
else
  echo "ROOT-INSTALL: first run FAILED: $(grep -a 'xx' "$tools/root-install-1.log" | tail -n 1)"
  # the public 1.2.2 package names the trunk binary bifrost-net, its installer looks for trunk
  export BRIDGE_BINARY=$HOME/.local/share/yggdrasil/release/${version#v}/bin/bifrost-net
  if bash install.sh --skip voice,agent --upstream-env "$tools/upstream.env" </dev/null >"$tools/root-install-2.log" 2>&1; then
    echo "ROOT-INSTALL: second run ok, with BRIDGE_BINARY set by hand"
  else
    echo "ROOT-INSTALL: second run FAILED"; tail -n 30 "$tools/root-install-2.log"; exit 1
  fi
fi
tail -n 25 "$tools"/root-install-?.log | tail -n 25
systemctl --user list-units 'yggdrasil*' 'bifrost*' --no-legend --all
