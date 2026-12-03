# ow-home:12 — a clean Debian 12 computer with a screen (no node, npm, cargo, git): what root.sh needs to
# run and nothing of ours. The "screen" is a recorder in place of xdg-open: what the installer asks the
# desktop to open is written to /screen/opened.log (the walk reads it; no browser runs on this box).
FROM debian:12
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends curl ca-certificates openssh-client \
      libopus0 python3 iproute2 procps >/dev/null && rm -rf /var/lib/apt/lists/* \
 && useradd -m -s /bin/bash ana && install -d -m 777 /screen
COPY xdg-open /usr/local/bin/xdg-open
CMD ["sleep", "infinity"]
