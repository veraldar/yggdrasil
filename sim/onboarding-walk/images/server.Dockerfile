# ow-server:12 — a fresh Debian 12 with systemd as PID 1, like a rented VPS or the trunk's own container
# (Incus images:debian/12). Used for BOTH the front server (sni-443 + Caddy, set up by the walk the way
# trunk/deploy/vps-443 says) and the trunk's box (trunk.sh installs the trunk there itself).
# The packages trunk.sh installs are only DOWNLOADED here (apt's cache, a fast mirror): trunk.sh still
# finds them missing and installs them. docker-clean is removed so apt keeps that cache.
# Caddy: Debian 12's package (2.6) refuses the ljoolq block's `stream_close_delay` (2.7+); the upstream static
# binary (images/build.sh fetches it from GitHub and checks its sha512) replaces the package's on the front server.
FROM debian:12
ENV container=docker DEBIAN_FRONTEND=noninteractive
COPY caddy /opt/caddy/caddy
RUN rm -f /etc/apt/apt.conf.d/docker-clean \
 && apt-get update -qq && apt-get install -y -qq --no-install-recommends systemd systemd-sysv dbus iproute2 procps \
      ca-certificates curl sudo >/dev/null \
 && apt-get install -y -qq --no-install-recommends --download-only openssl libopus0 openssh-client sqlite3 ufw \
      unattended-upgrades certbot python3 caddy iptables >/dev/null \
 && systemctl mask getty@tty1.service serial-getty@ttyS0.service systemd-firstboot.service >/dev/null 2>&1 || true
STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
