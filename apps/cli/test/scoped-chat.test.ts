import { test } from "node:test";
import assert from "node:assert/strict";
import { session, ok, limited } from "./session.js";

const notes = ok({ data: { note_id: "123", source: "web", content: "never print it" } });
const topics = ok({ list: [{ id: 1, id_alias: "demo", name: "demo", root_dir: { id: 20 } }] });
const stream = {
  wire: 'data: {"msg_type":1,"data":{"msg":"one"}}\n\ndata: {"msg_type":2,"data":{"msg":"two"}}\n\ndata: {"msg_type":3}\n\n',
};

test("scoped chat validates before sending, avoids implicit history and scopes the actual SSE request", (t) => {
  const { run } = session(t);
  const args = ["chat", "hello", "--note", "123", "--note", "123", "--kb", "1", "--json"];
  const preview = run([...args, "--dry-run"], [notes, topics]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.calls.every((c) => c.method === "GET"));
  assert.doesNotMatch(preview.stdout, /never print/);
  const r = run(args, [notes, topics, ok({ session: { id: "s" } }), stream]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json().answer, "onetwo");
  assert.equal(r.calls.length, 4);
  const body = r.calls[3].body;
  assert.equal(body.auto_scope, false);
  assert.equal(body.notes.select_all, false);
  assert.deepEqual(body.topics, { demo: { select_all: true } });
  assert.equal(body.selected_resources.length, 1);
  assert.equal(body.selected_resources[0].resource_id, "123");
  assert.equal(body.selected_resources[0].upstream, "US_NOTE");
  assert.equal(body.session_id, "s");
});
test("missing resources never silently widen chat scope or start an AI session", (t) => {
  const { run } = session(t);
  for (const [arg, value, reply] of [
    ["--note", "123", limited],
    ["--kb", "missing", topics],
    ["--note", "123", ok({})],
  ] as const) {
    const r = run(["chat", "hi", arg, value], [reply]);
    assert.equal(r.status, 1);
    assert.ok(r.calls.every((c) => c.method === "GET"));
  }
  const r = run(["chat", "hello", "--new", "--no-notes", "--scholar", "--json"], [ok({ id: "S" }), stream]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls[1].body.scholar, true);
  assert.equal(r.calls[1].body.notes.select_all, false);
});
