import re
import tempfile
import threading
import unittest
from contextlib import ExitStack
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import serve
from server import store
from server.config import APIConfig

EXPECTED_RUNNER_CSP = (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: blob:; font-src data:; connect-src 'none'; "
    "media-src data: blob:; worker-src 'none'; frame-ancestors 'self'; "
    "form-action 'none'; base-uri 'none'"
)


def parse_csp(header):
    directives = {}
    for part in header.split(";"):
        part = part.strip()
        if not part:
            continue
        tokens = part.split()
        directives[tokens[0]] = tokens[1:]
    return directives


class SandboxServerTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        folder = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.stack.enter_context(patch.object(store, "FILE", None))
        store.init(Path(folder) / "test.db")
        self.http = self.stack.enter_context(
            ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        )
        self.http.api = APIConfig(
            "openai", "gpt-test", "https://api.openai.com/v1/responses", ""
        )
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.thread.join)
        self.addCleanup(self.http.shutdown)

    def fetch(self, path):
        conn = HTTPConnection(*self.http.server_address, timeout=5)
        try:
            conn.request("GET", path)
            res = conn.getresponse()
            body = res.read()
            headers = {k.lower(): v for k, v in res.getheaders()}
            return res.status, headers, body
        finally:
            conn.close()

    def test_host_root_keeps_strict_script_src_and_adds_frame_src_self(self):
        status, headers, body = self.fetch("/")
        self.assertEqual(status, 200)
        self.assertIn(b"<div id=\"root\">", body)

        csp = headers.get("content-security-policy", "")
        directives = parse_csp(csp)
        self.assertEqual(directives.get("script-src"), ["'self'"])
        self.assertNotIn("'unsafe-inline'", directives.get("script-src", []))
        self.assertNotIn("'unsafe-eval'", directives.get("script-src", []))
        self.assertEqual(directives.get("frame-src"), ["'self'"])
        self.assertEqual(directives.get("object-src"), ["'none'"])
        self.assertEqual(directives.get("base-uri"), ["'none'"])
        self.assertEqual(directives.get("frame-ancestors"), ["'self'"])

    def test_sandbox_runner_route_returns_exact_isolated_csp_and_headers(self):
        status, headers, body = self.fetch("/sandbox/runner.html")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "text/html; charset=utf-8")
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(headers.get("referrer-policy"), "no-referrer")
        self.assertEqual(
            headers.get("content-security-policy"),
            EXPECTED_RUNNER_CSP,
        )

        directives = parse_csp(headers["content-security-policy"])
        self.assertEqual(directives.get("default-src"), ["'none'"])
        self.assertEqual(directives.get("connect-src"), ["'none'"])
        self.assertEqual(directives.get("worker-src"), ["'none'"])
        self.assertEqual(directives.get("frame-ancestors"), ["'self'"])
        self.assertEqual(directives.get("form-action"), ["'none'"])
        self.assertEqual(directives.get("base-uri"), ["'none'"])
        self.assertEqual(directives.get("script-src"), ["'unsafe-inline'"])

        text = body.decode("utf-8")
        self.assertIn("forma-sandbox:ready", text)
        self.assertIn("forma-sandbox:init", text)
        self.assertIn("forma-sandbox:reset", text)
        self.assertIn("forma-sandbox:state", text)
        self.assertIn("FormaSandbox", text)

    def test_sandbox_runner_html_is_offline_with_no_external_urls_or_eval(self):
        runner_path = serve.PUBLIC / "sandbox-runner.html"
        self.assertTrue(runner_path.is_file())
        html = runner_path.read_text(encoding="utf-8")

        self.assertIsNone(
            re.search(r"https?://", html, re.IGNORECASE),
            "sandbox-runner.html must not contain external http/https URLs",
        )
        self.assertIsNone(
            re.search(r"<script[^>]+src=", html, re.IGNORECASE),
            "sandbox-runner.html must not load external scripts",
        )
        self.assertIsNone(
            re.search(r"<link[^>]+href=", html, re.IGNORECASE),
            "sandbox-runner.html must not load external stylesheets/links",
        )
        self.assertIsNone(
            re.search(r"\bnew\s+Function\s*\(|\beval\s*\(", html),
            "sandbox-runner.html must not rely on unsafe-eval APIs",
        )


if __name__ == "__main__":
    unittest.main()
