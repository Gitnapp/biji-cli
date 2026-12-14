import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join, dirname } from "node:path";
import { localPath, publishFile, sha256File, statIfPresent } from "./local-files.js";
import { object, type Row } from "./catalog.js";

export const digest = (data: string) => createHash("sha256").update(data).digest("hex");
const format = "biji-backup/1";
export type Entry = { id: string; kind: string; path: string; title: string; files: Record<string, string> };
export type Manifest = {
  account: string | null;
  format: string;
  scope: string;
  completed_at: string;
  entries: Entry[];
  directories: unknown[];
  index_hash: string;
  checksum: string;
};

// Persist usable metadata, not signed URL queries or authentication fields.
export function metadata(input: unknown): string {
  return JSON.stringify(
    input,
    (key, value) => {
      if (
        /^(?:authorization|cookie|token|refresh_token|access_token|accessid|policy|signature|put_sign_url|put_callback|api_key|client_secret)$/i.test(
          key,
        )
      )
        return undefined;
      if (typeof value === "string")
        return value.replace(/https?:\/\/[^\s"<>\\?]+\?[^\s"<>\\]*/gi, (s) =>
          /signature=|token=|expires=|ossaccesskeyid=|x-oss-|x-amz-|auth_key=/i.test(s) ? s.split("?")[0] : s,
        );
      return value;
    },
    2,
  );
}

export async function previousBackup(out: string): Promise<Manifest | undefined> {
  const target = await localPath(out, "manifest.json");
  if (!target.exists) return;
  const parsed = object(JSON.parse(await fs.readFile(target.full, "utf8")));
  const { checksum, ...rest } = parsed;
  if (
    parsed.format !== format ||
    !Array.isArray(parsed.entries) ||
    typeof parsed.scope !== "string" ||
    digest(JSON.stringify(rest)) !== checksum
  )
    throw new Error("Unrecognized or edited manifest.json. Use a different output folder.");
  return parsed as Manifest;
}

export async function reuseSnapshot(out: string, dir: string, id: string, kind: string): Promise<Entry | undefined> {
  const meta = await localPath(out, join(dir, "snapshot.json"));
  if (!meta.exists) {
    if (await statIfPresent(dirname(meta.full))) throw new Error("Unrecognized local snapshot");
    return;
  }
  const { checksum, ...entry } = object(JSON.parse(await fs.readFile(meta.full, "utf8")));
  if (entry.id !== id || entry.kind !== kind || entry.path !== dir || digest(JSON.stringify(entry)) !== checksum)
    throw new Error("Snapshot record was edited");
  for (const [file, hash] of Object.entries(object(entry.files))) {
    const target = await localPath(out, join(dir, file));
    if (!target.exists || (await sha256File(target.full)) !== hash)
      throw new Error("Local file missing or changed: " + file);
  }
  return entry as Entry;
}

async function checksums(base: string, dir = ""): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const f of await fs.readdir(join(base, dir), { withFileTypes: true })) {
    const key = join(dir, f.name);
    if (f.isDirectory()) Object.assign(files, await checksums(base, key));
    else if (f.isFile()) files[key] = await sha256File(join(base, key));
    else throw new Error("Unexpected file in snapshot");
  }
  return files;
}

/** Publish each entire revision at once so interrupted runs have a durable checkpoint. */
export async function newSnapshot(
  out: string,
  info: Omit<Entry, "files">,
  populate: (staging: string) => Promise<void>,
): Promise<Entry> {
  const destination = await localPath(out, info.path, true);
  if (destination.exists) throw new Error("Destination exists");
  const tmp = join(dirname(destination.full), "." + randomUUID() + ".partial");
  await fs.mkdir(tmp, { mode: 0o700 });
  try {
    await populate(tmp);
    const entry = { ...info, files: await checksums(tmp) };
    await fs.writeFile(
      join(tmp, "snapshot.json"),
      JSON.stringify({ ...entry, checksum: digest(JSON.stringify(entry)) }, null, 2),
      { mode: 0o600, flag: "wx" },
    );
    if (await statIfPresent(destination.full)) throw new Error("Concurrent backup to this folder");
    await fs.rename(tmp, destination.full);
    return entry;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function putGenerated(out: string, file: string, content: string, previous?: string) {
  const dest = await localPath(out, file, true);
  if (!dest.exists) return publishFile(dest.full, content);
  const current = await sha256File(dest.full);
  if (current === digest(content)) return;
  if (!previous || previous !== current) throw new Error("Local " + file + " was modified. Refusing to overwrite.");
  const tmp = join(out, "." + randomUUID() + ".tmp");
  try {
    await fs.writeFile(tmp, content, { flag: "wx", mode: 0o600 });
    await fs.rename(tmp, dest.full);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function commitBackup(
  out: string,
  scope: string,
  entries: Entry[],
  directories: unknown[],
  prior: Manifest | undefined,
  account: string | null,
  coverage: { originals: boolean; attachments: boolean },
) {
  const rows = entries.map((e) => {
    const links = Object.keys(e.files).map((name) => {
      const href = join(e.path, name).split(/[\\/]/).map(encodeURIComponent).join("/");
      return '<a href="' + href + '">' + escape(name) + "</a>";
    });
    return "<li><strong>" + escape(e.title || e.id) + "</strong> " + links.join(" · ") + "</li>";
  });
  const html =
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>笔记备份</title><style>body{font:16px/1.7 system-ui;margin:4em auto;padding:0 2em;max-width:70em}li{margin:1em 0;overflow-wrap:anywhere}strong{display:block}a{color:#00665e}</style>" +
    "<h1>笔记备份</h1><p>" +
    escape(scope) +
    " · " +
    entries.length +
    " 项</p><ol>" +
    rows.join("\n") +
    "</ol></html>";
  const manifest = {
    format,
    scope,
    account,
    coverage,
    completed_at: new Date().toISOString(),
    entries,
    directories,
    index_hash: digest(html),
  };
  const record = JSON.stringify({ ...manifest, checksum: digest(JSON.stringify(manifest)) }, null, 2);
  const current = await previousBackup(out);
  if (current?.checksum !== prior?.checksum) throw new Error("Manifest changed during backup");
  await putGenerated(out, "index.html", html, prior?.index_hash);
  await putGenerated(out, "manifest.json", record, prior ? digest(JSON.stringify(prior, null, 2)) : undefined);
}
