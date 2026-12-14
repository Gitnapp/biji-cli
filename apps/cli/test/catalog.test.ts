import { test } from "node:test";
import assert from "node:assert/strict";
import { ok, session } from "./session.js";

const row = (id: string, day: number) => ({
  note_id: id,
  title: "n" + id,
  created_at: "2026-03-0" + day + "T00:00:00Z",
  edit_time: "2026-03-0" + (6 - day) + "T00:00:00Z",
});
test("list uses server cursor, filters half-open dates, deduplicates and sorts all pages", (t) => {
  const { run } = session(t);
  const r = run(
    [
      "list",
      "--all",
      "--since",
      "2026-03-02",
      "--until",
      "2026-03-04",
      "--sort",
      "created-asc",
      "--source",
      "web",
      "--type",
      "text",
      "--json",
    ],
    [
      ok({ list: [row("1", 1), row("3", 3)], has_more: true, next_cursor: "next+/" }),
      ok({ list: [row("3", 3), row("2", 2), row("4", 4)], has_more: false }),
    ],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    r.json().items.map((x: any) => x.note_id),
    ["2", "3"],
  );
  const params = new URL("https://example.test" + r.calls[1].path).searchParams;
  assert.equal(params.get("sort"), "create_asc");
  assert.equal(params.get("category"), "plain_text");
  assert.equal(params.get("sources"), "web");
  assert.equal(params.get("cursor"), "next+/");
});
test("list preserves 64-bit IDs, supports edit windows, reports cursor, refuses invalid dates", (t) => {
  const { run } = session(t);
  const r = run(
    ["list", "--time", "edited", "--since", "2026-03-02", "--limit", "1", "--json"],
    [
      {
        wire: '{"c":{"list":[{"note_id":1234567890123456789,"edit_time":1772409600}],"has_more":1,"next_cursor":"more"}}',
      },
    ],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json().items[0].note_id, "1234567890123456789");
  assert.equal(r.json().next_cursor, "more");
  for (const args of [
    ["--since", "2026-02-31"],
    ["--limit", "-1"],
    ["--time", "other"],
    ["--since", "2026-03-02", "--until", "2026-03-02"],
  ]) {
    const invalid = run(["list", ...args]);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.calls.length, 0);
  }
  const repeated = run(["list", "--all"], Array(2).fill(ok({ list: [row("1", 1)], has_more: true, next_cursor: "x" })));
  assert.equal(repeated.status, 1);
  assert.match(repeated.stderr, /stalled/);
});
