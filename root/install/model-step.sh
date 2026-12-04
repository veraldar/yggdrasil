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

model_from_provider() { # PROVIDER [MODEL]
  MODEL_ERR=''
  model_preset "$1" || { MODEL_ERR="--model-provider: same, zai, openrouter, anthropic, openai or other (got $1)"; return 1; }
  MODEL_PROVIDER=$1
  if [ "$1" = other ]; then
    [ -n "${YGG_UPSTREAM_BASE_URL:-}" ] || { MODEL_ERR="--model-provider other needs its address: --upstream-env FILE (YGG_UPSTREAM_BASE_URL, _STYLE, _MODEL, _API_KEY lines)"; return 1; }
    [ -z "${2:-}" ] || YGG_UPSTREAM_MODEL=$2
    return 0
  fi
  [ -n "${YGG_UPSTREAM_API_KEY:-}" ] || { MODEL_ERR="--model-provider $1 needs the $P_LABEL API key: YGG_UPSTREAM_API_KEY in the environment (never on the command line)"; return 1; }
  YGG_UPSTREAM_BASE_URL=$P_URL; YGG_UPSTREAM_STYLE=$P_STYLE; YGG_UPSTREAM_MODEL=${2:-$P_MODEL}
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

model_ask_key() { # PROVIDER — ask for PROVIDER's API key only (same words as model_step; shell var, not exported)
  model_preset "$1" || return 1
  model_input || return 1
  while :; do
    read -r -s -u "$MODEL_FD" -p "$P_LABEL API key (not shown): " YGG_UPSTREAM_API_KEY || return 1; echo
    YGG_UPSTREAM_API_KEY=${YGG_UPSTREAM_API_KEY%$'\r'}
    [ -n "$YGG_UPSTREAM_API_KEY" ] && break
  done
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
  local i p a also
  model_input || return 1
  model_menu "$@"
  while :; do
    read -r -u "$MODEL_FD" -p "Choose [1]: " a || return 1
    a=${a:-1}
    case $a in [0-9]|[0-9][0-9]) a=$((10#$a)); if [ "$a" -ge 1 ] && [ "$a" -le "$MODEL_N" ]; then break; fi ;; esac
  done
  MODEL_PROVIDER=''
  i=0; for p in $MODEL_LIST; do i=$((i + 1)); [ "$i" -eq "$a" ] && { MODEL_PROVIDER=$p; break; }; done
  [ "$MODEL_PROVIDER" = same ] && return 0
  model_preset "$MODEL_PROVIDER"
  if [ "$MODEL_PROVIDER" = other ]; then
    while :; do
      read -r -u "$MODEL_FD" -p "Address: " YGG_UPSTREAM_BASE_URL || return 1
      case $YGG_UPSTREAM_BASE_URL in http://?*|https://?*) break ;; esac
      echo "  The address starts with https:// (or http:// for a model on your own network)."
    done
    read -r -u "$MODEL_FD" -p "Kind openai|anthropic [openai]: " YGG_UPSTREAM_STYLE || return 1
    case $YGG_UPSTREAM_STYLE in anthropic) ;; *) YGG_UPSTREAM_STYLE=openai ;; esac
    while :; do read -r -u "$MODEL_FD" -p "Model: " YGG_UPSTREAM_MODEL || return 1; [ -n "$YGG_UPSTREAM_MODEL" ] && break; done
    read -r -s -u "$MODEL_FD" -p "Key (not shown; empty for a model on your own network): " YGG_UPSTREAM_API_KEY || return 1; echo
    return 0
  fi
  YGG_UPSTREAM_BASE_URL=$P_URL; YGG_UPSTREAM_STYLE=$P_STYLE
  model_ask_key "$MODEL_PROVIDER" || return 1
  also=''; for p in $P_MODELS; do [ "$p" = "$P_MODEL" ] || also="$also${also:+, }$p"; done
  read -r -u "$MODEL_FD" -p "Model [$P_MODEL]${also:+ (or $also)}: " YGG_UPSTREAM_MODEL || return 1
  YGG_UPSTREAM_MODEL=${YGG_UPSTREAM_MODEL:-$P_MODEL}
}
