import json
import threading
import unittest

from server.tools import (
    LIMIT, ResultAdapter, ToolExecutor, ToolRegistry, ToolSpec,
    adapt_web_search_result, create_default_registry,
)
from server.web_search import SearchEvidence


class ToolTests(unittest.TestCase):
    def setUp(self):
        self.registry = create_default_registry()
        self.executor = ToolExecutor(self.registry)

    def register(self, name, handler, permission="auto"):
        spec = ToolSpec(name, "description", {"type": "object", "properties": {}},
                        permission, 1, handler)
        self.registry.register(spec)
        return spec

    def test_registry(self):
        spec = self.register("probe", lambda a: a)
        with self.assertRaises(ValueError):
            self.registry.register(spec)
        declaration, = self.registry.describe_for_model(["probe"])
        self.assertEqual(declaration["function"]["parameters"], spec.parameters)
        self.assertIn("probe", self.registry.describe_for_model(text=True))
        self.assertEqual(ToolExecutor(ToolRegistry()).execute("x", {})["status"], "error")

    def test_validation(self):
        schema = {"type": "object", "properties": {
            "v": {"type": "integer", "minimum": 1, "maximum": 9},
            "s": {"type": "string", "maxLength": 2, "enum": ["ok", "large"]},
            "a": {"type": "array", "maxItems": 1}}, "required": ["v"]}
        self.registry.register(ToolSpec("probe", "x", schema, "auto", 1, lambda a: a))
        for args in [{}, {"v": True}, {"v": 10}, {"v": 0}, {"v": 1, "s": "large"},
                     {"v": 1, "s": "no"}, {"v": 1, "a": [1, 2]}, {"v": 1, "extra": 0},
                     {"v": 1, "a": [{"__proto__": 0}]}]:
            with self.subTest(args=args):
                self.assertEqual(self.executor.execute("probe", args)["error"], "invalid_arguments")

    def test_permission(self):
        seen = []
        self.register("blocked", seen.append, "denied")
        self.register("sensitive", seen.append, "confirm")
        self.assertEqual(self.executor.execute("blocked", {}, confirmed=True)["error"], "permission_denied")
        pending = self.executor.execute("sensitive", {}, confirmed=1)
        self.assertEqual(pending["status"], "confirmation_required")
        self.assertTrue(pending["confirmationToken"])
        self.assertEqual(seen, [])
        self.assertTrue(self.executor.execute("sensitive", {}, confirmed=True)["ok"])
        self.assertEqual(seen, [{}])

    def test_clock(self):
        result = self.executor.execute("clock_convert", {"iso": "1970-01-01T08:00:00", "from_zone": "+08:00"})
        self.assertEqual(result["data"]["timestamp"], 0)
        result = self.executor.execute("clock_convert", {"timestamp": 0, "to_zone": "-05:00"})
        self.assertEqual(result["data"]["iso"], "1969-12-31T19:00:00-05:00")

    def test_units(self):
        for src, value, dst, expected in [("F", 32, "C", 0), ("km", 1, "m", 1000),
                                          ("lb", 1, "kg", .45359237), ("KiB", 1, "B", 1024),
                                          ("km/h", 36, "m/s", 10)]:
            result = self.executor.execute("unit_convert", {"from": src, "value": value, "to": dst})
            self.assertAlmostEqual(result["data"]["value"], expected)

    def test_dataset(self):
        args = {"records": [{"g": "b", "v": 999}, {"g": "a", "v": 2}, {"g": "a", "v": 6}],
                "where": {"g": "a"}, "groupBy": "g", "field": "v"}
        result = self.executor.execute("dataset_query", args)
        self.assertEqual(result["data"], {"matched": 2, "summary": [
            {"group": "a", "sum": 8, "mean": 4, "min": 2, "max": 6, "count": 2}]})
        self.assertEqual(result["entities"][1]["record"], args["records"][2])
        self.assertEqual(result["entities"], self.executor.execute("dataset_query", args)["entities"])

    def test_adapters(self):
        evidence = SearchEvidence()
        evidence.source({"url": "https://example.org", "title": "home"})
        raw = evidence.result("")
        raw["sources"].append({"url": "javascript:void(0)"})
        result = adapt_web_search_result(raw)
        web, = result["entities"]
        self.assertEqual((web["domain"], web["type"]), ("example.org", "WebRef"))
        self.assertEqual(result["sources"], raw["sources"][:1])
        for kind, field in [("BusinessRef", "address"), ("FileRef", "mime")]:
            entity, = ResultAdapter.adapt({"entities": [{"type": kind, field: "x", "password": "secret"}]})["entities"]
            self.assertEqual(entity[field], "x")
            self.assertNotIn("password", entity)

    def test_failure_boundaries(self):
        def fail(_):
            raise RuntimeError("private key")
        self.register("bad", fail)
        result = self.executor.execute("bad", {})
        self.assertEqual(result["error"], "tool_failed")
        self.assertNotIn("private key", str(result))
        self.register("big", lambda _: "大" * 40000)
        result = self.executor.execute("big", {})
        self.assertEqual(result["error"], "result_too_large")
        self.assertLessEqual(len(json.dumps(result).encode()), LIMIT)
        event = threading.Event()
        self.register("slow", lambda _: event.wait(2))
        try:
            self.assertEqual(self.executor.execute("slow", {}, timeout_s=.01)["error"], "timeout")
        finally:
            event.set()
