import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { beforeEach, test, type TestContext } from "node:test";
import { MemoryAuthStorage, setAuthStorage, uploadLocalMedia } from "@gitnapp/biji-client";

beforeEach(() => setAuthStorage(new MemoryAuthStorage()));

function fixture(t: TestContext, name: string, bytes: Buffer) {
  const dir = mkdtempSync(join(tmpdir(), "biji-upload-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, name);
  writeFileSync(file, bytes);
  return file;
}

for (const [name, kind, uploaded] of [["clip.mp4", "video", false], ["podcast.m4a", "audio", true]] as const) {
  test(`upload ${kind} keeps signed metadata and ${uploaded ? "skips cached" : "streams"} PUT`, async (t) => {
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 5, "test");
    const file = fixture(t, name, bytes);
    const md5 = createHash("md5").update(bytes).digest("base64");
    const signal = new AbortController().signal;
    const calls: string[] = [];
    t.mock.method(require("node:https"), "request", (url: string, init: RequestInit) => {
      calls.push("PUT");
      assert.equal(url, "https://example.test/upload");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("content-md5"), md5);
      assert.equal(headers.get("x-oss-callback"), "callback");
      assert.equal(headers.get("content-length"), String(bytes.length));
      assert.equal(headers.has("authorization"), false);
      assert.equal(init.signal, signal);
      const hash = createHash("md5");
      let chunks = 0;
      return new Writable({
        write(chunk, _, done) { hash.update(chunk); chunks++; done(); },
        final(done) {
          assert.ok(chunks > 1);
          assert.equal(hash.digest("base64"), md5);
          this.emit("response", Object.assign(Readable.from(["ok"]), { statusCode: 200 }));
          done();
        },
      });
    });
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      calls.push(init.method!);
      assert.equal(init.signal, signal);
      if (url.endsWith(`/local_${kind}/token`)) {
        assert.deepEqual(JSON.parse(String(init.body)), {
          local_name: name, type: name.split(".")[1], duration_ms: 3000, md5, size_byte: bytes.length,
        });
        return Response.json({ c: { file_id: "f1", is_uploaded: uploaded, token_info: {
          put_sign_url: "https://example.test/upload", put_md5: md5, put_callback: "callback",
          put_content_type: "application/octet-stream", get_url: "https://example.test/media",
        } } });
      }
      assert.ok(url.endsWith(`/stream_on_local_${kind}`));
      const body = JSON.parse(String(init.body));
      assert.equal(body.file_id, "f1");
      assert.equal(body.attachments[0].duration, 3000);
      return new Response('data: {"msg_type":-1,"data":{"note_id":"123"}}\n\ndata: {"msg_type":1,"data":{"msg":"ok"}}\n\n');
    });
    const ids: string[] = [];
    const result = await uploadLocalMedia(file, { duration_ms: 3000, signal, onNoteId: id => ids.push(id) });
    assert.deepEqual(ids, ["123"]);
    assert.equal(result.content, "ok");
    assert.deepEqual(calls, uploaded ? ["POST", "POST"] : ["POST", "PUT", "POST"]);
  });
}

test("invalid or aborted uploads never request a token", async (t) => {
  const post = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected network"); });
  const file = fixture(t, "clip.mp3", Buffer.from("media"));
  for (const duration_ms of [-1, 1.2, NaN]) {
    await assert.rejects(uploadLocalMedia(file, { duration_ms }), /duration/i);
  }
  await assert.rejects(uploadLocalMedia(file, { signal: AbortSignal.abort() }), /abort/i);
  await assert.rejects(uploadLocalMedia(fixture(t, "empty.mp3", Buffer.alloc(0))), /empty/i);
  assert.equal(post.mock.callCount(), 0);
});

for (const failure of ["changed", "rejected", "aborted"]) {
  test(`${failure} media does not start analysis`, async (t) => {
    const file = fixture(t, "clip.mp3", Buffer.alloc(512 * 1024));
    const controller = new AbortController();
    const post = t.mock.method(globalThis, "fetch", async () => {
      if (failure === "changed") writeFileSync(file, "edit");
      return Response.json({ c: { file_id: "f1", token_info: { put_sign_url: "https://example.test/test" } } });
    });
    const put = t.mock.method(require("node:https"), "request", () => new Writable({
      write(_, __, done) {
        if (failure === "aborted") controller.abort();
        done();
      },
      final(done) {
        this.emit("response", Object.assign(Readable.from(["private response"]), { statusCode: 403 }));
        done();
      },
    }));
    const reason = failure === "changed" ? /changed/ : failure === "rejected" ? /HTTP 403$/ : /abort/i;
    await assert.rejects(uploadLocalMedia(file, { signal: controller.signal }), reason);
    assert.equal(post.mock.callCount(), 1);
    assert.equal(put.mock.callCount(), failure === "changed" ? 0 : 1);
  });
}
