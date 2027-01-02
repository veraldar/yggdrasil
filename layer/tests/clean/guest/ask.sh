#!/bin/bash
# One sub-session of the root's MAIN asks the owner a question (the made-up model writes it).
#   ask.sh TITLE QUESTION
set -euo pipefail
listen=$(sed -n 's/^YGG_LISTEN=//p' "$HOME/.config/yggdrasil/yggdrasil.env" | tail -n 1)
brain=http://${listen:-127.0.0.1:4100}
new() { curl -fsS -X POST "$brain/session" -H 'content-type: application/json' -d "$1" | jq -r .id; }
main=$(curl -fsS "$brain/root" | jq -r '.main // empty')
[ -n "$main" ] || main=$(new '{"title":"[MAIN]"}')
child=$(new "$(jq -nc --arg t "$1" --arg p "$main" '{title: $t, parentID: $p}')")
curl -fsS -X POST "$brain/session/$child/message?async=1&origin=$main" -H 'content-type: application/json' \
  -d "$(jq -nc --arg q "ASK-OWNER:$2" '{parts: [{type: "text", text: $q}]}')" >/dev/null
for _ in $(seq 30); do
  status=$(curl -fsS "$brain/tree" | jq -r --arg id "$child" '.[] | select(.id == $id) | .card.status')
  [ "$status" = blocked ] && { echo "asked: session $child blocked"; exit 0; }
  sleep 1
done
echo "the session did not become blocked (card status: $status)"; exit 1
