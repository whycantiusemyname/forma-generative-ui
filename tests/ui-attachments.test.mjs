import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/chat-shell.jsx"], bundle: true, format: "esm", write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const { bytesToBase64, inferAttachmentMime, appendAttachment } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);

test("base64 matches standard encoding at the image size limit and chunk boundaries", () => {
  const bytes = Uint8Array.from({ length: 5 * 1024 ** 2 }, (_, i) => i % 256);
  for (const n of [0, 1, 8191, 8192, 8193, bytes.length]) {
    const data = bytes.subarray(0, n);
    assert.equal(bytesToBase64(data), Buffer.from(data).toString("base64"));
  }
});

test("MIME prefers a supported browser type and falls back for text extensions", () => {
  for (const [name, mime] of [
    ["a.MD", "text/markdown"], ["a.txt", "text/plain"],
    ["a.CSV", "text/csv"], ["a.json", "application/json"],
  ]) assert.equal(inferAttachmentMime({ name, type: "" }), mime);
  assert.equal(inferAttachmentMime({ name: "a.txt", type: "image/png" }), "image/png");
  assert.throws(() => inferAttachmentMime({ name: "a.txt", type: "text/html" }));
  assert.throws(() => inferAttachmentMime({ name: "unknown", type: "" }));
});

test("pending attachments keep insertion order, deduplicate IDs and stop at four", () => {
  const list = ["a", "b", "a", "c", "d", "e"].reduce(
    (items, id) => appendAttachment(items, { id }), [],
  );
  assert.deepEqual(list.map((item) => item.id), ["a", "b", "c", "d"]);
});

test("the chat application bundles into a temporary directory", async () => {
  const createdRoot = await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(join(".tmp", "ui-attachments-"));
  try {
    const outfile = join(dir, "app.js");
    await build({
      entryPoints: ["src/app.jsx"], bundle: true, outfile,
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
    });
    assert.ok((await stat(outfile)).size > 0);
  } finally {
    await rm(dir, { recursive: true });
    if (createdRoot) await rmdir(".tmp");
  }
});
