import { checkApiResponse, LEGACY_API, noteIdOf, request } from "./client.js";

export type Row = Record<string, unknown>;

export function object(value: unknown, context = "response"): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid " + context);
  return value as Row;
}

export function dataOf(response: unknown): Row {
  checkApiResponse(response);
  const envelope = object(response);
  const wrapped = object(envelope.c ?? envelope.data ?? envelope);
  return wrapped.data && !Array.isArray(wrapped.data) ? object(wrapped.data) : wrapped;
}

export function rowsOf(value: unknown, label = "items"): Row[] {
  if (!Array.isArray(value)) throw new Error("Invalid " + label + " list");
  return value.map((item) => object(item, label));
}

export function positive(value: unknown, name: string, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error(name + " must be a positive integer up to " + max);
  return n;
}

export function flag(value: unknown): boolean {
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0" || value == null) return false;
  throw new Error("Invalid pagination flag");
}

export function idOf(value: unknown, label = "ID"): string {
  const id = noteIdOf(value);
  if (!id) throw new Error("Invalid " + label);
  return id;
}

export function timestamp(value: unknown): number {
  if (value == null || value === "") return NaN;
  if (typeof value === "number" || /^\d+$/.test(String(value))) {
    const n = Number(value);
    return n < 1e12 ? n * 1000 : n;
  }
  return Date.parse(String(value));
}

export function boundary(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const match = /^(\d{4}-\d{2}-\d{2})(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.exec(value);
  const parsed = Date.parse(value.length === 10 ? value + "T00:00:00" : value);
  if (!match || !Number.isFinite(parsed) || new Date(match[1]).toISOString().slice(0, 10) !== match[1]) {
    throw new Error("Expected YYYY-MM-DD or ISO timestamp with timezone");
  }
  return parsed;
}

export interface CatalogOptions {
  /** Backup uses a bounded projection to avoid retaining full list previews. */
  compact?: boolean;
  maxItems?: number;
  all?: boolean;
  limit?: number;
  cursor?: string;
  sort?: string;
  type?: string;
  source?: string;
  time?: string;
  since?: string;
  until?: string;
}

const dates = {
  created: (row: Row) => timestamp(row.created_at ?? row.create_time),
  edited: (row: Row) =>
    timestamp(row.edit_time || row.edited_at || row.updated_at || row.update_time || row.created_at),
};
const sorts: Record<string, string> = {
  "created-desc": "create_desc",
  "created-asc": "create_asc",
  "edited-desc": "edit_desc",
  "edited-asc": "edit_asc",
};
const categories: Record<string, string> = {
  all: "all",
  text: "plain_text",
  plain_text: "plain_text",
  image: "img_text",
  img_text: "img_text",
  audio: "audio",
  link: "link",
  recorder: "recorder",
};

export async function listCatalog(options: CatalogOptions = {}) {
  const { sort = "created-desc", type = "all", time = "created", source, all = false } = options;
  if (!Object.hasOwn(sorts, sort) || !Object.hasOwn(categories, type))
    throw new Error("Unknown sort or note type. See list --help");
  if (time !== "created" && time !== "edited") throw new Error("--time must be created or edited");
  if (source !== undefined && !/^[a-zA-Z0-9_-]+(,[a-zA-Z0-9_-]+)*$/.test(source)) throw new Error("Invalid --source");
  const since = boundary(options.since, -Infinity),
    until = boundary(options.until, Infinity);
  if (since >= until) throw new Error("--until must be later than --since");
  const limit = positive(options.limit ?? (all ? 50 : 20), "limit", 100);
  const items: Row[] = [];
  const cursors = new Set<string>(),
    ids = new Set<string>();
  let cursor = options.cursor,
    pages = 0;
  const date = sorts[sort].startsWith("create") ? "created" : "edited";
  const ascending = sort.endsWith("asc");
  let total: number | undefined;
  while (true) {
    if (++pages > 10000) throw new Error("Page limit reached before list completion");
    if (cursor) cursors.add(cursor);
    const response = await request(LEGACY_API, "/voicenotes/web/notes/list", {
      params: {
        limit: options.maxItems ? Math.min(limit, options.maxItems - items.length) : all ? limit : limit - items.length,
        cursor,
        sort: sorts[sort],
        category: categories[type],
        sources: source,
        exclude_sources: "",
      },
    });
    const data = dataOf(response);
    const list = rowsOf(data.list ?? data.items, "note");
    if (typeof data.total_items === "number") total = data.total_items;
    let reachedEnd = false;
    for (const item of list) {
      const id = idOf(item.note_id ?? item.id, "note_id");
      if (ids.has(id)) continue;
      ids.add(id);
      const when = dates[time](item);
      if ((options.since || options.until) && !Number.isFinite(when))
        throw new Error("Missing or invalid " + time + " timestamp");
      if (when < since || when >= until) {
        if (time === date && (ascending ? when >= until : when < since)) reachedEnd = true;
        continue;
      }
      if (options.maxItems && items.length >= options.maxItems) throw new Error("Server exceeded requested list size");
      if (options.compact) {
        const {
          title,
          note_type,
          created_at,
          edit_time,
          updated_at,
          version,
          tags,
          parent_id,
          timestamps,
          update_time,
        } = item;
        items.push({
          note_id: id,
          title,
          note_type,
          created_at,
          edit_time,
          updated_at,
          version,
          tags,
          parent_id,
          timestamps,
          update_time,
        });
      } else items.push({ ...item, note_id: id });
    }
    const more = flag(data.has_more);
    const next = String(data.next_cursor ?? "");
    if (!more || reachedEnd) {
      cursor = undefined;
      break;
    }
    if (!next || cursors.has(next) || !list.length) throw new Error("Note pagination stalled");
    cursor = next;
    if ((!all && items.length >= limit) || (options.maxItems && items.length >= options.maxItems)) break;
  }
  items.sort((a, b) => (dates[date](a) - dates[date](b)) * (ascending ? 1 : -1));
  return { items, count: items.length, pages, total_items: total, has_more: !!cursor, next_cursor: cursor ?? null };
}
