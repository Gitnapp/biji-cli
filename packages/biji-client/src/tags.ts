import { getNoteFromLegacy, listTags, removeNoteTag } from "./api.js";
import { BijiApiError, NOTES_API, request } from "./client.js";
import { dataOf, flag, idOf, object, positive, rowsOf, type Row } from "./catalog.js";

export function names(tags: string[]): string[] {
  const clean = [...new Set(tags.map((s) => s.trim()))];
  if (clean.some((s) => !s)) throw new Error("Tag names cannot be empty");
  return clean;
}

export interface TagListOptions {
  all?: boolean;
  limit?: number;
  page?: number;
  cursor?: string;
}

export async function tagCatalog(tagId: string | undefined, opts: TagListOptions = {}) {
  const limit = positive(opts.limit ?? 20, "limit", 100);
  let page = positive(opts.page ?? 1, "page");
  let cursor = opts.cursor ? idOf(opts.cursor) : "0";
  const items: Row[] = [];
  const ids = new Set<string>();
  let more = false,
    pages = 0;
  do {
    const response = tagId
      ? await request(NOTES_API, "/voicenotes/web/tags/" + idOf(tagId) + "/note_list", {
          params: { page_size: limit, since_note_id: cursor },
        })
      : await listTags(page, limit);
    const data = dataOf(response);
    const batch = rowsOf(data.items ?? data.list ?? data.tags ?? [], "tag");
    if (!("items" in data || "list" in data || "tags" in data)) throw new Error("Unknown tag list format");
    const count = items.length;
    for (const row of batch) {
      const id = idOf(tagId ? row.note_id : row.id);
      if (!ids.has(id)) {
        ids.add(id);
        items.push(row);
      }
    }
    more = flag(data.has_more ?? data.has_next ?? batch.length === limit);
    if (more && (count === items.length || pages >= 9999)) throw new Error("Tag pagination stalled");
    if (tagId && more) cursor = idOf(batch.at(-1)?.note_id);
    page++;
    pages++;
  } while (opts.all && more);
  return {
    items,
    count: items.length,
    has_more: more,
    next_cursor: tagId && more ? cursor : undefined,
    next_page: !tagId && more ? page : undefined,
  };
}

export async function mergeNoteTags(noteId: string, tags: string[]) {
  const id = idOf(noteId);
  const note = dataOf(await getNoteFromLegacy(id));
  if (!note.note_id || !Array.isArray(note.tags)) throw new Error("Existing tags unavailable, refusing to overwrite");
  if (String(note.note_id) !== id && String(note.prime_id) !== id) throw new Error("Note does not match requested ID");
  const current = note.tags.map((t) => object(t, "tag"));
  if (current.some((t) => typeof t.name !== "string")) throw new Error("Invalid existing tag");
  const missing = names(tags).filter((name) => !current.some((t) => t.name === name));
  if (!missing.length) return false;
  const added = missing.map((name) => ({ id: "0", name, type: "manual" }));
  await request(NOTES_API, "/voicenotes/web/notes/" + id + "/tags", {
    method: "POST",
    body: { tags: [...current, ...added] },
  });
  return true;
}

export async function batchTags(noteIds: string[], op: { add: string[] } | { remove: string }, dryRun = false) {
  const ids = [...new Set(noteIds.map((id) => idOf(id, "note ID")))];
  if (!ids.length) throw new Error("Provide at least one note ID");
  const action = "add" in op ? { add: names(op.add) } : { remove: idOf(op.remove, "tag ID") };
  const items: Array<{ note_id: string; status: string; error?: string }> = [];
  let stop = false;
  for (const note_id of ids) {
    if (dryRun) {
      items.push({ note_id, status: "planned" });
      continue;
    }
    if (stop) {
      items.push({ note_id, status: "deferred" });
      continue;
    }
    try {
      let changed = true;
      if (action.add) changed = await mergeNoteTags(note_id, action.add);
      else await removeNoteTag(note_id, action.remove);
      items.push({ note_id, status: changed ? "changed" : "skipped" });
    } catch (err) {
      items.push({ note_id, status: "failed", error: (err as Error).message });
      if (err instanceof BijiApiError && [401, 403, 429, 4001, 40014].includes(err.code ?? 0)) stop = true;
    }
  }
  const count = (s: string) => items.filter((x) => x.status === s).length;
  return {
    ...action,
    dry_run: dryRun,
    changed: count("changed"),
    skipped: count("skipped"),
    failed: count("failed"),
    deferred: count("deferred"),
    items,
  };
}
