import { promises as fs } from "node:fs";
import { getToken, ensureFreshToken } from "./auth.js";
import { decodeApiJson } from "./client.js";
import { join, extname } from "node:path";
import { getNoteFromLegacy } from "./api.js";
import { dataOf, idOf, listCatalog, object, positive, type Row } from "./catalog.js";
import { inventory } from "./knowledge.js";
import { assetFor, downloadAsset, folderPath, safeLabel } from "./local-files.js";
import { readOriginal } from "./original.js";
import { commitBackup, digest, metadata, newSnapshot, previousBackup, reuseSnapshot, type Entry } from "./snapshot.js";

export interface BackupOptions {
  out: string;
  topic?: string;
  limit?: number;
  originals?: boolean;
  attachments?: boolean;
  dryRun?: boolean;
}
interface Source {
  kind: "note" | "file" | "resource";
  id: string;
  row: Row;
  folders: string[];
  version: string;
  recheck: boolean;
}

// Only namespace local snapshots. The API still authenticates every request.
function currentAccount() {
  try {
    const part = getToken().split(".")[1];
    const claims = object(decodeApiJson(Buffer.from(part, "base64url").toString("utf8")));
    const uid = claims.uid ?? claims.user_id ?? claims.sub;
    if (typeof uid === "string" || typeof uid === "number") return digest("biji-account:" + uid);
  } catch {
    /* Opaque sessions do not expose an account ID. */
  }
  return null;
}

async function sources(scope: string, limit?: number) {
  const entries: Source[] = [];
  const seen = new Set<string>();
  let truncated = false;
  let directories: unknown[] = [];
  function add(kind: Source["kind"], id: string, row: Row, folders: string[], version: unknown) {
    const key = JSON.stringify([folders, kind, id]);
    if (seen.has(key)) return;
    if (limit && entries.length >= limit) {
      truncated = true;
      return;
    }
    seen.add(key);
    const recheck = kind === "note" && ![row.version, row.edit_time, row.updated_at, row.update_time].some(Boolean);
    entries.push({ kind, id, row, folders, version: digest(metadata(version)), recheck });
  }
  if (scope === "personal") {
    const data = await listCatalog({ all: true, sort: "edited-desc", maxItems: limit, compact: true });
    if (!data.has_more && data.total_items !== undefined && data.total_items > data.count) {
      throw new Error("Incomplete personal catalog. Retry without replacing the previous backup.");
    }
    truncated = data.has_more;
    for (const row of data.items) add("note", idOf(row.note_id), row, [], row);
  } else {
    const result = await inventory(scope.substring(3), { recursive: true });
    const parents = folderPath(result.directories, result.directory);
    directories = result.directories.map((d) => ({ id: d.id, parent_id: d.parent_id, name: d.name }));
    for (const r of result.resources) {
      const note = r.resource_note_meta_data;
      const file = r.resource_file_meta_data;
      const folders = parents(r.directory_id);
      if (note) add("note", idOf(note.note_id ?? note.id, "note ID"), note, folders, { note, updated: r.update_time });
      else if (file || r.resource_type === "FILE") add("file", idOf(r.id ?? file?.id), r, folders, r);
      else add("resource", idOf(r.id), r, folders, r);
    }
  }
  return { entries, directories, truncated };
}

async function write(dir: string, name: string, text: string) {
  await fs.writeFile(join(dir, name), text, { flag: "wx", mode: 0o600 });
}

async function saveAttachments(dir: string, note: Row) {
  const links = new Map<string, string>();
  const add = (item: unknown, image = false) => {
    if (!item) return;
    const meta = typeof item === "string" ? { url: item } : object(item, "attachment");
    if (!image && ["link", "url", "web_page"].includes(String(meta.type))) return;
    if ([false, 0, "false", "0"].includes(meta.allow_download as string))
      throw new Error("Attachment download not permitted");
    const raw = meta.original_url || meta.source_file_url || meta.url || meta.file_url || meta.large_url;
    if (!raw || typeof raw !== "string") throw new Error("Attachment has no downloadable original");
    const name = safeLabel(meta.file_name || meta.name || meta.title || "asset");
    const ext = extname(raw.split("?")[0]);
    links.set(raw, name + (!extname(name) && /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext : ""));
  };
  if (Array.isArray(note.attachments)) for (const item of note.attachments) add(item);
  if (Array.isArray(note.original_images)) for (const item of note.original_images) add(item, true);
  if (!links.size) return;
  await fs.mkdir(join(dir, "assets"), { mode: 0o700 });
  let i = 0;
  for (const [url, name] of links) await downloadAsset(url, join(dir, "assets", ++i + "-" + name));
}

async function detailOf(id: string) {
  const data = dataOf(await getNoteFromLegacy(id));
  const note = data.note ? object(data.note) : data;
  if (String(note.note_id) !== id) throw new Error("Detail ID does not match requested note");
  return note;
}

async function saveNote(dir: string, id: string, opts: BackupOptions, note: Row) {
  const body = note.content ?? note.body_text;
  const type = String(note.note_type ?? "");
  if (typeof body === "string" && body.trim()) await write(dir, "note.md", body);
  else if (
    !note.json_content &&
    !note.ref_content &&
    !(Array.isArray(note.attachments) && note.attachments.length) &&
    !(Array.isArray(note.original_images) && note.original_images.length)
  )
    throw new Error("Missing note content");
  await write(dir, "note.json", metadata(note));
  if (opts.originals !== false) {
    if (type === "ref") {
      if (typeof note.ref_content !== "string" || !note.ref_content.trim())
        throw new Error("Reference text is missing");
      await write(dir, "original.md", note.ref_content);
    } else if (["link", "audio", "local_audio", "local_video", "video", "meeting"].includes(type)) {
      const original = await readOriginal(id, AbortSignal.timeout(60000));
      await write(dir, "original.md", original.content);
    }
  }
  if (opts.attachments !== false) await saveAttachments(dir, note);
}

export async function backupLibrary(opts: BackupOptions) {
  const previous = await previousBackup(opts.out);
  await ensureFreshToken();
  const account = currentAccount();
  if (previous && previous.account !== account) throw new Error("Backup directory belongs to a different account");
  const scope = opts.topic !== undefined ? "kb:" + idOf(opts.topic, "topic") : (previous?.scope ?? "personal");
  if (previous && previous.scope !== scope) throw new Error("Backup directory is already bound to another scope");
  const limit = opts.limit === undefined ? undefined : positive(opts.limit, "limit");
  const source = await sources(scope, limit);
  const counts = { planned: 0, saved: 0, unchanged: 0, failed: 0, deferred: 0 };
  const entries: Entry[] = [];
  const items: Array<{ id: string; kind: string; path: string; status: string; error?: string }> = [];
  let stop = false;
  for (const item of source.entries) {
    const { kind, id, row, folders } = item;
    const ref = { id, kind, path: join(...folders, kind + "s", id) };
    if (stop) {
      counts.deferred++;
      items.push({ ...ref, status: "deferred" });
      continue;
    }
    try {
      const detail = item.recheck && !opts.dryRun ? await detailOf(id) : undefined;
      const version = digest(
        [
          account,
          item.version,
          detail ? metadata(detail) : "",
          opts.originals !== false,
          opts.attachments !== false,
        ].join(":"),
      ).slice(0, 24);
      const path = join(ref.path, version);
      ref.path = path;
      const file = kind === "file" ? assetFor(row) : undefined;
      if (file?.blocked) throw new Error("File download not allowed");
      const existing = await reuseSnapshot(opts.out, path, id, kind);
      if (existing) {
        counts.unchanged++;
        entries.push(existing);
        items.push({ ...ref, status: "unchanged" });
        continue;
      }
      if (opts.dryRun) {
        counts.planned++;
        items.push({ ...ref, status: "planned" });
        continue;
      }
      const title = String(row.title || file?.name || row.name || id);
      const entry = await newSnapshot(opts.out, { ...ref, title }, async (dir) => {
        if (kind === "note") await saveNote(dir, id, opts, detail ?? (await detailOf(id)));
        else {
          await write(dir, "resource.json", metadata(row));
          if (file)
            await downloadAsset(
              file.url,
              join(dir, ["resource.json", "snapshot.json"].includes(file.name) ? "file-" + file.name : file.name),
            );
        }
      });
      entries.push(entry);
      counts.saved++;
      items.push({ ...ref, status: "saved" });
    } catch (err) {
      counts.failed++;
      items.push({ ...ref, status: "failed", error: (err as Error).message });
      if ([401, 403, 429, 4001, 40014].includes(Number((err as { code?: unknown }).code))) stop = true;
    }
  }
  const complete = !opts.dryRun && !source.truncated && !counts.failed && !counts.deferred;
  const current = new Set(entries.map((e) => e.kind + ":" + e.id));
  const absent = complete
    ? (previous?.entries.filter((e) => !current.has(e.kind + ":" + e.id)).length ?? 0)
    : undefined;
  if (complete)
    await commitBackup(opts.out, scope, entries, source.directories, previous, account, {
      originals: opts.originals !== false,
      attachments: opts.attachments !== false,
    });
  return { scope, dry_run: !!opts.dryRun, complete, truncated: source.truncated, absent, counts, items };
}
