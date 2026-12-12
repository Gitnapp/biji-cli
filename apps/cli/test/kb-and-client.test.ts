import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";
import { Command } from "commander";
import {
  MemoryAuthStorage,
  OPEN_API,
  createTopic,
  listAllKbTopicResources,
  request,
  resolveKbTopic,
  resolveNoteIdsToResourceIds,
  setAuthStorage,
  type AuthInfo,
} from "@gitnapp/biji-client";
import { registerKbCommand } from "../src/commands/kb.js";

const api = require("../../../packages/biji-client/dist/api.js");
const flows = require("../../../packages/biji-client/dist/flows.js");

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function program(): Command {
  const p = new Command().name("biji").exitOverride();
  p.configureOutput({ writeErr: () => {} });
  registerKbCommand(p);
  return p;
}

function capture(t: TestContext): () => string {
  let output = "";
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, "write", (chunk: string | Uint8Array, ...args: unknown[]) => {
    if (typeof chunk !== "string") return (write as Function)(chunk, ...args);
    output += chunk;
    return true;
  });
  return () => output;
}

beforeEach((t) => {
  assert.ok("mock" in t);
  setAuthStorage(new MemoryAuthStorage());
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected network request in mock test");
  });
});

test("SDK lazily loads auth from AuthStorage and attaches OPEN_API web headers including x-d", async (t) => {
  const jwt = makeJwt({ uid: 42, device_id: "dev-abc-123" });
  const seed: AuthInfo = {
    token: jwt,
    token_expire_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: "ref-token",
    refresh_token_expire_at: Math.floor(Date.now() / 1000) + 86400,
  };
  const storage = new MemoryAuthStorage();
  storage.save(seed);
  // Reset storage without calling loadAuth() manually — simulates direct SDK import usage.
  setAuthStorage(storage);

  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody = "";
  (globalThis.fetch as typeof fetch & { mock: { mockImplementation: (fn: Function) => void } }).mock.mockImplementation(
    async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ h: { c: 0 }, c: { id: 1001, id_alias: "abc123", name: "Agent日记", description: "desc" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  );

  const res = await createTopic("Agent日记", "desc");
  assert.equal(capturedUrl, `${OPEN_API}/v1/web/topic/create`);
  assert.equal(capturedHeaders["Authorization"], `Bearer ${jwt}`);
  assert.equal(capturedHeaders["X-Appid"], "3");
  assert.equal(capturedHeaders["X-Av"], "1.2.2");
  assert.equal(capturedHeaders["Xi-Client-Source"], "web");
  assert.equal(capturedHeaders["Xi-App-Client-Source"], "getnote");
  assert.equal(capturedHeaders["x-d"], "dev-abc-123");
  assert.ok(capturedHeaders["X-Request-ID"] && capturedHeaders["X-Request-ID"].length >= 32);
  assert.deepEqual(JSON.parse(capturedBody), { name: "Agent日记", description: "desc" });
  assert.equal(res.c?.id_alias, "abc123");
});

test("setAuthStorage with empty MemoryAuthStorage does not leak Authorization header", async () => {
  let capturedHeaders: Record<string, string> = {};
  (globalThis.fetch as typeof fetch & { mock: { mockImplementation: (fn: Function) => void } }).mock.mockImplementation(
    async (_url: string, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ h: { c: 0 }, c: {} }), { status: 200 });
    },
  );
  await request(OPEN_API, "/v1/web/topic/list");
  assert.equal(capturedHeaders["Authorization"], undefined);
  assert.equal(capturedHeaders["x-d"], undefined);
  assert.equal(capturedHeaders["X-Av"], "1.2.2");
});

test("kb create prints topic summary and supports --json", async (t) => {
  const output = capture(t);
  const createMock = t.mock.method(api, "createTopic", async (name: string, desc: string) => ({
    h: { c: 0, e: "" },
    c: { id: 5088663, id_alias: "0D4r7yy0", name, description: desc, scope: "DEFAULT" },
  }));

  await program().parseAsync(["kb", "create", "Agent日记", "-d", "每日复盘"], { from: "user" });
  assert.equal(createMock.mock.callCount(), 1);
  assert.deepEqual(createMock.mock.calls[0].arguments, ["Agent日记", "每日复盘"]);
  assert.match(output(), /0D4r7yy0/);
  assert.match(output(), /5088663/);
  assert.match(output(), /Agent日记/);

  const outJson = capture(t);
  await program().parseAsync(["kb", "create", "Demo", "--json"], { from: "user" });
  assert.equal(JSON.parse(outJson()).c.name, "Demo");
});

test("kb create rejects on API business error code", async (t) => {
  t.mock.method(api, "createTopic", async () => ({ h: { c: 40001, e: "名称重复" } }));
  await assert.rejects(program().parseAsync(["kb", "create", "Dup"], { from: "user" }), /名称重复/);
});

test("topic lookup scans beyond 50, stops at a hit, and kb list --all merges pages", async (t) => {
  const output = capture(t);
  const topics = Array.from({ length: 101 }, (_, i) => ({
    id: i + 1, id_alias: "t" + (i + 1), name: "Topic " + i, root_dir: { id: i + 50 },
  }));
  const pages = t.mock.method(api, "listKbManagedTopics", async (page = 1, size = 50) => ({
    c: { list: topics.slice((page - 1) * size, page * size), count: topics.length },
  }));
  assert.equal((await resolveKbTopic("t51")).topic_id, "51");
  assert.equal(pages.mock.callCount(), 2);
  assert.equal((await resolveKbTopic("101")).topic_directory_id, "150");
  await program().parseAsync(["kb", "list", "--all", "--json"], { from: "user" });
  const all = JSON.parse(output());
  assert.deepEqual(all.c.list, topics);
  assert.equal(all.pages_fetched, 3);
  assert.equal(all.c.has_more, false);
});

test("KB pagination handles directory-only pages and prefers the note_id shown to users", async (t) => {
  t.mock.method(api, "listKbTopicResources", async (_a: string, _d: string, { page }: { page: number }) =>
    page === 1 ? { c: { has_next: 1, resources: null, directories: [{ id: 2 }] } } :
      { c: { has_next: "0", resources: [
        { id: 90, resource_note_meta_data: { note_id: "n1", id: "other" } },
        { id: 91, resource_note_meta_data: { id: "n2" } },
      ] } });
  const all = await listAllKbTopicResources("kb", 1);
  assert.equal(all.pages_fetched, 2);
  assert.equal(all.total, 2);
  const bindings = await resolveNoteIdsToResourceIds("kb", 1, ["n1", "n2", "other"]);
  assert.deepEqual([...bindings], [["n1", 90], ["n2", 91]]);
});

test("KB pagination rejects business errors, repeated pages and truncation", async (t) => {
  t.mock.method(api, "listKbManagedTopics", async () => ({ h: { c: 4001 } }));
  await assert.rejects(resolveKbTopic("topic"), /4001/);
  const list = t.mock.method(api, "listKbTopicResources", async () => ({
    c: { has_next: true, resources: [{ id: 1 }] },
  }));
  await assert.rejects(listAllKbTopicResources("topic", 1, { maxPages: 1 }), /page limit/i);
  await assert.rejects(listAllKbTopicResources("topic", 1), /stalled/i);
  list.mock.mockImplementation(async () => ({ h: { c: 40014 }, c: { resources: [] } }));
  await assert.rejects(listAllKbTopicResources("topic", 1), /40014/);
});

for (const [cmd, endpoint, args] of [
  ["remove", "removeResourceFromTopic", ["from"]],
  ["move", "moveResourceToTopic", ["from", "to"]],
] as const) {
  test(`kb ${cmd} validates all IDs up front and reports partial failures in JSON and exit status`, async (t) => {
    const output = capture(t);
    t.mock.method(flows, "resolveKbTopic", async () => ({ topic_id: "1", topic_directory_id: "2" }));
    const apiCall = t.mock.method(api, endpoint, async (id: number) =>
      id === 90 ? { h: { c: 0 } } : { h: { c: 40014, e: "slow down" } });
    const base = ["kb", cmd, ...args, "--by-resource-id", "--json"];
    await assert.rejects(program().parseAsync([...base, "90", "9007199254740993"], { from: "user" }), /Invalid resource ID/);
    assert.equal(apiCall.mock.callCount(), 0);
    const oldExit = process.exitCode;
    try {
      await program().parseAsync([...base, "90", "91"], { from: "user" });
      assert.equal(process.exitCode, 1);
      const results = JSON.parse(output());
      assert.equal(results[0].ok, true);
      assert.equal(results[1].ok, false);
      assert.match(results[1].error, /slow down/);
    } finally {
      process.exitCode = oldExit;
    }
  });
}

test("kb edit preserves untouched fields and requires at least one option", async (t) => {
  const output = capture(t);
  t.mock.method(flows, "resolveKbTopic", async () => ({
    topic_id: "5088663",
    topic_directory_id: "6514805",
    name: "OldName",
    description: "OldDesc",
  }));
  const editMock = t.mock.method(api, "editTopic", async () => ({ h: { c: 0 }, c: {} }));

  await assert.rejects(program().parseAsync(["kb", "edit", "0D4r7yy0"], { from: "user" }), /at least one of --name or --description/);

  await program().parseAsync(["kb", "edit", "0D4r7yy0", "-n", "NewName"], { from: "user" });
  assert.deepEqual(editMock.mock.calls[0].arguments, ["5088663", "NewName", "OldDesc"]);
  assert.match(output(), /NewName/);
});

test("kb delete requires -y and deletes when confirmed", async (t) => {
  const output = capture(t);
  t.mock.method(flows, "resolveKbTopic", async () => ({
    topic_id: "5088663",
    topic_directory_id: "6514805",
    name: "Agent日记",
    description: "",
  }));
  const delMock = t.mock.method(api, "deleteTopic", async () => ({ h: { c: 0 }, c: {} }));

  await assert.rejects(program().parseAsync(["kb", "delete", "0D4r7yy0"], { from: "user" }), /without -y\/--yes/);
  assert.equal(delMock.mock.callCount(), 0);

  await program().parseAsync(["kb", "delete", "0D4r7yy0", "-y"], { from: "user" });
  assert.equal(delMock.mock.callCount(), 1);
  assert.deepEqual(delMock.mock.calls[0].arguments, ["5088663"]);
  assert.match(output(), /Deleted KB topic/);
});

test("listAllKbTopicResources paginates and optionally recurses subdirectories without revisiting cycles", async (t) => {
  const calls: Array<{ dir: string; page: number }> = [];
  t.mock.method(api, "listKbTopicResources", async (_alias: string, dirId: string | number, opts?: { page?: number }) => {
    const dir = String(dirId);
    const page = opts?.page ?? 1;
    calls.push({ dir, page });
    if (dir === "root" && page === 1) {
      return {
        h: { c: 0 },
        c: {
          has_next: 1,
          directories: [{ id: "sub1", name: "Sub 1", parent_id: "root" }],
          resources: [{ id: 1, resource_type: "NOTE", resource_note_meta_data: { note_id: "n1", title: "Note 1" } }],
        },
      };
    }
    if (dir === "root" && page === 2) {
      return {
        h: { c: 0 },
        c: {
          has_next: 0,
          directories: [{ id: "sub1", name: "Sub 1", parent_id: "root" }],
          resources: [{ id: 2, resource_type: "NOTE", resource_note_meta_data: { note_id: "n2", title: "Note 2" } }],
        },
      };
    }
    if (dir === "sub1" && page === 1) {
      return {
        h: { c: 0 },
        c: {
          has_next: 0,
          directories: [{ id: "root", name: "CycleBack" }],
          resources: [{ id: 3, resource_type: "NOTE", resource_note_meta_data: { note_id: "n3", title: "Note 3" } }],
        },
      };
    }
    return { h: { c: 0 }, c: { has_next: 0, resources: [] } };
  });

  const flat = await listAllKbTopicResources("alias", "root", { recursive: false });
  assert.equal(flat.total, 2);
  assert.equal(flat.pages_fetched, 2);
  assert.equal(flat.directories.length, 1);

  calls.length = 0;
  const deep = await listAllKbTopicResources("alias", "root", { recursive: true });
  assert.equal(deep.total, 3);
  assert.equal(deep.pages_fetched, 3);
  assert.deepEqual(
    calls,
    [
      { dir: "root", page: 1 },
      { dir: "root", page: 2 },
      { dir: "sub1", page: 1 },
    ],
  );
});

test("kb resources supports --all and --recursive JSON/text while preserving default single-page behavior", async (t) => {
  t.mock.method(flows, "resolveKbTopic", async () => ({
    topic_id: "3625844",
    topic_directory_id: "4443649",
    name: "AI",
    description: "",
  }));
  t.mock.method(api, "listKbTopicResources", async (_alias: string, dirId: string | number, opts?: { page?: number }) => {
    const dir = String(dirId);
    const page = opts?.page ?? 1;
    if (dir === "4443649" && page === 1) {
      return {
        h: { c: 0 },
        c: {
          has_next: 1,
          directories: [{ id: "999", name: "Sub" }],
          resources: [{ id: 10, resource_type: "NOTE", add_desc: "1d", resource_note_meta_data: { note_id: "n1", title: "First" } }],
        },
      };
    }
    if (dir === "4443649" && page === 2) {
      return {
        h: { c: 0 },
        c: {
          has_next: 0,
          directories: [],
          resources: [{ id: 11, resource_type: "NOTE", add_desc: "2d", resource_note_meta_data: { note_id: "n2", title: "Second" } }],
        },
      };
    }
    return {
      h: { c: 0 },
      c: {
        has_next: 0,
        directories: [],
        resources: [{ id: 12, resource_type: "NOTE", add_desc: "3d", resource_note_meta_data: { note_id: "n3", title: "Nested" } }],
      },
    };
  });

  // Default single page
  const singleOut = capture(t);
  await program().parseAsync(["kb", "resources", "pn514r4n", "--json"], { from: "user" });
  assert.equal(JSON.parse(singleOut()).c.resources.length, 1);

  // --all multi-page
  const allOut = capture(t);
  await program().parseAsync(["kb", "resources", "pn514r4n", "--all", "--json"], { from: "user" });
  const allJson = JSON.parse(allOut());
  assert.equal(allJson.total, 2);
  assert.equal(allJson.pages_fetched, 2);
  assert.equal(allJson.recursive, false);

  // --recursive multi-dir
  const recOut = capture(t);
  await program().parseAsync(["kb", "resources", "pn514r4n", "--recursive"], { from: "user" });
  assert.match(recOut(), /recursive, 3 page\(s\)\) · 3 item\(s\)/);
  assert.match(recOut(), /First/);
  assert.match(recOut(), /Second/);
  assert.match(recOut(), /Nested/);
});
