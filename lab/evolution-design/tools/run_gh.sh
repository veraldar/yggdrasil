#!/bin/bash
# sequential, paced (one search request every 21 s): first all signatures for 2026-11, then the monthly Claude series
cd ~/Work/evolution-architect
python3 tools/gh_series.py probe/gh-sigs-2026-11.json 2026-11 2026-11 1 \
  'claude=Co-Authored-By: Claude' 'anthropic_mail=noreply@anthropic.com' 'claudecode_line=Generated with Claude Code' \
  'copilot=Co-authored-by: Copilot' 'cursor=Co-authored-by: Cursor' 'codex=Co-authored-by: Codex' \
  'gemini=Co-authored-by: Gemini' 'aider=Co-authored-by: aider' 'opencode=Co-authored-by: opencode' \
  'amp=Co-authored-by: Amp' 'openhands=Co-authored-by: openhands' 'any_coauthor=Co-authored-by' > probe/gh-sigs.log 2>&1
python3 tools/gh_series.py probe/gh-claude-series.json 2025-01 2026-11 1 'claude=Co-Authored-By: Claude' > probe/gh-series.log 2>&1
python3 tools/gh_series.py probe/gh-claude-series.json 2023-01 2024-12 3 'claude=Co-Authored-By: Claude' >> probe/gh-series.log 2>&1
echo done >> probe/gh-series.log
