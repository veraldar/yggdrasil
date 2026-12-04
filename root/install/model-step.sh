# shellcheck shell=bash disable=SC2034  # sourced: its variables are read by install.sh and join.sh
# model-step.sh — the model step: the same choices and the same words on every system (decision L15).
# Sourced by install.sh (the home computer) and join.sh (a computer that joins: Linux, WSL, macOS); the Windows
# installer shows the same step (win/veraldar.nsi — win/model-step-check.sh keeps the two in step).
# Plain sh-compatible bash 3.2 (macOS): no arrays of arrays, no ${x,,}.
#
#   model_preset PROVIDER       zai | openrouter | anthropic | openai | other  →  P_LABEL P_URL P_STYLE P_MODEL
#                               P_MODELS (the choices, the default first; '' = any) — returns 1 for another name
#   model_input                 where the answers come from: stdin when it is a terminal, else /dev/tty (opened
#                               once, fd 8) — `curl … | bash` has a pipe on stdin, the person is still at the
#                               terminal. Returns 1 when there is no terminal at all, or stdin is /dev/null.
#   model_need_terminal CMD     model_input, or — no terminal anywhere — say what to run instead (CMD) on stderr
#                               and return 1: the caller stops, nothing half-written, no silent default.
#   model_step home|join [nohome]   ask, in a terminal. Sets MODEL_PROVIDER (same | a provider) and, unless "same",
#                               YGG_UPSTREAM_BASE_URL / _STYLE / _MODEL / _API_KEY (shell variables, not exported).
#                               "Same as the home root" is offered only when joining and only when there is a home
#                               root model to copy (not with "nohome"), and is the default then; otherwise Z AI
#                               comes first, and is the default.
#   model_from_provider PROVIDER [MODEL]   no terminal (--model-provider): the provider's address and kind, MODEL
#                               or its default, the key from YGG_UPSTREAM_API_KEY. Returns 1 with MODEL_ERR set.
#   model_provider_of_url URL   match URL against the providers that need a key (not other); sets MODEL_PROVIDER + P_*
#   model_ask_key PROVIDER      ask for PROVIDER's API key only (same words as model_step; shell var, not exported)
#   model_normalize RAW         trim + strip ONE surrounding pair of [], "", '' or `` -> MODEL_NORM
#   model_name_ok NAME          returns 0 iff NAME is non-empty and free of spaces/tabs/brackets
#   model_in_list MODEL LIST    returns 0 iff MODEL is one of the space-separated names in LIST
#   model_label_of_url URL      human provider name for messages -> MODEL_LABEL
#   model_ask_model [PROVIDER]  ask for a model name (normalizes, refuses spaces/brackets) -> YGG_UPSTREAM_MODEL
#   model_probe URL STYLE MODEL KEY  minimal live check (key via curl -K - stdin, never in argv/logs/screen):
#                               0 ok · 2 unknown model · 3 auth refused · 4 network/timeout/transient (warn & go)
#                               5 key refused for balance/plan/billing (no balance or plan)
# The key is read without echo, kept in a variable, and written by the caller only to the brain's env file
# (mode 600). Nothing here prints it or logs it.

MODEL_PROVIDERS='zai openrouter anthropic openai other'
model_preset() {
  P_URL='' P_STYLE=openai P_MODEL='' P_MODELS=''
  case $1 in
    zai)        P_LABEL='Z AI';       P_URL=https://api.z.ai/api/anthropic; P_STYLE=anthropic
                P_MODEL=glm-5.3-flash;      P_MODELS='glm-5.3-flash glm-5.3 glm-5.2' ;;
    openrouter) P_LABEL='OpenRouter'; P_URL=https://openrouter.ai/api/v1;   P_STYLE=openai
                P_MODEL=openai/gpt-4o-mini ;;
    anthropic)  P_LABEL='Anthropic';  P_URL=https://api.anthropic.com;      P_STYLE=anthropic
                P_MODEL=claude-fable-5-2;   P_MODELS='claude-fable-5-2 claude-opus-5-5 claude-sonnet-5-5 claude-haiku-5-5' ;;
    openai)     P_LABEL='OpenAI';     P_URL=https://api.openai.com/v1;      P_STYLE=openai
                P_MODEL=gpt-4o-mini ;;
    other)      P_LABEL='Other' ;;
    *) return 1 ;;
  esac
}

model_normalize() { # RAW -> MODEL_NORM (trimmed; ONE surrounding pair of [], "", '' or `` stripped)
  local s=$1
  s=${s%$'\r'}
  while :; do case $s in ' '*|$'\t'*) s=${s#?} ;; *) break ;; esac; done
  while :; do case $s in *' '|*$'\t') s=${s%?} ;; *) break ;; esac; done
  case $s in
    '['*']') s=${s#\[}; s=${s%\]} ;;
    '"'*'"') s=${s#\"}; s=${s%\"} ;;
    "'"*"'") s=${s#\'}; s=${s%\'} ;;
    '`'*'`') s=${s#\`}; s=${s%\`} ;;
  esac
  while :; do case $s in ' '*|$'\t'*) s=${s#?} ;; *) break ;; esac; done
  while :; do case $s in *' '|*$'\t') s=${s%?} ;; *) break ;; esac; done
  MODEL_NORM=$s
}

model_name_ok() { # NAME — 0 iff non-empty and free of whitespace and brackets
  [ -n "${1:-}" ] || return 1
  case $1 in *' '*|*$'\t'*|*'['*|*']'*) return 1 ;; esac
  return 0
}

model_in_list() { # MODEL LIST — 0 iff MODEL is one of the space-separated names in LIST
  local m=$1 x
  [ -n "${2:-}" ] || return 1
  for x in $2; do [ "$x" = "$m" ] && return 0; done
  return 1
}

model_from_provider() { # PROVIDER [MODEL]
  MODEL_ERR=''
  model_preset "$1" || { MODEL_ERR="--model-provider: same, zai, openrouter, anthropic, openai or other (got $1)"; return 1; }
  MODEL_PROVIDER=$1
  if [ "$1" = other ]; then
    [ -n "${YGG_UPSTREAM_BASE_URL:-}" ] || { MODEL_ERR="--model-provider other needs its address: --upstream-env FILE (YGG_UPSTREAM_BASE_URL, _STYLE, _MODEL, _API_KEY lines)"; return 1; }
    if [ -n "${2:-}" ]; then
      model_normalize "$2"
      model_name_ok "$MODEL_NORM" || { MODEL_ERR="--model: invalid model name '$2' (no spaces or brackets)"; return 1; }
      YGG_UPSTREAM_MODEL=$MODEL_NORM
    fi
    return 0
  fi
  [ -n "${YGG_UPSTREAM_API_KEY:-}" ] || { MODEL_ERR="--model-provider $1 needs the $P_LABEL API key: YGG_UPSTREAM_API_KEY in the environment (never on the command line)"; return 1; }
  YGG_UPSTREAM_BASE_URL=$P_URL; YGG_UPSTREAM_STYLE=$P_STYLE
  if [ -n "${2:-}" ]; then
    model_normalize "$2"
    model_name_ok "$MODEL_NORM" || { MODEL_ERR="--model: invalid model name '$2' (no spaces or brackets)"; return 1; }
    YGG_UPSTREAM_MODEL=$MODEL_NORM
  else
    YGG_UPSTREAM_MODEL=$P_MODEL
  fi
}

model_provider_of_url() { # URL — match a preset provider that needs a key (not other); sets MODEL_PROVIDER + P_*
  local u=${1%/} p
  [ -n "$u" ] || return 1
  for p in $MODEL_PROVIDERS; do
    [ "$p" = other ] && continue
    model_preset "$p"
    if [ "$u" = "${P_URL%/}" ]; then MODEL_PROVIDER=$p; return 0; fi
  done
  return 1
}

model_label_of_url() { # URL -> MODEL_LABEL (preset label, else host, else "this provider")
  local h
  if model_provider_of_url "$1"; then
    MODEL_LABEL=$P_LABEL
    return 0
  fi
  h=${1#*://}; h=${h%%/*}; h=${h#*@}
  case $h in
    '['*']'*) h=${h#\[}; h=${h%%\]*} ;;
    *:*) h=${h%:*} ;;
  esac
  MODEL_LABEL=${h:-this provider}
}

model_ask_key() { # PROVIDER — ask for PROVIDER's API key only (same words as model_step; shell var, not exported)
  model_preset "$1" || return 1
  model_input || return 1
  while :; do
    read -r -s -u "$MODEL_FD" -p "$P_LABEL API key (not shown): " YGG_UPSTREAM_API_KEY || return 1; echo
    YGG_UPSTREAM_API_KEY=${YGG_UPSTREAM_API_KEY%$'\r'}
    [ -n "$YGG_UPSTREAM_API_KEY" ] && break
  done
}

model_ask_model() { # [PROVIDER] — ask for a model name, normalize it, refuse spaces/brackets -> YGG_UPSTREAM_MODEL
  local prov=${1:-other} also p raw trim
  model_input || return 1
  if [ "$prov" != other ] && model_preset "$prov"; then
    also=''; for p in $P_MODELS; do [ "$p" = "$P_MODEL" ] || also="$also${also:+, }$p"; done
    while :; do
      read -r -u "$MODEL_FD" -p "Model [$P_MODEL]${also:+ (or $also)}: " raw || return 1
      raw=${raw%$'\r'}
      trim=$raw
      while :; do case $trim in ' '*|$'\t'*) trim=${trim#?} ;; *) break ;; esac; done
      if [ -z "$trim" ]; then YGG_UPSTREAM_MODEL=$P_MODEL; return 0; fi
      model_normalize "$raw"
      if model_name_ok "$MODEL_NORM"; then YGG_UPSTREAM_MODEL=$MODEL_NORM; return 0; fi
      echo "  Model name cannot be empty or contain spaces or brackets."
    done
  else
    while :; do
      read -r -u "$MODEL_FD" -p "Model: " raw || return 1
      model_normalize "$raw"
      if model_name_ok "$MODEL_NORM"; then YGG_UPSTREAM_MODEL=$MODEL_NORM; return 0; fi
      echo "  Model name cannot be empty or contain spaces or brackets."
    done
  fi
}

model_probe() { # URL STYLE MODEL KEY — minimal live check (key via curl -K - stdin, never in argv/logs/screen)
  local url=$1 style=${2:-openai} model=$3 key=$4
  local base ep em payload ek out rc code body low
  MODEL_PROBE_ERR=''
  [ -n "$url" ] && [ -n "$model" ] && [ -n "$key" ] || return 0
  command -v curl >/dev/null 2>&1 || { MODEL_PROBE_ERR='curl not found'; return 4; }
  base=${url%/}
  if [ "$style" = anthropic ]; then
    case $base in */v1) ep="$base/messages" ;; *) ep="$base/v1/messages" ;; esac
  else
    ep="$base/chat/completions"
  fi
  em=${model//\\/\\\\}; em=${em//\"/\\\"}
  payload="{\"model\":\"$em\",\"max_tokens\":1,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"
  ek=${key//$'\r'/}; ek=${ek//$'\n'/}; ek=${ek//\\/\\\\}; ek=${ek//\"/\\\"}
  rc=0
  if [ "$style" = anthropic ]; then
    out=$(printf 'header = "x-api-key: %s"\nheader = "Authorization: Bearer %s"\nheader = "anthropic-version: 2023-06-01"\nheader = "Content-Type: application/json"\n' "$ek" "$ek" |
      curl -s --connect-timeout 5 --max-time 15 -K - -w $'\n%{http_code}' -d "$payload" "$ep" 2>/dev/null) || rc=$?
  else
    out=$(printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\n' "$ek" |
      curl -s --connect-timeout 5 --max-time 15 -K - -w $'\n%{http_code}' -d "$payload" "$ep" 2>/dev/null) || rc=$?
  fi
  unset ek
  if [ "$rc" -ne 0 ]; then
    MODEL_PROBE_ERR="network error or timeout"
    return 4
  fi
  code=${out##*$'\n'}
  body=${out%$'\n'*}
  if command -v python3 >/dev/null 2>&1; then
    rc=0
    printf '%s' "$body" | python3 -I -c '
import json, sys
code = int(sys.argv[1]) if sys.argv[1].isdigit() else 0
body = sys.stdin.read()
try:
    v = json.loads(body) if body.strip() else {}
except Exception:
    v = {}
if not isinstance(v, dict):
    v = {}
err = v.get("error") if isinstance(v.get("error"), dict) else v
ecode = str(err.get("code") if err.get("code") is not None else (v.get("code") if v.get("code") is not None else "")).lower()
etype = str(err.get("type") or "").lower()
raw_msg = (err.get("message") if isinstance(err.get("message"), str)
           else v.get("error") if isinstance(v.get("error"), str)
           else v.get("message") if isinstance(v.get("message"), str)
           else body[:300])
low = raw_msg.lower()
if 200 <= code < 300 and v.get("type") != "error":
    sys.exit(0)
if code in (401, 403) or etype in ("authentication_error", "permission_error") or ecode in ("invalid_api_key", "authentication_error"):
    sys.exit(3)
if (ecode in ("1211", "model_not_found") or etype == "model_not_found"
        or (etype == "not_found_error" and "model" in low)
        or (code in (400, 404) and "model" in low and any(w in low for w in (
            "unknown model", "not found", "does not exist", "not a valid model", "no such model")))):
    sys.exit(2)
if (code == 402
        or ecode in ("1113", "1309", "insufficient_quota", "billing_hard_limit_reached", "billing_not_active", "billing_error")
        or etype in ("insufficient_quota", "billing_error", "billing_hard_limit_reached", "billing_not_active")
        or any(w in low for w in (
            "insufficient balance", "no resource package", "please recharge",
            "package expired", "package has expired", "credit balance",
            "insufficient credits", "requires more credits", "insufficient_quota",
            "exceeded your current quota", "billing_hard_limit", "billing hard limit",
            "plans & billing", "plan and billing", "billing error", "billing",
            "purchase credits", "out of credits", "[1113]", "code 1113"))):
    sys.exit(5)
if code == 429 or code >= 500 or code == 0:
    sys.exit(4)
sys.exit(0)
' "$code" || rc=$?
    [ "$rc" -eq 4 ] && MODEL_PROBE_ERR="HTTP ${code:-0}"
    return "$rc"
  fi
  low=$(printf '%s' "$body" | tr '[:upper:]' '[:lower:]')
  case $code in
    401|403) return 3 ;;
  esac
  case $low in
    *'"authentication_error"'*|*'"permission_error"'*|*'"invalid_api_key"'*) return 3 ;;
    *'"1211"'*|*':1211'*|*'"model_not_found"'*|*'unknown model'*) return 2 ;;
    *'"not_found_error"'*) case $low in *model*) return 2 ;; esac ;;
  esac
  case $code in
    402) return 5 ;;
    400|404) case $low in *model*'not found'*|*model*'does not exist'*|*model*'not a valid model'*|*model*'no such model'*) return 2 ;; esac ;;
  esac
  case $low in
    *'"1113"'*|*':1113'*|*'[1113]'*|*'code 1113'*|*'"1309"'*|*':1309'*|\
    *'"insufficient_quota"'*|*'insufficient_quota'*|*'"billing_error"'*|*'"billing_hard_limit_reached"'*|*'"billing_not_active"'*|\
    *'insufficient balance'*|*'no resource package'*|*'please recharge'*|*'package expired'*|*'package has expired'*|\
    *'credit balance'*|*'insufficient credits'*|*'requires more credits'*|*'exceeded your current quota'*|\
    *'billing hard limit'*|*'billing'*|*'purchase credits'*|*'out of credits'*) return 5 ;;
  esac
  case $code in
    2??) return 0 ;;
    429|5??|0|'') MODEL_PROBE_ERR="HTTP ${code:-0}"; return 4 ;;
  esac
  return 0
}

MODEL_FD=''
model_input() {
  [ -z "$MODEL_FD" ] || return 0
  if [ -t 0 ]; then MODEL_FD=0; return 0; fi
  [ /dev/stdin -ef /dev/null ] && return 1   # "</dev/null" says: nobody to ask (a script, a test), terminal or not
  if ( : </dev/tty ) 2>/dev/null; then exec 8</dev/tty; MODEL_FD=8; return 0; fi
  return 1
}
model_need_terminal() { # COMMAND to run in a terminal instead
  model_input && return 0
  {
    echo "No model is set up yet, and there is no terminal to ask you in (this run has no keyboard)."
    echo "Run it where you can type — this asks for your model provider, model and API key:"
    echo "  $1"
    echo "(or give them up front: --model-provider zai|openrouter|anthropic|openai with YGG_UPSTREAM_API_KEY in the environment, or --upstream-env FILE)"
  } >&2
  return 1
}

model_menu() { # home|join [nohome] — prints the menu; sets MODEL_LIST (the names, in order) and MODEL_N
  local p
  if [ "$1" = join ] && [ "${2:-}" != nohome ]; then MODEL_LIST="same $MODEL_PROVIDERS"; else MODEL_LIST=$MODEL_PROVIDERS; fi
  echo "Model provider"
  MODEL_N=0
  for p in $MODEL_LIST; do
    MODEL_N=$((MODEL_N + 1))
    if [ "$p" = same ]; then printf '  %s  %s\n' "$MODEL_N" "Same as the home root"; else model_preset "$p"; printf '  %s  %s\n' "$MODEL_N" "$P_LABEL"; fi
  done
}

model_step() { # home|join [nohome]
  local i p a
  model_input || return 1
  model_menu "$@"
  while :; do
    read -r -u "$MODEL_FD" -p "Choose [1]: " a || return 1
    a=${a%$'\r'}; a=${a:-1}
    case $a in [0-9]|[0-9][0-9]) a=$((10#$a)); if [ "$a" -ge 1 ] && [ "$a" -le "$MODEL_N" ]; then break; fi ;; esac
  done
  MODEL_PROVIDER=''
  i=0; for p in $MODEL_LIST; do i=$((i + 1)); [ "$i" -eq "$a" ] && { MODEL_PROVIDER=$p; break; }; done
  [ "$MODEL_PROVIDER" = same ] && return 0
  model_preset "$MODEL_PROVIDER"
  if [ "$MODEL_PROVIDER" = other ]; then
    while :; do
      read -r -u "$MODEL_FD" -p "Address: " YGG_UPSTREAM_BASE_URL || return 1
      YGG_UPSTREAM_BASE_URL=${YGG_UPSTREAM_BASE_URL%$'\r'}
      case $YGG_UPSTREAM_BASE_URL in http://?*|https://?*) break ;; esac
      echo "  The address starts with https:// (or http:// for a model on your own network)."
    done
    read -r -u "$MODEL_FD" -p "Kind openai|anthropic [openai]: " YGG_UPSTREAM_STYLE || return 1
    YGG_UPSTREAM_STYLE=${YGG_UPSTREAM_STYLE%$'\r'}
    case $YGG_UPSTREAM_STYLE in anthropic) ;; *) YGG_UPSTREAM_STYLE=openai ;; esac
    model_ask_model other || return 1
    read -r -s -u "$MODEL_FD" -p "Key (not shown; empty for a model on your own network): " YGG_UPSTREAM_API_KEY || return 1; echo
    YGG_UPSTREAM_API_KEY=${YGG_UPSTREAM_API_KEY%$'\r'}
    return 0
  fi
  YGG_UPSTREAM_BASE_URL=$P_URL; YGG_UPSTREAM_STYLE=$P_STYLE
  model_ask_key "$MODEL_PROVIDER" || return 1
  model_ask_model "$MODEL_PROVIDER" || return 1
}
