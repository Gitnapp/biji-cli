import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";

interface Call {
  path: string;
  method: string;
  body: any;
  headers: Record<string, string>;
}
export function session(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "biji-offline-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preload = join(root, "offline.cjs");
  const cli = resolve(__dirname, "../dist/biji.js");
  writeFileSync(
    preload,
    `
    const fs = require('node:fs');
    const replies = JSON.parse(fs.readFileSync('responses.json','utf8'));
    global.fetch = async (url, init={}) => {
      const u = new URL(url);
      const headers = Object.fromEntries(new Headers(init.headers));
      const body = init.body instanceof FormData ? Array.from(init.body.keys())
        : typeof init.body === 'string' ? JSON.parse(init.body) : null;
      fs.appendFileSync('calls.jsonl', JSON.stringify({path:u.pathname+u.search, method:init.method||'GET',headers,body})+'\\n');
      if (!replies.length) throw Error('Unexpected network request');
      const r = replies.shift();
      if (r?.transportError) throw Error("mock disconnect");
      if (r?.wire != null) return new Response(r.wire,{status:r.status??200});
      return Response.json(r);
    };
  `,
  );
  function run(args: string[], responses: unknown[] = [], overrides: Record<string, string> = {}) {
    writeFileSync(join(root, "calls.jsonl"), "");
    writeFileSync(join(root, "responses.json"), JSON.stringify(responses));
    const result = spawnSync(process.execPath, ["--require", preload, cli, ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 12000,
      input: "",
      env: { HOME: root, XDG_CONFIG_HOME: root, PATH: process.env.PATH, EDITOR: "false", TZ: "UTC", ...overrides },
    });
    if (result.error) throw result.error;
    const calls: Call[] = readFileSync(join(root, "calls.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    return { ...result, calls, json: () => JSON.parse(result.stdout) };
  }
  return { run, root };
}
export const ok = (c: unknown) => ({ h: { c: 0 }, c });
export const limited = { h: { c: 40014, e: "slow down" } };
export const appAuth = { BIJI_API_KEY: "mock-api", BIJI_CLIENT_ID: "mock-app", BIJI_TOKEN: "mock-web" };
