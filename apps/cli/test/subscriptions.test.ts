import { test } from "node:test";
import assert from "node:assert/strict";
import { appAuth, ok, session } from "./session.js";
const kb = ok({ list: [{ id: 55, id_alias: "work", root_dir: { id: 90 }, name: "work" }] });
const page = ok({ list: [{ id: 22, name: "fixture" }], total: 1 });
const api = (data: unknown) => ({ success: true, data });
for (const kind of ["blogger", "live"]) {
  const link = kind === "blogger" ? "https://www.douyin.com/user/example" : "https://www.dedao.cn/live/example";
  test(kind + " subscription supports preview and confirmed changes only in selected topic", (t) => {
    const { run } = session(t);
    const args = [kind, "follow", "work", link, "--json"];
    assert.equal(run(args).calls.length, 0);
    const dry = run([...args, "--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(dry.calls.length, 0);
    const create = run([...args, "-y"], [kb, ok({ id: 22 })]);
    assert.equal(create.status, 0, create.stderr);
    assert.deepEqual(create.calls[1].body, {
      topic_id: 55,
      link,
      type: kind === "blogger" ? "1" : "2",
      platform: kind === "blogger" ? "DOUYIN" : "DEDAO",
    });
    const remove = [kind, "unfollow", "work", "22", "--json"];
    assert.equal(run(remove).calls.length, 0);
    const bad = run([...remove, "-y"], [kb, ok({ list: [{ id: 44 }], total: 1 })]);
    assert.equal(bad.status, 1);
    assert.ok(bad.calls.every((x) => x.method === "GET"));
    const good = run([...remove, "-y"], [kb, page, ok({})]);
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.calls[2].method, "DELETE");
    assert.deepEqual(good.calls[2].body, { topic_id: 55, id: 22 });
  });
  test(kind + " OpenAPI pagination and details preserve IDs and never use web auth", (t) => {
    const { run } = session(t);
    const key = kind === "blogger" ? "bloggers" : "lives";
    const r = run(
      [kind, "list", "work", "--openapi", "--all", "--json"],
      [
        api({ [key]: [{ follow_id_str: "1234567890123456789" }], has_more: true }),
        api({ [key]: [{ follow_id_str: "3" }], has_more: false }),
      ],
      appAuth,
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json().count, 2);
    assert.equal(r.calls[1].headers.authorization, "mock-api");
    const detail = run(
      [kind, "detail", "work", "xyz", "--openapi", "--json"],
      [api({ post_summary: "text" })],
      appAuth,
    );
    assert.equal(detail.status, 0, detail.stderr);
    assert.match(detail.calls[0].path, kind === "blogger" ? /post_id=xyz/ : /live_id=xyz/);
    assert.equal(run([kind, "unfollow", "work", "22", "--openapi", "-y"], [], appAuth).calls.length, 0);
  });
}
test("blogger posts use the selected follow ID and topic", (t) => {
  const { run } = session(t);
  const r = run(["blogger", "posts", "work", "22", "--json"], [kb, ok({ posts: [{ post_id_alias: "p" }], total: 1 })]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls[1].body.follow_id, 22);
  assert.equal(r.calls[1].body.topic_id, 55);
  assert.equal(r.json().count, 1);
});
