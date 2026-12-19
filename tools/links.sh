#!/bin/bash
# HTTP status of each URL given on stdin (GET, generic User-Agent, follows redirects)
UA="worldtree-data/0.1 (+https://veraldar.org)"
while read -r u; do [ -z "$u" ] && continue
  c=$(curl -s -L -m 40 -A "$UA" -o /dev/null -w "%{http_code}" "$u"); echo "$c $u"; done
