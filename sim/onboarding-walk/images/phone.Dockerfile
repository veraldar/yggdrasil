# ow-phone:1 — the phone: Playwright's Chromium (Pixel 7) and Firefox (phone size, shipped prefs) on Debian 12.
# The browsers and node_modules are the host's (mounted read-only at run time: ~/.cache/ms-playwright and
# branch/node_modules); this image only carries the libraries they need, iptables (the phone reaches only the
# server's :443) and certutil (the test CA in the browsers' own trust stores, as a real phone trusts Let's Encrypt).
FROM node:24-bookworm
ENV DEBIAN_FRONTEND=noninteractive
COPY deps.txt /tmp/deps.txt
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends $(cat /tmp/deps.txt) iptables libnss3-tools \
      >/dev/null && rm -rf /var/lib/apt/lists/*
CMD ["sleep", "infinity"]
