import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ok, session } from "./session.js";
const kb = ok({ list: [{ id_alias: "work", id: 55, root_dir: { id: 90 }, name: "work" }] });
const directory = { id: 100, name: "reports" };
const root = ok({ directories: [directory], resources: [], has_next: false });
const doc = (id: number, name: string, allow = true) => ({
  id,
  resource_type: "FILE",
  resource_file_meta_data: {
    name,
    allow_download: allow,
    source_file_url: "https://example.oss-cn-shanghai.aliyuncs.com/demo?Signature=hidden",
  },
});
test("KB folders use the owning topic, prevent root deletion, and require explicit confirmation", (t) => {
  const { run } = session(t);
  const dir = ["kb", "dir"];
  const ls = run([...dir, "list", "work", "--json"], [kb, root]);
  assert.equal(ls.json().directories[0].id, 100);
  for (const [args, method, body] of [
    [["create", "work", "reports"], "POST", { topic_id: 55, parent_id: 90, name: "reports" }],
    [["rename", "work", "100", "new"], "POST", { topic_id: 55, id: 100, name: "new" }],
    [["move", "work", "100", "--parent", "90"], "POST", { topic_id: 55, id: 100, parent_id: 90 }],
    [["delete", "work", "100", "-y"], "DELETE", { topic_id: 55, id: 100 }],
  ] as const) {
    const r = run([...dir, ...args], [kb, ok({})]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls[1].method, method);
    assert.deepEqual(r.calls[1].body, body);
  }
  assert.equal(run([...dir, "delete", "work", "100"]).calls.length, 0);
  assert.equal(run([...dir, "delete", "work", "90", "-y"], [kb]).calls.length, 1);
  assert.equal(run([...dir, "move", "work", "100", "--parent", "100"], [kb]).status, 1);
});
test("KB search and filters stay within the selected catalog", (t) => {
  const { run } = session(t);
  const page = ok({ resources: [doc(17, "Example.md"), doc(18, "different.txt")] });
  const r = run(["kb", "search", "work", "example", "--type", "file", "--sort", "name-asc", "--json"], [kb, page]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    r.json().resources.map((x: any) => x.id),
    [17],
  );
  assert.match(r.calls[1].path, /topic_id_alias=work/);
  assert.match(r.calls[1].path, /sort=name_asc/);
  assert.match(r.calls[1].path, /resource_type=1/);
});
test("KB downloads preserve folders, skip existing files, and respect download permissions", (t) => {
  const { run, root: work } = session(t);
  const args = ["kb", "download", "work", "--recursive", "--out", "out", "--json"];
  const listing = [kb, root, ok({ resources: [doc(17, "../../test.txt"), doc(18, "restricted.md", false)] })];
  const pre = run([...args, "--dry-run"], listing);
  assert.equal(pre.calls.length, 3);
  assert.equal(existsSync(join(work, "out")), false);
  assert.doesNotMatch(pre.stdout, /hidden/);
  const r = run(args, [...listing, { wire: "hello" }], { BIJI_TOKEN: "mock" });
  assert.equal(r.status, 1);
  assert.equal(r.json().counts.saved, 1);
  assert.equal(r.json().counts.denied, 1);
  assert.equal(r.calls.length, 4);
  assert.equal(r.calls[3].headers.authorization, undefined);
  const file = r.json().items.find((v: any) => v.status === "saved").path;
  assert.match(file, /reports/);
  assert.ok(!file.includes(".."));
  assert.equal(readFileSync(join(work, "out", file), "utf8"), "hello");
  writeFileSync(join(work, "out", file), "edited");
  const repeat = run(args, listing);
  assert.equal(repeat.calls.length, 3);
  assert.equal(repeat.json().counts.existing, 1);
  assert.equal(readFileSync(join(work, "out", file), "utf8"), "edited");
});
test("KB download rejects unsafe hosts, output symlinks and truncated files", (t) => {
  const { run, root: work } = session(t);
  const args = ["kb", "download", "work", "--out", "dir", "--json"];
  const bad = doc(2, "bad.pdf");
  bad.resource_file_meta_data.source_file_url = "http://localhost/test";
  const r = run(args, [kb, ok({ resources: [bad] })]);
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 2);
  const broken = run(args, [kb, ok({ resources: [doc(1, "a.pdf")] }), { wire: "" }]);
  assert.equal(broken.status, 1);
  assert.equal(broken.json().counts.failed, 1);
  mkdirSync(join(work, "elsewhere"));
  symlinkSync(join(work, "elsewhere"), join(work, "link"));
  const link = run(["kb", "download", "work", "--out", "link"], [kb, ok({ resources: [doc(1, "a.pdf")] })]);
  assert.equal(link.status, 1);
  assert.ok(link.calls.length <= 2);
});
