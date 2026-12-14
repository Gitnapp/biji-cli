import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { session } from "./session.js";

const root = resolve(__dirname, "../../..");
const catalog = [
  ["F01", "catalog.test.ts", "list", "--since", "--until", "--sort", "--cursor"],
  ["F02", "tags.test.ts", "tag", "add", "remove", "delete", "list"],
  ["F03", "discovery.test.ts", "search", "--scope", "--semantic"],
  ["F04", "scoped-chat.test.ts", "chat", "--note ", "--kb", "--dry-run"],
  ["F05", "ingest.test.ts", "image", "--ocr", "--openapi"],
  ["F05", "ingest.test.ts", "kb upload", "--directory", "--dry-run"],
  ["F06", "kb-files.test.ts", "kb dir", "create", "move", "rename", "delete"],
  ["F06", "kb-files.test.ts", "kb download", "--recursive", "--dry-run"],
  ["F07", "backup.test.ts", "backup", "--topic", "--out", "--dry-run"],
  ["F07", "backup.test.ts", "sync", "--out"],
  ["F08", "subscriptions.test.ts", "blogger", "follow", "unfollow", "posts", "detail"],
  ["F08", "subscriptions.test.ts", "live", "follow", "unfollow", "detail"],
];

test("handoff keeps the eight workstreams, their tests and the installed command surface aligned", (t) => {
  const { run } = session(t);
  const rules = readFileSync(join(root, "AGENTS.md"), "utf8");
  const text = readFileSync(join(root, "docs/progress.md"), "utf8");
  assert.match(rules, /docs\/progress\.md/);
  const lines = text.split("\n");
  for (const [prefix, count] of [
    ["F", 8],
    ["R", 6],
    ["W", 13],
  ] as const) {
    for (let i = 1; i <= count; i++) {
      const key = prefix + String(i).padStart(2, "0");
      assert.equal(
        lines.filter((line) => line.startsWith("| " + key + " |")).length,
        1,
        "Check " + key + " in docs/progress.md",
      );
    }
  }
  for (const [id, file, cmd, ...expected] of catalog) {
    const row = lines.find((l) => l.startsWith("| " + id + " |"))!;
    assert.ok(row.includes(file) && existsSync(join(__dirname, file)), id + " must reference its test");
    const result = run([...cmd.split(" "), "--help"]);
    assert.equal(result.status, 0, id + " " + cmd);
    assert.equal(result.calls.length, 0);
    for (const keyword of expected) assert.ok(result.stdout.includes(keyword), id + ": " + cmd + " missing " + keyword);
  }
});
