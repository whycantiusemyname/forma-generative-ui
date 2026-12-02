import base64
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server.attachments import AttachmentCache, IMAGE_LIMIT, TEXT_LIMIT, parse_attachment, to_model_parts
from server.config import load_config
from server.providers import build_request, normalize_sse_event, normalize_stream


PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aF8AAAAASUVORK5CYII=")


class ProviderTests(unittest.TestCase):
    def config(self, provider, **values):
        with tempfile.TemporaryDirectory() as folder, patch.dict(
            os.environ, {"FORMA_PROVIDER": provider, **values}, clear=True
        ):
            return load_config(Path(folder) / ".env")

    def test_config(self):
        for provider, default in (("anthropic", "claude-sonnet-4-5"), ("gemini", "gemini-2.5-flash"),
                                  ("ollama", "qwen2.5:14b")):
            with self.subTest(provider=provider):
                api = self.config(provider, OPENAI_API_KEY="other")
                self.assertEqual((api.model, api.key), (default, ""))
                prefix = provider.upper()
                api = self.config(provider, **{prefix + "_MODEL": "custom", prefix + "_BASE_URL": "https://local/v1/"})
                self.assertEqual(api.model, "custom")
                self.assertTrue(api.endpoint.startswith("https://local/v1/"))
                if provider != "ollama":
                    with self.assertRaisesRegex(RuntimeError, prefix + "_API_KEY"):
                        build_request(api, "", [], "low")
        self.assertEqual(self.config("openai", OPENAI_MODEL="custom").model, "custom")
        with self.assertRaises(ValueError):
            self.config("invalid")

    def test_request_and_parts(self):
        turns = [{"role": "assistant", "content": "before"}, {"role": "user", "content": "describe"}]
        image = parse_attachment("p.png", "image/png", PNG)
        doc = parse_attachment("note.md", "text/markdown", b"# title")
        for provider in ("openai", "deepseek", "anthropic", "gemini", "ollama"):
            with self.subTest(provider=provider):
                api = self.config(provider, **({} if provider == "ollama" else {provider.upper() + "_API_KEY": "key"}))
                request = build_request(api, "rules", turns, "medium", "off", [image, doc])
                body = json.loads(request.data)
                headers = dict((k.lower(), v) for k, v in request.header_items())
                parts = to_model_parts([image, doc], provider)
                self.assertIn("# title", parts[1]["text"])
                if provider == "gemini":
                    self.assertEqual(headers["x-goog-api-key"], "key")
                    self.assertTrue(request.full_url.endswith("gemini-2.5-flash:streamGenerateContent?alt=sse"))
                    self.assertEqual(body["contents"][0]["role"], "model")
                    self.assertEqual(body["contents"][1]["parts"][1:], parts)
                    self.assertEqual(base64.b64decode(parts[0]["inlineData"]["data"]), PNG)
                    continue
                self.assertTrue(body["stream"])
                messages = body.get("messages", body.get("input"))
                self.assertEqual(messages[-1]["content"][1:], parts)
                if provider == "anthropic":
                    self.assertTrue(request.full_url.endswith("/v1/messages"))
                    self.assertEqual(headers["x-api-key"], "key")
                    self.assertIn("anthropic-version", headers)
                    self.assertEqual(base64.b64decode(parts[0]["source"]["data"]), PNG)
                elif provider == "ollama":
                    self.assertEqual(request.full_url, "http://127.0.0.1:11434/v1/chat/completions")
                    self.assertNotIn("authorization", headers)
                    self.assertEqual(parts[0]["image_url"]["url"], image.dataUrl)
                else:
                    self.assertTrue(request.full_url.endswith("/responses"))
                    self.assertEqual(headers["authorization"], "Bearer key")
                    self.assertEqual(parts[0], {"type": "input_image", "image_url": image.dataUrl})
                    self.assertEqual(body["reasoning"]["effort"], "high" if provider == "deepseek" else "medium")
        self.assertEqual(turns[-1]["content"], "describe")

    def test_streams(self):
        responses = [("response.output_text.delta", {"delta": "hi"}),
                     ("response.completed", {"response": {"usage": {"input_tokens": 7}}})]
        cases = {
            "openai": responses, "deepseek": responses,
            "anthropic": [("message_start", {"message": {"usage": {"input_tokens": 7}}}),
                          ("content_block_delta", {"delta": {"text": "hi"}}), ("message_stop", {})],
            "gemini": [("", {"candidates": [{"content": {"parts": [{"text": "hi"}]}, "finishReason": "STOP"}],
                             "usageMetadata": {"promptTokenCount": 7}})],
            "ollama": [("", {"choices": [{"delta": {"content": "hi"}, "finish_reason": "stop"}]}),
                       ("", {"choices": [], "usage": {"prompt_tokens": 7}}), ("", "[DONE]")],
        }
        for provider, packets in cases.items():
            with self.subTest(provider=provider):
                delta = {"type": "delta", "text": "hi"}
                self.assertEqual(list(normalize_stream(provider, packets)), [delta, {"type": "completed", "input_tokens": 7}])
                self.assertIn(delta, [normalize_sse_event(provider, *p) for p in packets])
                self.assertEqual(normalize_sse_event(provider, "", {}), {"type": "ignore"})
                self.assertEqual(normalize_sse_event(provider, "error", {"error": {"message": "bad"}}),
                                 {"type": "error", "message": "bad"})


class AttachmentTests(unittest.TestCase):
    def test_rejections(self):
        for name, mime, data in [
            ("a.png", "image/png", b"<svg/>"), ("a.html", "image/gif", b"<html/>"),
            ("a.svg", "image/svg+xml", b"<svg/>"), ("a.png", "image/png", bytes(IMAGE_LIMIT + 1)),
            ("a.txt", "text/plain", bytes(TEXT_LIMIT + 1)), ("a.json", "application/json", b'"\\ud800"'),
            ("../a", "text/plain", b"x"), ("..\\a", "text/plain", b"x"), ("a:b", "text/plain", b"x"),
            ("\udc00", "text/plain", b"x"), ("a.md", "text/markdown", b"\xff"),
        ]:
            with self.subTest(name=name, mime=mime), self.assertRaises(ValueError):
                parse_attachment(name, mime, data)

    def test_document_previews_and_cache(self):
        cache = AttachmentCache(1)
        record = cache.put("a.csv", "text/csv", b"name,n\nx,1\n" + b"y,2\n" * 50)
        self.assertEqual(record.preview["header"], ["name", "n"])
        self.assertEqual(len(record.preview["rows"]), 50)
        self.assertIn("51 rows", record.summary)
        doc = cache.put("a.json", "application/json", b'{"x": 1}')
        self.assertEqual(doc.summary, "object, 1 keys")
        self.assertEqual(doc.id, parse_attachment("a.json", "application/json", b'{"x": 1}').id)
        with self.assertRaises(KeyError):
            cache.get(record.id)
        self.assertEqual(cache.get(doc.id), doc)
        cache.clear()
        with self.assertRaises(KeyError):
            cache.get(doc.id)
        md = parse_attachment("a.md", "text/markdown", b"# title")
        self.assertEqual((md.kind, md.preview, md.summary), ("text", "# title", "7 characters"))
