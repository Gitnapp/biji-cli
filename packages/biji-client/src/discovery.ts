import { searchNotes } from "./api.js";
import { dataOf, flag, idOf, object, positive, rowsOf, type Row } from "./catalog.js";
import { LEGACY_API, NOTES_API, OPEN_API, request } from "./client.js";
import { resourceRequest } from "./openapi.js";

export const scopes = ["notes", "files", "kb", "works", "chats", "books"] as const;
export type SearchScope = (typeof scopes)[number];

export function noteResults(response: unknown) {
  const data = dataOf(response);
  const items = rowsOf(data.items ?? data.notes, "search result");
  return { items, total: data.total ?? items.length, has_more: flag(data.has_more) };
}

async function searchPage(scope: SearchScope, query: string, page: number, limit: number, workType: string) {
  if (scope === "notes") return noteResults(await searchNotes(query, page, limit));
  if (scope === "files" || scope === "kb") {
    const files = scope === "files";
    const data = dataOf(
      await request(NOTES_API, "/knowledge/mind/v1/app/recommend/search", {
        params: { search_type: files ? "files" : "my_topic", keyword: query, page: files ? page : page - 1 },
        extraHeaders: { "X-Av": "1.2.2" },
      }),
    );
    if (!("recommend_has_more" in data || "recommend_topic_list" in data || "recommend_file_list" in data))
      throw new Error("Unexpected recommendation response");
    const list = files ? (data.recommend_file_list as Row)?.resources : data.recommend_topic_list;
    return { items: rowsOf(list ?? []), has_more: flag(data.recommend_has_more) };
  }
  const data =
    scope === "books"
      ? dataOf(
          await request(OPEN_API, "/v1/web/topic/mine/search", {
            params: { name: query, page, page_size: limit },
            extraHeaders: { "X-Topic-Scope": "BOOKSPACE" },
          }),
        )
      : dataOf(
          await request(LEGACY_API, "/voicenotes/mind/app/v1/search/" + (scope === "works" ? "work" : "chat"), {
            params: { query, page, size: limit, type: scope === "works" ? workType : undefined },
          }),
        );
  return {
    items: rowsOf((scope === "books" ? data.topics : data.items) ?? (data.total === 0 ? [] : undefined)),
    has_more: flag(data.has_more),
  };
}

export interface SearchOptions {
  scope?: string;
  limit?: number;
  page?: number;
  workType?: string;
}
export async function globalSearch(query: string, opts: SearchOptions = {}) {
  const { scope = "all", workType = "work" } = opts;
  if (!query.trim()) throw new Error("Empty search query");
  if (!["all", ...scopes].includes(scope)) throw new Error("Unknown search scope");
  if (!["work", "seed", "journal", "report"].includes(workType)) throw new Error("Unknown work type");
  const page = positive(opts.page ?? 1, "page");
  const limit = positive(opts.limit ?? 20, "limit", 100);
  const items: Array<{ scope: SearchScope; record: Row }> = [];
  const errors: Array<{ scope: SearchScope; error: string }> = [];
  const pages: Partial<Record<SearchScope, { has_more: boolean; omitted: number }>> = {};
  for (const key of scopes) {
    if (scope !== "all" && scope !== key) continue;
    try {
      const result = await searchPage(key, query, page, limit, workType);
      pages[key] = { has_more: result.has_more, omitted: Math.max(0, result.items.length - limit) };
      for (const record of result.items.slice(0, limit)) items.push({ scope: key, record });
    } catch (err) {
      errors.push({ scope: key, error: (err as Error).message });
    }
  }
  return { items, count: items.length, page, pages, errors, partial: errors.length > 0 };
}

export async function semanticSearch(query: string, topic?: string, limit = 3) {
  if (!query.trim()) throw new Error("Empty search query");
  const payload = {
    query,
    top_k: positive(limit, "top_k", 10),
    topic_id: topic === undefined ? undefined : idOf(topic, "topic alias"),
  };
  const data = await resourceRequest(topic ? "recall/knowledge" : "recall", payload, "POST");
  const results = rowsOf(data.results, "recall");
  return { ...data, results, is_exhaustive: false, partial: flag(data.partial) };
}

export function describeHit(row: Row): string {
  const meta = row.resource_file_meta_data || row.resource_note_meta_data;
  const r = meta && typeof meta === "object" ? { ...row, ...object(meta) } : row;
  const id = r.note_id ?? r.session_id ?? r.id_alias ?? r.id ?? r.file_id ?? "";
  const summary = [r.title ?? r.name ?? r.file_name, r.hit_content ?? r.snippet ?? r.content ?? r.summary]
    .filter((x) => typeof x === "string")
    .join(" ")
    .replace(/<\/?hl>/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 180);
  return [id, summary].filter(Boolean).join("\t") || "(untitled)";
}
