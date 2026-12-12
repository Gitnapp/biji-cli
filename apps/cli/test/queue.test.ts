import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

// Each command is a fresh process against one isolated on-disk queue.
function sandbox(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "biji-queue-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const mock = join(home, "mock.cjs");
  const cli = resolve(__dirname, "../dist/biji.js");
  writeFileSync(mock, `
    globalThis.fetch = async (url, init) => {
      const source = JSON.parse(init.body).attachments[0].url;
      if (source.endsWith("/quota")) return Response.json({ code: 4001 });
      const start = { msg_type: -1, data: { note_id: "123" } };
      const text = { msg_type: 1, data: { msg: "content" } };
      const events = source.endsWith("/partial") ? [start] : [start, text];
      return new Response(events.map(e => "data: " + JSON.stringify(e) + "\\n\\n").join(""));
    };
  `);
  function run(...args: string[]) {
    return spawnSync(process.execPath, ["--require", mock, cli, "queue", ...args], {
      cwd: home,
      encoding: "utf8",
      timeout: 8000,
      env: { HOME: home, XDG_CONFIG_HOME: home, PATH: process.env.PATH },
    });
  }
  function ok(...args: string[]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
  }
  const json = (...args: string[]) => JSON.parse(ok(...args, "--json"));
  return { home, run, ok, json };
}

test("quota pauses claims across restarts without consuming a retry or creating another note", (t) => {
  const { json, ok } = sandbox(t);
  const urls = ["quota", "partial", "one", "two", "three"].map(s => "https://example.test/" + s);
  const { ids } = json("add", ...urls, "--batch", "A", "--no-daemon");
  ok("worker", "--drain");
  const status = json("status");
  assert.equal(status.pause.reason, "quota");
  assert.equal(status.counts.pending, 3);
  assert.equal(status.counts.done, 1);
  assert.equal(status.counts.failed, 1);
  const quota = JSON.parse(ok("show", ids[0]));
  assert.equal(quota.status, "pending");
  assert.equal(quota.attempt, 0);
  const partial = JSON.parse(ok("show", ids[1]));
  assert.equal(partial.attempt, 1);
  assert.equal(partial.result.note_id, "123");
  assert.equal(json("retry", "--all-failed", "--no-daemon").requeued, 0);
  const extra = json("add", "https://example.test/other", "--batch", "B");
  assert.equal(extra.daemon, null);
  assert.equal(extra.pause.reason, "quota");
  ok("worker", "--drain");
  assert.equal(json("status").counts.pending, 4);
  ok("cancel", ids[0]);
  ok("resume", "--no-daemon");
  ok("worker", "--drain");
  assert.equal(json("status", "--batch", "A").counts.done, 3);
  assert.equal(json("status", "--batch", "B").counts.done, 1);
  assert.equal(json("status").pause, null);
});

test("manual pause survives separate CLI calls and prevents auto-start", (t) => {
  const { ok, json } = sandbox(t);
  ok("pause");
  assert.equal(json("add", "https://example.test/one").daemon, null);
  assert.equal(json("status").pause.reason, "manual");
  assert.match(ok("status"), /paused/i);
  ok("resume", "--no-daemon");
  assert.equal(json("status").counts.pending, 1);
});
