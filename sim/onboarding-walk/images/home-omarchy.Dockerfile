# ow-home:omarchy — the home computer as a fresh Omarchy has it, as far as root.sh can see: Arch, with the packages
# of omarchy-base.packages (and their dependencies) that an installer could meet. No desktop; xdg-open is recorded.
FROM archlinux:latest
RUN pacman -Syu --noconfirm --needed base python openssh curl iproute2 procps-ng uv nodejs qrencode opus ca-certificates >/dev/null \
 && useradd -m -s /bin/bash ana && install -d -m 777 /screen && install -d /usr/local/share/ca-certificates \
 && printf '#!/bin/sh\ncp /usr/local/share/ca-certificates/*.crt /etc/ca-certificates/trust-source/anchors/\nexec update-ca-trust\n' >/usr/local/bin/update-ca-certificates \
 && chmod 755 /usr/local/bin/update-ca-certificates
COPY xdg-open /usr/local/bin/xdg-open
CMD ["sleep", "infinity"]
