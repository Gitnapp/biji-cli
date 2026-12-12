import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { MemoryAuthStorage, requestSSE, setAuthStorage } from "@gitnapp/biji-client";
import { runLinkJob, runUploadJob } from "@gitnapp/biji-queue";
import { selectParseOutput } from "../src/parse-output.js";

beforeEach(() => setAuthStorage(new MemoryAuthStorage()));
const url = "https://example.test";
const event = (body: unknown) => `data: ${JSON.stringify(body)}\r\n\r\n`;
const started = event({ msg_type: -1, data: { note_id: "123" } });

for (const [name, body, status, expected] of [
  ["gateway failure", "private error body", 502, /HTTP 502/],
  ["plain JSON quota", JSON.stringify({ code: 4001, message: "次数上限" }), 200, /4001/],
  ["legacy JSON quota", JSON.stringify({ h: { c: 4001 } }, null, 2), 403, /4001/],
  ["SSE quota", event({ msg_type: 0, data: { code: "4001", msg: "次数上限" } }), 200, /4001/],
  ["nested quota", event({ msg_type: 0, data: { msg: JSON.stringify({ status_code: 4001 }) } }), 200, /4001/],
  ["nested JSON quota", JSON.stringify({ data: { code: 4001 } }), 200, /4001/],
  ["status quota", event({ data: { status: 4001 } }), 200, /4001/],
  ["SSE rate limit", event({ h: { c: 40014 } }), 200, /40014/],
  ["SSE error event", "event: error\ndata: failed\n\n", 200, /error/i],
  ["no events", "", 200, /empty|no note_id/i],
  ["no id", event({ msg_type: 1, data: { msg: "summary" } }), 200, /no note_id/i],
  ["no summary", started, 200, /empty/i],
] as const) {
  test(`queue rejects ${name}`, async (t) => {
    const post = t.mock.method(globalThis, "fetch", async () => new Response(body, { status }));
    await assert.rejects(runLinkJob({ url }), expected);
    assert.equal(post.mock.callCount(), 1);
  });
}

test("business errors stop streaming and preserve a previously assigned note_id", async (t) => {
  let canceled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(started + event({ code: 4001 }) + event({ text: "late" })));
    },
    cancel() { canceled = true; },
  });
  t.mock.method(globalThis, "fetch", async () => new Response(stream));
  const chunks: string[] = [];
  await assert.rejects(requestSSE(url, "/stream", {}, { onChunk: (s) => chunks.push(s) }),
    { code: 4001, noteId: "123" });
  assert.deepEqual(chunks, []);
  assert.equal(canceled, true);
});

test("real content mentioning a quota code survives arbitrary UTF-8 chunk boundaries", async (t) => {
  const content = "第 4001 集。";
  const wire = started + event({ msg_type: 1, data: { msg: JSON.stringify({ content }) } }).trimEnd();
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(wire)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  })));
  const result = await runLinkJob({ url });
  assert.equal(result.note_id, "123");
  assert.equal(result.content_length, content.length);
});

test("blank summaries and upload metadata cannot masquerade as completed parses", async (t) => {
  const flows = require("../../../packages/biji-client/dist/flows.js");
  t.mock.method(flows, "uploadLocalMedia", async () => ({ note_id: "123", content: "   " }));
  await assert.rejects(runUploadJob({ file: "fake.mp3" }), { noteId: "123" });
  await assert.rejects(selectParseOutput({ note_id: "123", content: " " }, "summary"), /empty/i);
});
