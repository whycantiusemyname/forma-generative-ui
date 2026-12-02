import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS))
import eval_dsl_bakeoff as bakeoff


class BehaviorTests(unittest.TestCase):
    def scores(self, task, nodes):
        for protocol in (bakeoff.FORM, bakeoff.SPEC):
            yield bakeoff.score(bakeoff.encode(nodes, protocol), protocol, task)

    def test_toggle(self):
        for op, expected in [
            ({"op": "set", "target": "extra", "value": False}, False),
            ({"op": "toggle", "target": "extra"}, True),
        ]:
            nodes = bakeoff.sample("form")
            next(n for n in nodes if n["type"] == "toggle")["props"]["on"]["change"] = (
                op
            )
            for result in self.scores("form", nodes):
                self.assertTrue(result["valid"])
                self.assertEqual(result["checks"]["toggle"], expected)
                self.assertEqual(result["complete"], expected)

    def test_wrong_row(self):
        nodes = bakeoff.sample("list")
        nodes[-1]["props"]["on"]["change"]["byId"] = "a"
        for result in self.scores("list", nodes):
            self.assertTrue(result["valid"])
            self.assertTrue(result["checks"]["filter"])
            self.assertFalse(result["checks"]["keyed_edit"])
            self.assertFalse(result["complete"])

    def test_collateral_edit(self):
        nodes = bakeoff.sample("list")
        nodes[-1]["props"]["on"]["change"] = {
            "op": "set",
            "target": "rows",
            "value": [
                {"id": "a", "name": "Changed by mistake"},
                {"id": "b", "name": "{{$value}}"},
            ],
        }
        for result in self.scores("list", nodes):
            self.assertTrue(result["valid"])
            self.assertFalse(result["checks"]["keyed_edit"])
            self.assertFalse(result["complete"])

    def test_revise_set(self):
        nodes = bakeoff.sample("revise")
        next(n for n in nodes if n["type"] == "button")["props"]["on"]["click"] = {
            "op": "set",
            "target": "details",
            "value": "{{!details}}",
        }
        for result in self.scores("revise", nodes):
            self.assertTrue(result["complete"])

    def test_offline_rescore(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            command = [
                sys.executable,
                str(TESTS / "eval_dsl_bakeoff.py"),
                "--output-dir",
                directory,
            ]
            subprocess.run(
                command + ["--mode", "dry-run"], check=True, capture_output=True
            )
            manifest = output / "bakeoff.json"
            before = json.loads(manifest.read_bytes())
            trial = next(
                r for r in before["trials"] if r["task"] == "card" and r["complete"]
            )
            raw = output / trial["raw_file"]
            raw.write_bytes(raw.read_bytes().replace(b"Sunny", b"Rain"))
            subprocess.run(
                command + ["--mode", "rescore", "--input-dir", directory],
                check=True,
                capture_output=True,
            )
            after = json.loads(manifest.read_bytes())
            self.assertEqual(after["mode"], "rescore")
            self.assertEqual(len(before["trials"]), len(after["trials"]))
            for old, new in zip(before["trials"], after["trials"], strict=True):
                if old is trial:
                    self.assertTrue(new["valid"])
                    self.assertFalse(new["complete"])
                else:
                    self.assertEqual(old, new)
