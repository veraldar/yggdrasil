#!/usr/bin/env bash
# Download the edge voice models (once). ~200MB total. MIT/Apache-licensed.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p models && cd models

# YGG_VOICE_MODELS_URL: another place for the same files (a mirror, or the onboarding walk's offline world);
# it holds asr-models/ and tts-models/ like the GitHub release does. Default: sherpa-onnx's own releases.
base="${YGG_VOICE_MODELS_URL:-https://github.com/k2-fsa/sherpa-onnx/releases/download}"
base="${base%/}"
asr="$base/asr-models"
tts="$base/tts-models"

fetch() { # url
  local f; f="$(basename "$1")"
  [ -e "${f%.tar.bz2}" ] && { echo "have $f"; return; }
  echo "get $f"
  curl -fL --retry 3 -o "$f" "$1"
  case "$f" in
    *.tar.bz2)
      # Minimal Linux images (Debian 12, etc.) often lack the bzip2 binary; Python's stdlib bz2 works everywhere.
      if command -v bzip2 >/dev/null 2>&1; then
        tar xjf "$f" && rm -f "$f" || { rm -rf "${f%.tar.bz2}" "$f"; return 1; }
      else
        python3 -c 'import sys, tarfile; tarfile.open(sys.argv[1], "r:bz2").extractall(".")' "$f" && rm -f "$f" || { rm -rf "${f%.tar.bz2}" "$f"; return 1; }
      fi
      ;;
  esac
}

fetch "$asr/sherpa-onnx-whisper-tiny.en.tar.bz2"
fetch "$asr/silero_vad.onnx"
fetch "$tts/vits-piper-fr_FR-siwis-low.tar.bz2"
fetch "$tts/vits-piper-en_US-lessac-low.tar.bz2"

echo "models ready:"
ls -1
