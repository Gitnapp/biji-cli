import { promises as fs, createReadStream, createWriteStream } from "node:fs";
import { join, dirname, resolve, isAbsolute } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type KbDirectoryEntry, type KbResourceEntry } from "./flows.js";
import { remoteAsset } from "./transfers.js";
import { idOf, positive } from "./catalog.js";
import { inventory, type LibraryOptions } from "./knowledge.js";

/** Remote titles are labels only. Never resolve an untrusted path. */
export function safeLabel(input: unknown) {
  const clean = String(input ?? "")
    .normalize("NFKC")
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  return Array.from(clean).slice(0, 48).join("") || "untitled";
}

export function folderPath(dirs: KbDirectoryEntry[], root: string) {
  const byId = new Map(dirs.map((d) => [String(d.id), d]));
  return (start?: number | string) => {
    let id = String(start ?? root);
    const result: string[] = [];
    const seen = new Set<string>();
    while (id !== root) {
      const dir = byId.get(id);
      if (!dir || seen.has(id)) throw new Error("Unknown or cyclic folder path");
      seen.add(id);
      result.unshift(idOf(id) + "-" + safeLabel(dir.name));
      id = String(dir.parent_id ?? root);
    }
    return result;
  };
}

export async function statIfPresent(file: string) {
  try {
    return await fs.lstat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}

export async function localPath(root: string, relative: string, create = false) {
  if (!root.trim() || isAbsolute(relative)) throw new Error("Invalid output location");
  const parts = relative.split(/[\\/]/);
  if (parts.some((x) => !x || x === ".." || x === ".")) throw new Error("Unsafe output path");
  let dir = resolve(root);
  const file = parts.pop()!;
  for (const part of ["", ...parts]) {
    dir = join(dir, part);
    if (create) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const stat = await statIfPresent(dir);
    if (stat && !stat.isDirectory()) throw new Error("Refusing symlink or invalid directory");
  }
  const full = join(dir, file);
  const stat = await statIfPresent(full);
  if (stat && (!stat.isFile() || !stat.size)) throw new Error("Refusing symlink, empty or special file");
  return { full, exists: !!stat };
}

export async function sha256File(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function publishFile(target: string, source: string | Readable, expectedBytes?: number) {
  const tmp = join(dirname(target), "." + randomUUID() + ".part");
  try {
    if (typeof source === "string") await fs.writeFile(tmp, source, { flag: "wx", mode: 0o600 });
    else await pipeline(source, createWriteStream(tmp, { flags: "wx", mode: 0o600 }));
    const info = await fs.stat(tmp);
    if (!info.size || (expectedBytes !== undefined && expectedBytes !== info.size))
      throw new Error("Empty or truncated file");
    await fs.link(tmp, target);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function downloadAsset(url: unknown, target: string) {
  const safe = remoteAsset(url);
  const response = await fetch(safe, { redirect: "error", signal: AbortSignal.timeout(600000) }).catch(() => {
    throw new Error("Storage download failed");
  });
  if (!response.ok || !response.body || response.status === 206) {
    await response.body?.cancel();
    throw new Error("Download HTTP " + response.status);
  }
  const bytes = response.headers.get("content-length");
  const expected = bytes && !response.headers.has("content-encoding") ? Number(bytes) : undefined;
  await publishFile(target, Readable.from(response.body as unknown as AsyncIterable<Uint8Array>), expected);
}

export function assetFor(row: KbResourceEntry) {
  const meta = row.resource_file_meta_data;
  if (!meta) throw new Error("Missing file metadata");
  const blocked = [row.allow_download, meta.allow_download].some((x) => [false, 0, "0", "false"].includes(x as string));
  return {
    name: safeLabel(meta.name ?? row.name),
    blocked,
    url: meta.source_file_url || meta.original_url || meta.file_url || meta.url,
  };
}

export interface DownloadOptions extends LibraryOptions {
  out: string;
  limit?: number;
  dryRun?: boolean;
  ids?: string[];
}
export async function downloadLibrary(alias: string, opts: DownloadOptions) {
  const limit = opts.limit === undefined ? Infinity : positive(opts.limit, "limit");
  const requested = new Set((opts.ids ?? []).map((id) => idOf(id, "resource ID")));
  const { resources, directories, directory } = await inventory(alias, { ...opts, type: "file" });
  const parents = folderPath(directories, directory);
  const counts = { saved: 0, existing: 0, denied: 0, failed: 0, planned: 0, deferred: 0 };
  const items: Array<{ id: string; status: string; path?: string; error?: string }> = [];
  const seen = new Set<string>();
  let used = 0;
  for (const row of resources) {
    if (!row.resource_file_meta_data && String(row.resource_type).toUpperCase() !== "FILE") continue;
    const id = idOf(row.id ?? row.resource_file_meta_data?.id, "resource ID");
    if (seen.has(id) || (requested.size && !requested.has(id))) continue;
    seen.add(id);
    try {
      const asset = assetFor(row);
      const path = join(...parents(row.directory_id), id + "-" + asset.name);
      if (asset.blocked) {
        counts.denied++;
        items.push({ id, path, status: "denied" });
        continue;
      }
      const { exists } = await localPath(opts.out, path);
      if (exists) {
        counts.existing++;
        items.push({ id, path, status: "existing" });
        continue;
      }
      if (used >= limit) {
        counts.deferred++;
        items.push({ id, path, status: "deferred" });
        continue;
      }
      const url = remoteAsset(asset.url);
      used++;
      if (opts.dryRun) {
        counts.planned++;
        items.push({ id, path, status: "planned" });
        continue;
      }
      const target = await localPath(opts.out, path, true);
      await downloadAsset(url, target.full);
      counts.saved++;
      items.push({ id, path, status: "saved" });
    } catch (err) {
      counts.failed++;
      items.push({ id, status: "failed", error: (err as Error).message });
    }
  }
  for (const id of requested)
    if (!seen.has(id)) {
      counts.failed++;
      items.push({ id, status: "failed", error: "Requested file not in this scope" });
    }
  return { counts, items, dry_run: !!opts.dryRun };
}
