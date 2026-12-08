"""The script-style voice tests (they exit 0 when green), each in its own process (conftest.py)."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import SCRIPTS

HERE = Path(__file__).parent


@pytest.mark.parametrize("script", SCRIPTS)
def test_script(script):
    r = subprocess.run([sys.executable, str(HERE / script)], cwd=HERE, capture_output=True, text=True, timeout=300, env=os.environ.copy())
    assert r.returncode == 0, f"{script} exit {r.returncode}\n{r.stdout[-4000:]}\n{r.stderr[-4000:]}"
