import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { ok, session } from "./session.js";

test("stdio MCP exposes the CLI workflows and defaults to read-only previews", { timeout: 20000 }, async (t) => {
  const { run, root } = session(t);
  run(["--help"]);
  writeFileSync(
    join(root, "responses.json"),
    JSON.stringify([
      ok({ list: [{ note_id: "1", title: "sample" }], has_more: false }),
      ok({ data: { note_id: "1" } }),
      ok({ list: [{ note_id: "1", title: "sample" }], has_more: false }),
    ]),
  );
  const child = spawn(
    process.execPath,
    ["--require", join(root, "offline.cjs"), resolve(__dirname, "../dist/biji.js"), "mcp"],
    {
      cwd: root,
      env: { HOME: root, XDG_CONFIG_HOME: root, PATH: process.env.PATH },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  t.after(() => {
    child.stdin.end();
    child.kill();
  });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method: string, params: object) {
    child.stdin.write(JSON.stringify({ id: ++id, method, jsonrpc: "2.0", params }) + "\n");
    const r = JSON.parse((await lines.next()).value);
    assert.equal(r.id, id);
    assert.ok(!r.error && !r.result?.isError, JSON.stringify(r.error || r.result?.content));
    return r.result;
  }
  const tool = async (name: string, args: object) =>
    JSON.parse((await request("tools/call", { name, arguments: args })).content[0].text);
  await request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "offline", version: "1" },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
  const { tools } = await request("tools/list", {});
  const names = tools.map((t: { name: string }) => t.name);
  assert.equal(names.length, new Set(names).size);
  for (const name of [
    "list_notes",
    "global_search",
    "semantic_search",
    "batch_add_note_tags",
    "yoda_chat_stream",
    "recognize_images",
    "upload_kb_document",
    "search_kb_catalog",
    "download_kb_files",
    "move_topic_directory",
    "backup_library",
    "kb_subscriptions",
    "kb_subscription_detail",
    "change_kb_subscription",
  ]) {
    assert.ok(names.includes(name), name);
  }
  assert.equal((await tool("list_notes", { all: true })).count, 1);
  assert.equal((await tool("batch_add_note_tags", { note_ids: ["1"], tags: ["example"] })).dry_run, true);
  assert.equal(
    (
      await tool("change_kb_subscription", {
        kind: "blogger",
        action: "follow",
        topic: "abc",
        value: "https://www.douyin.com/user/demo",
      })
    ).dry_run,
    true,
  );
  const preview = await tool("yoda_chat_stream", { question: "ok", note_ids: ["1"], dry_run: true });
  assert.equal(preview.scope.notes.select_all, false);
  assert.equal((await tool("backup_library", { out: "backup" })).counts.planned, 1);
  assert.equal(existsSync(join(root, "backup")), false);
  const calls = readFileSync(join(root, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    calls.map((r) => r.method),
    ["GET", "GET", "GET"],
  );
});
