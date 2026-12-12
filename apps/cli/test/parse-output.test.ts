import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";
import { Command } from "commander";
import { MemoryAuthStorage, setAuthStorage } from "@gitnapp/biji-client";
import { registerLinkCommand } from "../src/commands/link.js";
import { registerUploadCommand } from "../src/commands/upload.js";
import { registerKbCommand } from "../src/commands/kb.js";
import { registerExportCommand } from "../src/commands/export.js";
import { registerGetCommand } from "../src/commands/get.js";
import { originalText, selectParseOutput } from "../src/parse-output.js";
import { runLinkJob, runUploadJob } from "@gitnapp/biji-queue";
import originals from "./fixtures/original-responses.json";

// Mock the modules behind the client's re-export getters. Never load real auth.
const api = require("../../../packages/biji-client/dist/api.js");
const flows = require("../../../packages/biji-client/dist/flows.js");
setAuthStorage(new MemoryAuthStorage());
beforeEach((t) => {
  assert.ok("mock" in t);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request in mock test"); });
});

const FULL = "原文第一段。\n\n第二段保留细节和换行。\n";
const SUMMARY = "AI summary sentinel";
const parsed = {
  note_id: "123", title: "A title", link_title: "Source", tags: ["tag"],
  content: SUMMARY, note_data: { content: SUMMARY },
};
const routes = [
  { name: "link", args: ["link"], input: ["https://example.test/article"], register: registerLinkCommand, method: "analyzeLink" },
  { name: "upload", args: ["upload"], input: ["mock.mp3"], register: registerUploadCommand, method: "uploadLocalMedia" },
  { name: "kb link", args: ["kb", "link"], input: ["topic", "https://example.test/article"], register: registerKbCommand, method: "analyzeLink" },
];

function program(register: (p: Command) => void): Command {
  const p = new Command().name("biji").exitOverride();
  p.configureOutput({ writeErr: () => {} });
  register(p);
  return p;
}

function capture(t: TestContext): () => string {
  let output = "";
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, "write", (chunk: string | Uint8Array, ...args: unknown[]) => {
    // The Node test runner sends binary protocol frames on stdout while awaiting.
    if (typeof chunk !== "string") return (write as Function)(chunk, ...args);
    output += chunk;
    return true;
  });
  return () => output;
}

function mockParsing(t: TestContext, method: string) {
  const parse = t.mock.method(flows, method, async (_input: string, opts: { onChunk?: (s: string) => void }) => {
    opts.onChunk?.(SUMMARY);
    return { ...parsed, file_id: "file-123", oss_url: "https://example.test/media", kind: "audio" };
  });
  t.mock.method(flows, "resolveKbTopic", async () => ({ topic_id: "topic-123", topic_directory_id: "dir-123", name: "KB" }));
  const original = t.mock.method(api, "getNoteOriginal", async () => ({ h: { c: 0 }, c: { data: { content: FULL } } }));
  return { parse, original };
}

for (const route of routes) {
  for (const mode of ["fulltext", "summary"] as const) {
    for (const flags of [[], ["--quiet"], ["--json"], ["--quiet", "--json"]]) {
      test(`${route.name} ${mode} ${flags.join(" ") || "text"}`, async (t) => {
        const output = capture(t);
        const { parse, original } = mockParsing(t, route.method);
        const args = [...route.args, ...(mode === "summary" ? ["summary"] : []), ...route.input, ...flags];
        await program(route.register).parseAsync(args, { from: "user" });
        assert.equal(parse.mock.callCount(), 1);
        assert.equal(original.mock.callCount(), mode === "fulltext" ? 1 : 0);
        const wanted = mode === "fulltext" ? FULL : SUMMARY;
        if (flags.includes("--json")) {
          const result = JSON.parse(output());
          assert.equal(result.content, wanted);
          assert.equal(result.content_kind, mode);
          assert.equal(result.note_id, "123");
          if (mode === "fulltext") {
            assert.equal(result.content_source, "original");
            assert.equal(result.note_data, undefined);
          }
        } else {
          assert.ok(output().startsWith(wanted));
          assert.equal(output().split(wanted).length - 1, 1, "content printed exactly once");
        }
        if (mode === "fulltext") assert.ok(!output().includes(SUMMARY));
      });
    }
  }

  for (const flags of [[], ["--quiet"], ["--json"]]) {
    test(`${route.name} missing full text rejects ${flags.join(" ")}`, async (t) => {
      const output = capture(t);
      const { original } = mockParsing(t, route.method);
      original.mock.mockImplementation(async () => ({ c: { summary: SUMMARY } }));
      await assert.rejects(program(route.register).parseAsync([...route.args, ...route.input, ...flags], { from: "user" }), /Full text unavailable for note 123/);
      assert.equal(output(), "");
    });
  }

  test(`${route.name} waits for parsing and original text before printing`, async (t) => {
    const output = capture(t);
    const { parse, original } = mockParsing(t, route.method);
    let finishParse!: (result: typeof parsed) => void;
    let finishOriginal!: (result: unknown) => void;
    parse.mock.mockImplementation(() => new Promise((resolve) => { finishParse = resolve; }));
    original.mock.mockImplementation(() => new Promise((resolve) => { finishOriginal = resolve; }));
    const pending = program(route.register).parseAsync([...route.args, ...route.input], { from: "user" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(parse.mock.callCount(), 1);
    assert.equal(original.mock.callCount(), 0);
    assert.equal(output(), "");
    finishParse(parsed);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(original.mock.callCount(), 1);
    assert.equal(output(), "");
    finishOriginal({ c: { content: FULL } });
    await pending;
    assert.ok(output().startsWith(FULL));
  });

  test(`${route.name} summary accepts options before the subcommand and preserves metadata options`, async (t) => {
    const output = capture(t);
    const { parse } = mockParsing(t, route.method);
    const extra = route.name === "upload" ? ["--kind", "video", "--duration", "1000", "--topic", "topic"]
      : route.name === "link" ? ["--topic", "topic-123"] : [];
    await program(route.register).parseAsync([...route.args, "--json", "-p", "custom prompt", "--directory", "custom-dir", ...extra, "summary", ...route.input], { from: "user" });
    assert.equal(JSON.parse(output()).content, SUMMARY);
    const opts = parse.mock.calls[0].arguments[1];
    assert.equal(opts.prompt, "custom prompt");
    assert.equal(opts.topic_directory_id, "custom-dir");
    assert.equal(opts.topic_id, "topic-123");
    if (route.name === "upload") {
      assert.equal(opts.kind, "video");
      assert.equal(opts.duration_ms, 1000);
    }
  });

  test(`${route.name} returns source-backed synthetic original fixture as text JSON`, async (t) => {
    const output = capture(t);
    const { original } = mockParsing(t, route.method);
    const fixture = route.name === "upload" ? originals.audio : originals.link;
    original.mock.mockImplementation(async () => fixture);
    await program(route.register).parseAsync([...route.args, ...route.input, "--json"], { from: "user" });
    const expected = route.name === "upload"
      ? "First spoken sentence.\nSecond spoken sentence."
      : originals.link.c.content;
    assert.equal(JSON.parse(output()).content, expected);
    assert.ok(!output().includes("sentence_list"));
    assert.ok(!output().includes(SUMMARY));
  });
}

test("original endpoint text shapes are preserved without summary or generic note fallback", () => {
  for (const response of [FULL, { c: FULL }, { c: { content: FULL } }, { c: { data: { content: FULL } } }, { c: { content: { sentence_list: [{ text: FULL }] } } }, { c: { content: JSON.stringify({ sentence_list: [{ text: FULL }] }) } }]) {
    assert.equal(originalText(response), FULL);
  }
  for (const response of [undefined, null, " ", {}, [], { c: { content: "", summary: SUMMARY } }, { note_data: { content: SUMMARY } }]) {
    assert.equal(originalText(response), undefined);
  }
});

test("JSON-encoded audio original becomes ordered sentence text, without timestamps or raw JSON", () => {
  const sentences = [{ text: "第一句。", start_time: 0 }, { text: "第二句\n原有换行。", start_time: 1000 }];
  assert.equal(originalText({ c: { content: JSON.stringify({ sentence_list: sentences }) } }), "第一句。\n第二句\n原有换行。");
});

test("empty, incomplete and unsupported structured originals fail instead of returning partial text or JSON", () => {
  for (const value of [
    { sentence_list: [] }, { sentence_list: [{ text: "  " }] },
    { sentence_list: [{ text: "first" }, {}] }, { sentence_list: [{ text: 123 }] },
    { sentence_list: "bad" }, {}, { task_status: "pending" }, { summary: SUMMARY },
  ]) {
    assert.equal(originalText({ c: { content: JSON.stringify(value) } }), undefined);
  }
  for (const value of [{ c: { transcript: FULL } }, { c: { text: FULL } }, { note_data: { content: SUMMARY } }]) {
    assert.equal(originalText(value), undefined, "do not guess unverified fields");
  }
  assert.equal(originalText({ c: { content: '{"sentence_list":[{"text":"truncated"}' } }), undefined);
});

test("missing note_id never triggers a lookup or uses generated content", async (t) => {
  const original = t.mock.method(api, "getNoteOriginal", async () => { throw new Error("must not call"); });
  await assert.rejects(selectParseOutput({ content: SUMMARY }, "fulltext"), /no note_id/);
  assert.equal(original.mock.callCount(), 0);
});

test("get --original reads an existing numeric ID once, without generating anything", async (t) => {
  const output = capture(t);
  const requests: string[] = [];
  const id = "1823456789012345678";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push(`${init.method} ${url}`);
    return Response.json(originals.audio);
  });
  await program(registerGetCommand).parseAsync(["get", id, "--original", "--json"], { from: "user" });
  assert.deepEqual(requests, [`GET https://notes-api.biji.com/voicenotes/web/notes/${id}/original`]);
  assert.deepEqual(JSON.parse(output()), {
    note_id: id, content: "First spoken sentence.\nSecond spoken sentence.",
    content_kind: "fulltext", content_source: "original",
  });
});

test("get --original resolves a slug and preserves exact content-only output", async (t) => {
  const output = capture(t);
  const note = t.mock.method(api, "getNoteFromLegacy", async () => ({ c: { data: parsed } }));
  const original = t.mock.method(api, "getNoteOriginal", async () => ({ c: { content: FULL } }));
  await program(registerGetCommand).parseAsync(["get", "some-slug", "--original", "--content-only"], { from: "user" });
  assert.deepEqual(note.mock.calls[0].arguments, ["some-slug"]);
  assert.deepEqual(original.mock.calls[0].arguments, ["123"]);
  assert.equal(output(), FULL);
});

test("get --original refuses malformed IDs and errors with misleading content", async (t) => {
  const output = capture(t);
  const original = t.mock.method(api, "getNoteOriginal", async () => ({ code: 4001, c: { content: SUMMARY } }));
  for (const id of ["0", "../123", "id?param=1", " "]) {
    await assert.rejects(program(registerGetCommand).parseAsync(["get", id, "--original"], { from: "user" }), /invalid/i);
  }
  assert.equal(original.mock.callCount(), 0);
  await assert.rejects(program(registerGetCommand).parseAsync(["get", "123", "--original", "--json"], { from: "user" }), /4001/);
  assert.equal(output(), "");
});

test("plain get --json still returns the unmodified note response", async (t) => {
  const output = capture(t);
  const response = { c: { data: parsed } };
  t.mock.method(api, "getNoteFromLegacy", async () => response);
  await program(registerGetCommand).parseAsync(["get", "123", "--json"], { from: "user" });
  assert.deepEqual(JSON.parse(output()), response);
});

test("original endpoint business errors and HTTP errors reject", async (t) => {
  const original = t.mock.method(api, "getNoteOriginal", async () => ({ h: { c: 40014 }, c: { content: "error response" } }));
  await assert.rejects(selectParseOutput(parsed, "fulltext"), /Full text unavailable/);
  original.mock.mockImplementation(async () => ({ message: "LoginRequired", c: { content: FULL } }));
  await assert.rejects(selectParseOutput(parsed, "fulltext"), /Full text unavailable/);
  original.mock.mockImplementation(async () => { throw new Error("HTTP 503"); });
  await assert.rejects(selectParseOutput(parsed, "fulltext"), /Full text unavailable.*HTTP 503/);
});

test("missing parse arguments fail before API calls", async (t) => {
  mockParsing(t, "analyzeLink");
  t.mock.method(flows, "uploadLocalMedia", flows.analyzeLink);
  for (const route of routes) {
    await assert.rejects(program(route.register).parseAsync(route.args, { from: "user" }), /missing required argument/);
    await assert.rejects(program(route.register).parseAsync([...route.args, "summary"], { from: "user" }), /missing required argument/);
  }
});

test("help documents default full text and explicit summary", () => {
  for (const route of routes) {
    const p = program(route.register);
    const command = route.args.reduce((parent, name) => parent.commands.find((c) => c.name() === name)!, p);
    assert.match(command.helpInformation(), /full (original text|transcript)/);
    assert.match(command.helpInformation(), /summary/);
    assert.match(command.commands[0].helpInformation(), /AI summary/);
  }
});

test("export --wait JSON still returns the completed export task", async (t) => {
  const output = capture(t);
  t.mock.method(api, "createExportTask", async () => ({ c: { id: "task", type: "md", status: "pending" } }));
  const wait = t.mock.method(api, "waitForExportTask", async () => ({ id: "task", status: "success", access_url: "https://example.test/export" }));
  const original = t.mock.method(api, "getNoteOriginal", async () => { throw new Error("must not call"); });
  await program(registerExportCommand).parseAsync(["export", "123", "-t", "md", "--wait", "--json", "--timeout", "5000"], { from: "user" });
  assert.equal(JSON.parse(output()).access_url, "https://example.test/export");
  assert.deepEqual(wait.mock.calls[0].arguments, ["task", { timeoutMs: 5000 }]);
  assert.equal(original.mock.callCount(), 0);
});

test("queue runners still store metadata without fetching or returning full text/summary", async (t) => {
  const { original } = mockParsing(t, "analyzeLink");
  t.mock.method(flows, "uploadLocalMedia", flows.analyzeLink);
  original.mock.mockImplementation(async () => { throw new Error("must not call"); });
  for (const result of [await runLinkJob({ url: "https://example.test" }), await runUploadJob({ file: "mock.mp3" })]) {
    assert.equal(result.note_id, "123");
    assert.equal(result.content_length, SUMMARY.length);
    assert.equal("content" in result, false);
    assert.equal("note_data" in result, false);
  }
  assert.equal(original.mock.callCount(), 0);
});

test("real link flow separates SSE summary from original endpoint text using mocked fetch", async (t) => {
  const output = capture(t);
  const calls: string[] = [];
  (globalThis.fetch as typeof fetch & { mock: { mockImplementation: (fn: Function) => void } }).mock.mockImplementation(async (url: string) => {
    calls.push(url);
    if (url.endsWith("/voicenotes/web/notes/stream")) {
      const events = [
        { msg_type: -1, data: { note_id: "123", link_title: "Source" } },
        { msg_type: 1, data: { msg: JSON.stringify({ content: SUMMARY, title: "A title", tags: ["tag"] }) } },
        { msg_type: -2, data: { msg: JSON.stringify({ content: SUMMARY }) } },
      ];
      return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
    }
    assert.ok(url.endsWith("/voicenotes/web/notes/123/original"));
    return new Response(JSON.stringify({ h: { c: 0 }, c: { content: FULL } }));
  });
  await program(registerLinkCommand).parseAsync(["link", "https://example.test", "--json"], { from: "user" });
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(output()).content, FULL);
  assert.equal(JSON.parse(output()).note_id, "123");
  assert.ok(!output().includes(SUMMARY));
});
