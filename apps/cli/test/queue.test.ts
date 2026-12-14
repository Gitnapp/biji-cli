import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

// Each command is a fresh process against one isolated on-disk queue.
function sandbox(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "biji-queue-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const mock = join(home, "mock.cjs");
  const cli = resolve(__dirname, "../dist/biji.js");
  writeFileSync(mock, `
    const fs = require("node:fs");
    // Keep test workers in the foreground. For daemon election, the common
    // test parent is a live PID and no detached process is actually spawned.
    require("node:child_process").spawn = () => {
      fs.appendFileSync("spawned", "1");
      return { pid: process.ppid, unref() {} };
    };
    const timeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 600000 ? 100 : ms === 5000 ? 5 : ms, ...args);
    if (fs.existsSync("later")) Date.now = () => +new Date() + 16 * 60_000;
    globalThis.fetch = async (url, init) => {
      fs.appendFileSync("requests", init.method + " " + url + "\\n");
      if (init.method === "GET" && url.endsWith("/original")) {
        if (url.endsWith("/456/original")) return Response.json({ c: { content: " " } });
        if (url.endsWith("/789/original")) return Response.json({ h: { c: 40014 } });
        return Response.json({ c: { content: JSON.stringify({ sentence_list: [{ text: "first" }, { text: "第二句" }] }) } });
      }
      const source = JSON.parse(init.body).attachments[0].url;
      if (source.endsWith("/quota")) return Response.json({ code: 4001 });
      if (source.endsWith("/rate") && !fs.existsSync("backoff")) {
        fs.writeFileSync("backoff", "");
        return Response.json({ error: "too many requests" }, { status: 429 });
      }
      if (source.endsWith("/missing")) return new Response("");
      if (source.endsWith("/rejected")) return Response.json({ code: 40003 });
      const id = source.split("/").pop();
      const start = { msg_type: -1, data: { note_id: /^\\d+$/.test(id) ? id : "123" } };
      if (source.endsWith("/timeout") || source.endsWith("/crash")) {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(start) + "\\n\\n"));
            init.signal?.addEventListener("abort", () => {
              fs.writeFileSync("aborted", "");
              controller.error(new Error("aborted"));
            });
            if (source.endsWith("/crash")) setImmediate(() => process.exit(88));
          },
        }));
      }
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
  function submit(url: string, autoStart = false) {
    return new Promise<number>((resolve, reject) => {
      const args = ["--require", mock, cli, "queue", "add", url, "--json"];
      if (!autoStart) args.push("--no-daemon");
      const child = spawn(process.execPath, args, {
        cwd: home, env: { HOME: home, XDG_CONFIG_HOME: home, PATH: process.env.PATH },
      });
      let output = "", error = "";
      child.stdout.on("data", data => { output += data; });
      child.stderr.on("data", data => { error += data; });
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve(JSON.parse(output).enqueued) : reject(new Error(error)));
    });
  }
  return { home, run, ok, json, submit };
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
  assert.equal(json("add", urls[1], "--no-daemon").skipped, 1);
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

test("queue export previews offline, recovers a partial note by GET and resumes without overwriting", (t) => {
  const { home, ok, json } = sandbox(t);
  const args = ["export", "--batch", "notes", "--out", "originals"];
  const dir = join(home, "originals");
  const log = join(home, "requests");
  json("add", "https://example.test/partial", "--batch", "notes", "--no-daemon");
  json("add", "https://example.test/456", "--batch", "elsewhere", "--no-daemon");
  ok("worker", "--drain");
  writeFileSync(log, "");
  const plan = json(...args, "--dry-run");
  assert.equal(plan.counts.planned, 1);
  assert.equal(existsSync(dir), false);
  assert.equal(readFileSync(log, "utf8"), "");
  assert.equal(json(...args).counts.saved, 1);
  assert.deepEqual(readdirSync(dir), ["123.md"]);
  const file = join(dir, "123.md");
  assert.equal(readFileSync(file, "utf8"), "first\n第二句");
  writeFileSync(file, "user edit");
  assert.equal(json(...args).counts.existing, 1);
  assert.equal(readFileSync(file, "utf8"), "user edit");
  assert.equal(readFileSync(log, "utf8"), "GET https://notes-api.biji.com/voicenotes/web/notes/123/original\n");
  assert.equal(json("status", "--batch", "notes").counts.failed, 1);
});

test("queue export reports missing IDs and empty originals without saving empty files or summaries", (t) => {
  const { home, ok, run } = sandbox(t);
  ok("add", "https://example.test/missing", "https://example.test/456", "--batch", "incomplete", "--max-attempts", "1", "--no-daemon");
  ok("worker", "--drain");
  const result = run("export", "--batch", "incomplete", "--out", "out", "--json");
  assert.equal(result.status, 1);
  const { counts } = JSON.parse(result.stdout);
  assert.equal(counts.missing_id, 1);
  assert.equal(counts.failed, 1);
  assert.equal(counts.saved, 0);
  assert.deepEqual(readdirSync(join(home, "out")), []);
});

test("queue export stops fetching on rate limits and requires an explicit nonempty batch", (t) => {
  const { home, ok, run } = sandbox(t);
  ok("add", "https://example.test/789", "https://example.test/999", "--batch", "limited", "--no-daemon");
  ok("worker", "--drain");
  assert.notEqual(run("export", "--out", "out").status, 0);
  assert.notEqual(run("export", "--batch", "", "--out", "out").status, 0);
  const result = run("export", "--batch", "limited", "--out", "out", "--json");
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.counts.failed, 1);
  assert.equal(report.counts.deferred, 1);
  assert.match(report.items[0].error, /40014/);
  assert.deepEqual(readdirSync(join(home, "out")), []);
});

test("a timed-out stream is aborted and its assigned ID survives without another POST", (t) => {
  const { home, ok, json } = sandbox(t);
  const { ids } = json("add", "https://example.test/timeout", "--no-daemon");
  ok("worker", "--drain");
  const job = JSON.parse(ok("show", ids[0]));
  assert.ok(existsSync(join(home, "aborted")));
  assert.equal(job.attempt, 1);
  assert.equal(job.status, "failed");
  assert.equal(job.result.note_id, "123");
  assert.match(job.error, /timed out/i);
});

test("worker crash after note creation preserves the ID for read-only recovery", (t) => {
  const { home, ok, json, run } = sandbox(t);
  const { ids } = json("add", "https://example.test/crash", "--no-daemon");
  assert.equal(run("worker", "--drain").status, 88);
  writeFileSync(join(home, "later"), "");
  ok("worker", "--drain");
  const job = JSON.parse(ok("show", ids[0]));
  assert.equal(job.status, "failed");
  assert.equal(job.attempt, 1);
  assert.equal(job.result.note_id, "123");
});

test("concurrent submissions and duplicates within a batch produce just one job per URL", async (t) => {
  const { json, submit } = sandbox(t);
  const url = "https://example.test/same";
  const results = await Promise.all(Array.from({ length: 6 }, () => submit(url)));
  assert.equal(results.reduce((a, b) => a + b), 1);
  const input = json("add", url, url + "?a=1", url + "?a=1", "--no-daemon");
  assert.equal(input.enqueued, 1);
  assert.equal(input.skipped, 2);
  assert.equal(input.duplicates[1].existing_id, input.ids[0]);
  assert.equal(json("add", url, url, "--force", "--no-daemon").enqueued, 2);
  assert.equal(json("status").counts.pending, 4);
});

test("simultaneous auto-starts elect one daemon for distinct jobs", async (t) => {
  const { home, submit, json } = sandbox(t);
  await Promise.all(Array.from({ length: 6 }, (_, i) => submit(`https://example.test/${i}`, true)));
  assert.equal(readFileSync(join(home, "spawned"), "utf8"), "1");
  assert.equal(json("status").counts.pending, 6);
});

test("relative uploads follow the submitter's directory and dedupe against absolute paths", (t) => {
  const { home, json, ok } = sandbox(t);
  const file = join(home, "podcast.mp3");
  const input = json("upload", "./podcast.mp3", file, "--no-daemon", "--kind", "audio");
  assert.equal(input.skipped, 1);
  assert.equal(input.duplicates[0].file, file);
  assert.deepEqual(JSON.parse(ok("show", input.ids[0])).payload, { file, kind: "audio" });
});

test("invalid retry limits leave no partial batch", (t) => {
  const { json, run } = sandbox(t);
  for (const n of ["0", "1.5", "abc"]) {
    const result = run("add", "https://example.test/1", "https://example.test/2", "--max-attempts", n, "--no-daemon");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /positive integer/);
  }
  assert.equal(json("status").counts.total, 0);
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

test("HTTP 429 keeps its backoff and retry budget instead of pausing the queue", (t) => {
  const { ok, json } = sandbox(t);
  const { ids } = json("add", "https://example.test/rate", "--no-daemon");
  assert.match(ok("worker", "--drain"), /RATE_LIMIT/);
  const job = JSON.parse(ok("show", ids[0]));
  assert.equal(job.attempt, 2);
  assert.equal(job.status, "done");
  assert.equal(json("status").pause, null);
});

test("bulk retry stays in its batch and respects jobs already resubmitted", (t) => {
  const { ok, json } = sandbox(t);
  const a = "https://example.test/a/rejected", b = "https://example.test/b/rejected";
  const add = ["--max-attempts", "1", "--no-daemon", "--batch"];
  json("add", a, ...add, "A");
  json("add", b, ...add, "B");
  ok("worker", "--drain");
  assert.equal(json("status").counts.failed, 2);
  const retry = ["retry", "--no-daemon", "--all-failed", "--batch"];
  assert.equal(json(...retry, "A").requeued, 1);
  assert.equal(json("status", "--batch", "B").counts.failed, 1);
  assert.equal(json("add", b, "--no-daemon").enqueued, 1);
  assert.equal(json(...retry, "B").requeued, 0);
});

test("queue export applies limits to new reads and protects empty existing targets", (t) => {
  const { home, ok, run, json } = sandbox(t);
  const urls = [1, 2, 3].map(n => "https://example.test/" + n);
  ok("add", ...urls, "--batch", "sample", "--no-daemon");
  ok("worker", "--drain");
  const args = ["export", "--batch", "sample", "--out", "out", "--limit", "1"];
  assert.equal(json(...args).counts.deferred, 2);
  const second = json(...args);
  assert.equal(second.counts.saved, 1);
  assert.equal(second.counts.existing, 1);
  const target = join(home, "out", "3.md");
  writeFileSync(target, "");
  const last = run(...args, "--json");
  assert.equal(last.status, 1);
  assert.equal(JSON.parse(last.stdout).counts.failed, 1);
  assert.equal(readFileSync(target, "utf8"), "");
});
