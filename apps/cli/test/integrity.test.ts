import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ok, session } from "./session.js";

const args = ["sync", "--out", "library", "--json"];
const list = ok({ list: [{ note_id: "42", version: 1 }], total_items: 1, has_more: false });
const detail = ok({ note_id: "42", content: "text" });
const auth = (uid: number) => ({
  BIJI_TOKEN: "mock." + Buffer.from(JSON.stringify({ uid })).toString("base64url") + ".fixture",
});
test("a backup is bound to the account as well as the selected topic", (t) => {
  const { run, root } = session(t);
  const first = run(args, [list, detail], auth(1000));
  assert.equal(first.status, 0, first.stderr);
  const file = join(root, "library", "manifest.json");
  const baseline = readFileSync(file, "utf8");
  const second = run(args, [ok({ list: [], has_more: false, total_items: 0 })], auth(2000));
  assert.equal(second.status, 1);
  assert.match(second.stderr, /account/);
  assert.equal(second.calls.length, 0);
  assert.equal(readFileSync(file, "utf8"), baseline);
});
test("missing pages or empty details cannot be reported as a complete backup", (t) => {
  const { run, root } = session(t);
  for (const responses of [
    [ok({ total_items: 3, list: [], has_more: false })],
    [ok({ total_items: 2, list: [{ note_id: "123" }], has_more: false }), ok({ note_id: "123", content: "one" })],
    [list, ok({ note_id: "42", attachments: [], content: " " })],
    [
      list,
      ok({
        note_id: "42",
        content: "text",
        attachments: [{ type: "audio", allow_download: 0, url: "https://data.biji.com/recording" }],
      }),
      { wire: "unexpected" },
    ],
  ]) {
    const r = run(args, responses);
    assert.equal(r.status, 1, r.stdout);
    assert.ok(!existsSync(join(root, "library", "manifest.json")));
    assert.ok(r.calls.length <= 2);
  }
});
test("a changed local HTML index is retained with the previous complete manifest", (t) => {
  const { root, run } = session(t);
  assert.equal(run(args, [list, detail]).status, 0);
  const dir = join(root, "library");
  const manifest = readFileSync(join(dir, "manifest.json"), "utf8");
  writeFileSync(join(dir, "index.html"), "local");
  const result = run(args, [ok({ list: [], has_more: false, total_items: 0 })]);
  assert.equal(result.status, 1);
  assert.equal(readFileSync(join(dir, "index.html"), "utf8"), "local");
  assert.equal(readFileSync(join(dir, "manifest.json"), "utf8"), manifest);
});

test("sync detects changes to previously unversioned notes rather than relying on ID alone", (t) => {
  const { run } = session(t);
  const page = ok({ list: [{ note_id: "42" }], has_more: false });
  const a = run(args, [page, detail]);
  const b = run(args, [page, ok({ note_id: "42", content: "change" })]);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(b.json().counts.saved, 1);
  assert.notEqual(a.json().items[0].path, b.json().items[0].path);
});
