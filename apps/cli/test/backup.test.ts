import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFileSync, existsSync, writeFileSync, readdirSync, symlinkSync, mkdirSync } from "node:fs";
import { ok, session, limited } from "./session.js";

const row = (id: string, version = 1) => ({ note_id: id, note_type: "plain_text", title: "<Title>", version });
const list = (...items: unknown[]) => ok({ list: items, has_more: false, total_items: items.length });
const detail = (id: string, extra = {}) => ok({ data: { ...row(id), content: "contents " + id, ...extra } });
const backup = ["backup", "--out", "copy", "--json"];
const sync = ["sync", "--out", "copy", "--json"];
const read = (file: string) => readFileSync(file, "utf8");

test("personal backup saves separate originals and attachments, sync skips unchanged, keeps revisions and never deletes", (t) => {
  const { run, root } = session(t);
  const one = { ...row("1"), note_type: "link" };
  const page = list(one, row("2"));
  const preview = run([...backup, "--dry-run"], [page]);
  assert.equal(preview.json().counts.planned, 2);
  assert.equal(existsSync(join(root, "copy")), false);
  const r = run(backup, [
    page,
    detail("1", {
      note_type: "link",
      attachments: [
        { type: "link", url: "https://example.test/article" },
        { type: "image", url: "https://test.oss-cn-beijing.aliyuncs.com/img.png?Signature=private" },
      ],
    }),
    ok({ content: "original content" }),
    { wire: "image content" },
    detail("2"),
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json().counts.saved, 2);
  const output = join(root, "copy");
  const db = () => JSON.parse(read(join(output, "manifest.json")));
  const before = db();
  const dir = join(output, before.entries[0].path);
  assert.equal(read(join(dir, "original.md")), "original content");
  assert.equal(read(join(dir, "note.md")), "contents 1");
  assert.doesNotMatch(read(join(dir, "note.json")), /Signature|private/);
  assert.equal(readdirSync(join(dir, "assets")).length, 1);
  assert.doesNotMatch(read(join(output, "index.html")), /<Title>/);
  const same = run(sync, [page]);
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.calls.length, 1);
  assert.equal(same.json().counts.unchanged, 2);
  const changed = run(sync, [list(row("2", 2)), detail("2", { version: 2, content: "changed" })]);
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(changed.json().counts.saved, 1);
  assert.equal(changed.json().absent, 1);
  assert.equal(read(join(dir, "note.md")), "contents 1");
  assert.equal(read(join(output, db().entries[0].path, "note.md")), "changed");
});
test("incomplete backup never advances manifest, resumes and detects local changes", (t) => {
  const { run, root } = session(t);
  const page = list(row("1"), row("2"));
  const target = join(root, "copy", "manifest.json");
  const first = run(backup, [page, detail("1"), limited]);
  assert.equal(first.status, 1);
  assert.equal(first.json().complete, false);
  assert.equal(existsSync(target), false);
  const resume = run(sync, [page, detail("2")]);
  assert.equal(resume.status, 0, resume.stderr);
  assert.equal(resume.calls.length, 2);
  const manifest = read(target);
  const existing = join(root, "copy", JSON.parse(manifest).entries[0].path, "note.md");
  writeFileSync(existing, "local edit");
  const conflict = run(sync, [page]);
  assert.equal(conflict.status, 1);
  assert.equal(read(existing), "local edit");
  assert.equal(read(target), manifest);
  assert.equal(run([...sync, "--topic", "other"]).calls.length, 0);
});
test("KB backups keep subfolders, original file names and metadata; blocked files prevent completion", (t) => {
  const { run, root } = session(t);
  const kb = ok({ list: [{ id: 55, id_alias: "work", root_dir: { id: 90 }, name: "demo" }] });
  const folder = ok({ directories: [{ id: 100, name: "folder" }], resources: [] });
  const file = {
    id: 17,
    resource_type: "FILE",
    resource_file_meta_data: { name: "data.csv", source_file_url: "https://data.biji.com/asset" },
  };
  const pages = [kb, folder, ok({ resources: [file] })];
  const r = run([...backup, "--topic", "work"], [...pages, { wire: "a,b" }]);
  assert.equal(r.status, 0, r.stderr);
  const out = join(root, "copy");
  const index = JSON.parse(read(join(out, "manifest.json")));
  assert.match(index.entries[0].path, /folder/);
  assert.equal(read(join(out, index.entries[0].path, "data.csv")), "a,b");
  assert.equal(run(sync, pages).json().counts.unchanged, 1);
  const denied = run(sync, [kb, folder, ok({ resources: [{ ...file, id: 18, allow_download: false }] })]);
  assert.equal(denied.status, 1);
  assert.equal(denied.calls.length, 3);
  assert.equal(JSON.parse(read(join(out, "manifest.json"))).entries[0].id, "17");
});
test("backup refuses a symlink, unowned manifest and missing original, handles references and bounded previews", (t) => {
  const { run, root } = session(t);
  const link = { ...row("1"), note_type: "audio" };
  const partial = run(backup, [list(link), detail("1", { note_type: "audio" }), ok({ content: "" })]);
  assert.equal(partial.status, 1);
  assert.equal(partial.json().complete, false);
  const ref = { ...row("3"), note_type: "ref" };
  const sample = run(
    [...backup, "--limit", "1"],
    [
      ok({ list: [ref], has_more: true, next_cursor: "next" }),
      detail("3", { note_type: "ref", ref_content: "highlight" }),
    ],
  );
  assert.equal(sample.json().complete, false);
  assert.equal(read(join(root, "copy", sample.json().items[0].path, "original.md")), "highlight");
  const other = join(root, "other");
  mkdirSync(other);
  symlinkSync(other, join(root, "bad"));
  assert.equal(run(["backup", "--out", "bad"], [list()]).status, 1);
  writeFileSync(join(other, "manifest.json"), "{}");
  assert.equal(run(["backup", "--out", "other"], [list()]).status, 1);
  assert.equal(read(join(other, "manifest.json")), "{}");
});
