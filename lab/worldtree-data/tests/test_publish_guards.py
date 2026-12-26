"""12-26: a cut-down World Bank answer is not stored; the alarm names a refused upload at once; the payload limit has both arms."""
import datetime as dt
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from wt import fetch as F

HERE = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("stale_alarm", HERE / "scripts" / "stale-alarm.py")
SA = importlib.util.module_from_spec(spec)
spec.loader.exec_module(SA)
META = {"worldbank": {"attribution": "WB", "license": "CC BY 4.0", "license_url": "x"}}


def wb(total):
    return json.dumps([{"page": 1, "total": total, "lastupdated": "2026-12-16"}, []]).encode()


class TestShortAnswer(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        r = Path(self.tmp.name)
        for name in ("root", "rel"):
            p = mock.patch.object(F, name, (lambda: r) if name == "root" else (lambda q: str(Path(q).relative_to(r))))
            p.start()
            self.addCleanup(p.stop)
        self.d = r / "raw" / "worldbank" / "SP.POP.TOTL"
        self.d.mkdir(parents=True)

    def put(self, total, day):
        t = dt.datetime(2026, 12, day, 13, 0, tzinfo=dt.timezone.utc)
        F.store("worldbank", "SP.POP.TOTL", self.d, self.d / "fetch-log.csv", {}, META,
                [{"ext": "json", "url": "u", "final_url": "u", "status": 200, "ctype": "j", "t": t, "body": wb(total)}])
        return [F.wb_total(p.read_bytes()) for p in sorted(self.d.glob("*Z.json"))]

    def test_short_kept_out_full_kept_in(self):
        self.assertEqual(self.put(17556, 22), [17556])          # first ever: stored
        self.assertEqual(self.put(1330, 23), [17556])           # the 12-23 answer: refused
        self.assertIn("short answer: 1330 rows, 17556 kept", (self.d / "fetch-log.csv").read_text())
        self.assertEqual(self.put(17822, 24), [17556, 17822])   # a normal update: stored
        self.assertEqual(self.put(15000, 25), [17556, 17822, 15000])  # a small revision (84 %): stored


class TestAlarm(unittest.TestCase):
    def run_alarm(self, log, age_h):
        up = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=age_h)).strftime("%Y-%m-%dT%H:%M:%SZ")
        seen = []

        def get(url, timeout=20):
            return {"updated": up} if url == SA.URL else [{"id": "m", "title": "[MAIN]"}]

        class R:
            def read(self):
                return b""

        with tempfile.TemporaryDirectory() as t:
            cwd = os.getcwd()
            os.chdir(t)
            try:
                Path("nightly.log").write_text(log)
                with mock.patch.object(SA, "get", get), mock.patch.object(
                        SA.urllib.request, "urlopen", lambda req, timeout=0: (seen.append(req.data.decode()), R())[1]):
                    return SA.main(), "".join(seen)
            finally:
                os.chdir(cwd)

    def test_arms(self):
        ref = "=== nightly B\npublish: data payload 9 B ≥ 8 B — refusing\n"
        code, msg = self.run_alarm(ref, 24.1)
        self.assertEqual(code, 1)
        self.assertIn("The upload refused: publish: data payload 9 B", json.loads(msg)["parts"][0]["text"])
        self.assertEqual(self.run_alarm(ref + "=== nightly C\npublished: x\n", 0.1), (0, ""))  # last night's refusal is over
        code, msg = self.run_alarm("=== nightly C\n", 48)
        self.assertEqual(code, 1)
        self.assertIn("No gate failed", msg)


if __name__ == "__main__":
    unittest.main()
