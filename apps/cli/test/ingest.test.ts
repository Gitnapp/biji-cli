import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { appAuth, ok, session } from "./session.js";

const host = "https://example.oss-cn-hangzhou.aliyuncs.com";
const token = {
  host,
  accessid: "id",
  policy: "policy",
  signature: "sensitive",
  object_key: "key",
  callback: "cb",
  access_url: host + "/image.png",
  oss_content_type: "image/png",
};
const fileToken = {
  put_sign_url: host + "/upload?sign=sensitive",
  get_url: host + "/file",
  put_content_type: "text/plain",
  put_md5: "",
  put_callback: "cb",
};
const kb = ok({ list: [{ id_alias: "work", id: 55, root_dir: { id: 90 }, name: "work" }] });
const png = Buffer.from("89504e470d0a1a0a00000000", "hex");

test("web image recognition validates locally and sends no auth to storage", (t) => {
  const { run, root } = session(t);
  writeFileSync(join(root, "img.png"), png);
  const args = ["image", "img.png", "--ocr", "--json"];
  assert.equal(run([...args, "--dry-run"]).calls.length, 0);
  const r = run(
    args,
    [
      ok([token]),
      ok({}),
      { wire: 'data: {"msg_type":-1,"data":{"note_id":"17"}}\n\ndata: {"msg_type":1,"data":{"msg":"text"}}\n\n' },
    ],
    appAuth,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json().content, "text");
  assert.equal(r.json().note_id, "17");
  assert.equal(r.calls[1].headers.authorization, undefined);
  assert.equal(r.calls[1].body.at(-1), "file");
  assert.equal(r.calls[2].body.note_type, "img_text");
  assert.match(r.calls[2].body.content, /文字/);
  assert.doesNotMatch(r.stdout + r.stderr, /sensitive/);
  writeFileSync(join(root, "img.png"), "pretend");
  const invalid = run(args);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.calls.length, 0);
});

test("knowledge file upload uses signed PUT and real callback, never inserts failed uploads", (t) => {
  const { run, root } = session(t);
  writeFileSync(join(root, "doc.md"), "# Sample");
  const args = ["kb", "upload", "work", "doc.md", "--json"];
  const r = run(
    args,
    [kb, ok(fileToken), ok({ image: { path: host + "/result" } }), ok({ id: 42, status: "PROCESSING" })],
    appAuth,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls[2].method, "PUT");
  assert.equal(r.calls[2].headers.authorization, undefined);
  assert.equal(r.calls[3].body.directory_id, 90);
  assert.equal(r.calls[3].body.url, host + "/result");
  assert.equal(r.calls[3].body.file_type, "MD");
  assert.doesNotMatch(r.stdout, /sensitive/);
  const rejected = run(args, [kb, ok(fileToken), { wire: "blocked", status: 403 }]);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.calls.length, 3);
});

test("OpenAPI image handles the asynchronous task and preserves idempotency key", (t) => {
  const { run, root } = session(t);
  writeFileSync(join(root, "img.png"), png);
  const api = (data: unknown) => ({ success: true, data });
  const r = run(
    ["image", "img.png", "--openapi", "--request-id", "key1", "--json"],
    [
      api({ support_extensions: ["png"], max_size_bytes: 100 }),
      api(token),
      { wire: "OK" },
      api({ result: "accepted", tasks: [{ task_id: "t1" }] }),
      api({ status: "success", note_id: "123" }),
      api({ note: { note_id: "123", content: "recognized" } }),
    ],
    appAuth,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json().content, "recognized");
  assert.deepEqual(r.calls[2].body, [
    "key",
    "OSSAccessKeyId",
    "policy",
    "signature",
    "callback",
    "Content-Type",
    "file",
  ]);
  assert.equal(r.calls[3].body.client_request_id, "key1");
  assert.equal(r.calls[4].body.task_id, "t1");
});
test("OpenAPI document upload enforces capabilities and keeps OSS headers even if empty", (t) => {
  const { run, root } = session(t);
  writeFileSync(join(root, "sample.txt"), "test");
  const api = (data: unknown) => ({ success: true, data });
  const args = ["kb", "upload", "work", "sample.txt", "--openapi", "--directory", "99", "--json"];
  const cap = api({ formats: [{ extension: "TXT", max_size_bytes: 10 }] });
  const r = run(args, [cap, api(fileToken), { wire: "ok" }, api({ id_str: "123", status: "ready" })], appAuth);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls[2].headers["content-md5"], "");
  assert.equal(r.calls[3].body.url, fileToken.get_url);
  assert.equal(r.calls[3].body.directory_id, "99");
  const fail = run(args, [api({ formats: [{ extension: "TXT", max_size_bytes: 2 }] })], appAuth);
  assert.equal(fail.status, 1);
  assert.equal(fail.calls.length, 1);
});
