import assert from "node:assert/strict";
import { test } from "node:test";
import { session, ok, limited } from "./session.js";

const doc = {
  type: "doc",
  content: [
    { type: "image", attrs: { src: "fixture" } },
    { type: "table", content: [] },
    {
      type: "paragraph",
      content: [{ type: "text", text: "link", marks: [{ type: "link", attrs: { href: "https://example.test" } }] }],
    },
  ],
};
const note = {
  note_id: "123",
  prime_id: "x",
  title: "old",
  content: "link",
  json_content: JSON.stringify(doc),
  version: 7,
};

test("unknown submissions stay out of bulk retry and explicit retries preserve the operation ID", (t) => {
  const { run } = session(t);
  const id = run(["queue", "add", "https://example.test/lost", "--no-daemon", "--json"]).json().ids[0];
  const attempt = run(["queue", "worker", "--drain"], [{ transportError: true }]);
  assert.equal(attempt.calls.length, 1);
  assert.equal(JSON.parse(run(["queue", "show", id]).stdout).result.submission_unknown, true);
  assert.equal(run(["queue", "retry", "--all-failed", "--no-daemon", "--json"]).json().requeued, 0);
  assert.equal(run(["queue", "retry", id, "--no-daemon", "--json"]).json().requeued, 1);
  const next = run(["queue", "worker", "--drain"], [{ transportError: true }]);
  assert.match(attempt.calls[0].body.client_note_id, /^[a-f0-9-]{36}$/);
  assert.equal(next.calls[0].body.client_note_id, attempt.calls[0].body.client_note_id);
});

test("append preserves original TipTap nodes and title-only updates do not start an editor", (t) => {
  const { run } = session(t);
  const first = run(["edit", "123", "--append", "extra"], [ok({ data: note }), ok(note)]);
  assert.equal(first.status, 0, first.stderr);
  const sent = JSON.parse(first.calls[1].body.json_content);
  assert.deepEqual(sent.content.slice(0, 3), doc.content);
  assert.equal(sent.content.at(-1).content[0].text, "extra");
  const title = run(["edit", "123", "--title", "new"], [ok(note), ok(note)]);
  assert.equal(title.status, 0, title.stderr);
  assert.deepEqual(title.calls[1].body, { ...note, title: "new" });
  const malformed = run(["edit", "123", "--append", "extra"], [ok({ ...note, json_content: "{bad" })]);
  assert.equal(malformed.status, 1);
  assert.equal(malformed.calls.length, 1);
});

test("200 with a business error never counts as success or an empty list", (t) => {
  const { run } = session(t);
  for (const args of [
    ["write", "text", "--json"],
    ["get", "123", "--json"],
    ["search", "x"],
    ["chat", "list"],
    ["recycle", "list"],
    ["edit", "123", "--append", "text"],
  ]) {
    const res = run(args, args[0] === "edit" ? [ok(note), limited] : [limited]);
    assert.equal(res.status, 1, args.join(" "));
    assert.match(res.stderr, /40014/);
    assert.equal(res.stdout, "");
  }
  const diag = run(["doctor", "--json"], [limited], { BIJI_TOKEN: "mock" });
  assert.equal(diag.status, 1);
  assert.equal(diag.json().checks.find((c: any) => c.name === "API reach").level, "fail");
});

test("search accepts both response envelopes and rejects unrecognized ones", (t) => {
  const { run } = session(t);
  for (const body of [{ items: [note], total: 20 }, { data: { notes: [note], total: 20 } }]) {
    const r = run(["search", "test"], [ok(body)]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Found 20/);
    assert.match(r.stdout, /old/);
  }
  assert.equal(run(["search", "x"], [ok({ unknown: true })]).status, 1);
});

test("plain note commands reject incomplete success bodies without dumping their contents", (t) => {
  const { run } = session(t);
  for (const args of [
    ["get", "1", "--json"],
    ["write", "example", "--json"],
    ["write", "example"],
  ]) {
    const r = run(args, [ok({ detail: "private test fixture" })]);
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stdout + r.stderr, /private test fixture/);
  }
});
