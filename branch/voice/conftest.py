# pytest for branch/voice:  cd branch/voice && uv run --with pytest pytest -q
# (pytest is not a dependency of the agent: `--with` brings it for the run only.)
# The script-style tests (checks at module level, then sys.exit) run as their own process, one
# pytest item each (test_scripts.py). test_bridge.py talks to a real opencode on 127.0.0.1:4096 —
# never collected.
SCRIPTS = ["test_no_resend.py", "test_repeat_turn.py", "test_keyword_buffer.py", "test_owner_mark.py", "test_duplex.py", "test_mute.py", "test_turn_push.py"]
collect_ignore = ["test_bridge.py", *SCRIPTS]
