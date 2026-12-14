import assert from "node:assert/strict";
import { test } from "node:test";
import { appAuth, limited, ok, session } from "./session.js";

test("global search requests separate scopes and reports partial failures", (t) => {
  const { run } = session(t);
  const data = [
    ok({ items: [{ note_id: "77", title: "demo" }] }),
    ok({ recommend_file_list: { resources: [{ id: "1" }] } }),
    ok({ recommend_topic_list: [{ id_alias: "t" }] }),
    ok({ items: [{ id: "w" }] }),
    ok({ items: [{ session_id: "s" }] }),
    ok({ topics: [{ id: "book" }] }),
  ];
  const args = ["search", "a+b", "--scope", "all", "--json"];
  const r = run(args, data);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json().items.length, 6);
  assert.equal(r.calls.length, 6);
  assert.ok(r.calls.every((c) => c.path.includes("a%2Bb")));
  assert.equal(r.calls[5].headers["x-topic-scope"], "BOOKSPACE");
  const partial = run(args, [limited, ...data.slice(1)]);
  assert.equal(partial.status, 1);
  assert.equal(partial.json().errors[0].scope, "notes");
  assert.equal(partial.json().items.length, 5);
});

test("semantic lookup uses only OpenAPI auth and preserves partial and snippet semantics", (t) => {
  const { run } = session(t);
  const args = ["search", "research", "--semantic", "--topic", "kbA", "--limit", "4", "--json"];
  const r = run(
    args,
    [
      {
        success: true,
        data: {
          partial: true,
          warnings: [{ type: "omitted" }],
          results: [
            { note_type: "NOTE", note_id: "42", content: "excerpt" },
            { note_type: "FILE", content: "doc" },
          ],
        },
      },
    ],
    appAuth,
  );
  assert.equal(r.status, 0, r.stderr);
  const c = r.calls[0];
  assert.equal(c.path, "/open/api/v1/resource/recall/knowledge");
  assert.equal(c.headers.authorization, appAuth.BIJI_API_KEY);
  assert.equal(c.headers["x-client-id"], appAuth.BIJI_CLIENT_ID);
  assert.deepEqual(c.body, { query: "research", top_k: 4, topic_id: "kbA" });
  assert.equal(r.json().is_exhaustive, false);
  assert.equal(r.json().partial, true);
  assert.equal(r.json().results[1].note_id, undefined);
  const denied = run(args);
  assert.equal(denied.calls.length, 0);
  assert.match(denied.stderr, /BIJI_API_KEY/);
  assert.equal(run(["search", "x", "--semantic", "--limit", "11"], [], appAuth).calls.length, 0);
  const failed = run(args, [{ success: false, error: { code: "denied", message: "private" } }], appAuth);
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.stderr, /private|mock-api|mock-web/);
});
