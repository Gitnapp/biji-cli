import assert from "node:assert/strict";
import { test } from "node:test";
import { session, limited, ok } from "./session.js";

test("tag add preserves unrelated tags and reports failures without false success", (t) => {
  const { run } = session(t);
  const existing = { name: "keep", id: "7", type: "manual" };
  const r = run(
    ["tag", "add", "new", "1", "1", "2", "3", "--tag", "keep", "--json"],
    [
      ok({ data: { note_id: "1", tags: [existing] } }),
      ok([]),
      ok({ note_id: "2", tags: [existing, { id: "4", name: "new" }] }),
      limited,
    ],
  );
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 4);
  assert.deepEqual(r.calls[1].body.tags, [existing, { id: "0", name: "new", type: "manual" }]);
  assert.equal(r.json().changed, 1);
  assert.equal(r.json().skipped, 1);
  assert.equal(r.json().failed, 1);
});
test("tag preview offline, destructive confirmation, global and per-note removal differ", (t) => {
  const { run } = session(t);
  assert.equal(run(["tag", "delete", "100"]).calls.length, 0);
  assert.equal(run(["tag", "remove", "100", "123", "--dry-run", "--json"]).json().items[0].status, "planned");
  const drop = run(["tag", "remove", "100", "123", "-y"], [ok({})]);
  assert.equal(drop.status, 0, drop.stderr);
  assert.equal(drop.calls[0].path, "/voicenotes/web/notes/123/tags/100");
  assert.equal(drop.calls[0].method, "DELETE");
  const del = run(["tag", "delete", "100", "-y"], [ok({})]);
  assert.equal(del.calls[0].path, "/voicenotes/web/tags/100");
});
test("tag list, tag notes, tag creation and recycled-note query", (t) => {
  const { run } = session(t);
  const tags = run(
    ["tag", "list", "--all", "--json"],
    [ok({ data: { items: [{ id: "1" }], has_more: true } }), ok({ data: { items: [{ id: "2" }], has_more: false } })],
  );
  assert.equal(tags.json().count, 2);
  const r = run(
    ["tag", "notes", "1", "--all", "--json"],
    [ok({ list: [{ note_id: "42" }], has_more: 1 }), ok({ list: [], has_more: 0 })],
  );
  assert.match(r.calls[1].path, /since_note_id=42/);
  assert.equal(run(["tag", "create", "demo"], [ok({ data: { id: "1" } })]).calls[0].body.name, "demo");
  assert.equal(run(["recycle", "list", "--query", "old"], [ok({ list: [] })]).calls[0].body.search, "old");
  const w = run(["write", "hello", "--tag", "x", "--tag", "y"], [ok({ note_id: "42" })]);
  assert.deepEqual(w.calls[0].body.tags, [
    { id: "0", name: "x", type: "manual" },
    { id: "0", name: "y", type: "manual" },
  ]);
});

test("batch tagging stops on limits and rejects a mismatched note before writes", (t) => {
  const { run } = session(t);
  const r = run(["tag", "add", "topic", "1", "2", "3", "--json"], [ok({ note_id: "wrong", tags: [] }), limited]);
  assert.equal(r.status, 1);
  assert.deepEqual(
    r.calls.map((x) => x.method),
    ["GET", "GET"],
  );
  assert.equal(r.json().failed, 2);
  assert.equal(r.json().deferred, 1);
  assert.equal(r.json().items[2].status, "deferred");
});
