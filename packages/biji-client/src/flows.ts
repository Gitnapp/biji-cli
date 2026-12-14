import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  aiAnalyzeLink,
  getLocalAudioUploadToken,
  getLocalVideoUploadToken,
  listKbManagedTopics,
  listKbTopicResources,
  uploadMediaToOss,
  aiAnalyzeLocalAudio,
  aiAnalyzeLocalVideo,
  type AiAnalyzeLinkOptions,
  type LocalMediaKind,
  type LocalMediaTokenResponse,
} from "./api.js";
import { checkApiResponse, LEGACY_API, request, type SseOptions } from "./client.js";
import { markdownToTipTap } from "./markdown.js";
import type { BijiResp, KbTopic, NoteSummary } from "./types.js";

// ──────────────────── Knowledge Base ────────────────────

function hasNext(value: unknown): boolean {
  if (value === true || value === 1 || value === "1") return true;
  if (value == null || value === false || value === 0 || value === "0") return false;
  throw new Error("Unrecognized KB pagination flag");
}

async function* managedTopicPages(signal?: AbortSignal) {
  const seen = new Set<string>();
  const size = 50;
  for (let page = 1; page <= 500; page++) {
    const res = await listKbManagedTopics(page, size, 0, signal);
    checkApiResponse(res);
    const data = res?.c;
    if (!data || typeof data !== "object" || (!("list" in data) && data.count !== 0)
      || (data.list != null && !Array.isArray(data.list))) throw new Error("Invalid KB topic list");
    const list = data.list ?? [];
    const fresh: KbTopic[] = [];
    for (const topic of list) {
      if (topic?.id == null || !topic.id_alias) throw new Error("Invalid KB topic identifier");
      const id = String(topic.id);
      if (!seen.has(id)) { seen.add(id); fresh.push(topic); }
    }
    const more = data.has_more != null ? hasNext(data.has_more)
      : data.count != null ? seen.size < data.count : list.length === size;
    if (!fresh.length && (more || list.length)) throw new Error(`KB topic pagination stalled on page ${page}`);
    yield fresh;
    if (!more) return;
  }
  throw new Error("KB topic page limit reached before completion");
}

export async function listAllKbManagedTopics() {
  const list: KbTopic[] = [];
  let pages = 0;
  for await (const topics of managedTopicPages()) {
    pages++;
    list.push(...topics);
  }
  return { c: { list, count: list.length, has_more: false }, pages_fetched: pages };
}

export async function resolveKbTopic(aliasOrId: string, signal?: AbortSignal) {
  for await (const topics of managedTopicPages(signal)) {
    const t = topics.find(x => x.id_alias === aliasOrId || String(x.id) === aliasOrId);
    if (t) return {
      topic_id: String(t.id),
      id_alias: t.id_alias,
      topic_directory_id: String(t.root_dir?.id ?? ""),
      name: t.name,
      description: t.description ?? "",
    };
  }
  throw new Error(`KB topic not found: ${aliasOrId}. Run biji kb list --all.`);
}

export interface KbDirectoryEntry {
  id: number | string;
  name?: string;
  parent_id?: number | string;
  [k: string]: unknown;
}

export interface KbResourceEntry {
  id?: number | string;
  directory_id?: number | string;
  resource_type?: string;
  add_desc?: string;
  resource_note_meta_data?: {
    id?: string;
    note_id?: string;
    title?: string;
    content?: string;
    [k: string]: unknown;
  } | null;
  resource_file_meta_data?: {
    id?: string;
    name?: string;
    [k: string]: unknown;
  } | null;
  [k: string]: unknown;
}

export interface ListAllKbResourcesOptions {
  /** Also traverse subdirectories returned by each directory listing. */
  recursive?: boolean;
  sort?: string;
  resourceType?: number;
  /** Safety cap per directory to prevent infinite loops on malformed responses. */
  maxPages?: number;
}

export interface ListAllKbResourcesResult {
  resources: KbResourceEntry[];
  directories: KbDirectoryEntry[];
  pages_fetched: number;
  total: number;
}

async function* resourcePages(alias: string, dir: string | number, options: ListAllKbResourcesOptions = {}) {
  const maxPages = options.maxPages ?? 500;
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) throw new Error("maxPages must be a positive integer");
  const seen = new Set<string>();
  const dirs = new Set<string>();
  for (let page = 1; page <= maxPages; page++) {
    const res = await listKbTopicResources(alias, dir, { page, sort: options.sort, resourceType: options.resourceType });
    checkApiResponse(res);
    const data = res?.c as {
      resources?: KbResourceEntry[] | null;
      directories?: KbDirectoryEntry[] | null;
      has_next?: unknown;
    } | undefined;
    if (!data || typeof data !== "object" || !("resources" in data || "directories" in data || "has_next" in data)
      || !Array.isArray(data.resources ?? []) || !Array.isArray(data.directories ?? [])) {
      throw new Error(`Invalid KB resource page ${page} for directory ${dir}`);
    }
    const items = (data.resources ?? []).filter(item => {
      if (item.id == null) return true;
      const id = String(item.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    const subdirs = (data.directories ?? []).filter(sub => {
      if (sub?.id == null || !String(sub.id) || dirs.has(String(sub.id))) return false;
      dirs.add(String(sub.id));
      return true;
    });
    const more = hasNext(data.has_next);
    if (more && !items.length && !subdirs.length) throw new Error(`KB pagination stalled in directory ${dir} on page ${page}`);
    yield { items, subdirs };
    if (!more) return;
  }
  throw new Error(`KB page limit reached in directory ${dir} before completion`);
}

export async function listAllKbTopicResources(
  topicIdAlias: string,
  directoryId: number | string,
  options: ListAllKbResourcesOptions = {},
): Promise<ListAllKbResourcesResult> {
  const resources: KbResourceEntry[] = [];
  const directories: KbDirectoryEntry[] = [];
  const seen = new Set([String(directoryId)]);
  const queue = [String(directoryId)];
  let pagesFetched = 0;
  // The iterator sees newly enqueued children without shifting the whole array.
  for (const dir of queue) {
    for await (const { items, subdirs } of resourcePages(topicIdAlias, dir, options)) {
      pagesFetched++;
      for (const item of items) resources.push(item.directory_id == null ? { ...item, directory_id: dir } : item);
      for (const child of subdirs) {
        const id = String(child.id);
        if (seen.has(id)) continue;
        seen.add(id);
        directories.push({ ...child, parent_id: dir });
        if (options.recursive) queue.push(id);
      }
    }
  }
  return { resources, directories, pages_fetched: pagesFetched, total: resources.length };
}

/** Resolve the same note IDs printed by kb resources to their per-topic binding IDs. */
export async function resolveNoteIdsToResourceIds(
  topicIdAlias: string,
  directoryId: number | string,
  noteIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const want = new Set(noteIds);
  if (!want.size) return map;
  for await (const { items } of resourcePages(topicIdAlias, directoryId)) {
    for (const r of items) {
      const meta = r.resource_note_meta_data;
      const id = String(meta?.note_id || meta?.id || "");
      if (!id || !want.has(id)) continue;
      const resourceId = Number(r.id);
      if (!Number.isSafeInteger(resourceId) || resourceId < 1) throw new Error(`Invalid resource ID for note ${id}`);
      map.set(id, resourceId);
      want.delete(id);
    }
    if (!want.size) break;
  }
  return map;
}

// ──────────────────── Notes ────────────────────

export interface CreateMarkdownNoteInput {
  content: string;
  title?: string;
  topic_id?: string;
  topic_directory_id?: string;
  /** Manual tag names, omitted when not supplied. */
  tags?: string[];
}

export async function createMarkdownNote(input: CreateMarkdownNoteInput): Promise<BijiResp<NoteSummary>> {
  const body: Record<string, unknown> = {
    title: input.title ?? "",
    content: input.content,
    json_content: markdownToTipTap(input.content),
    entry_type: "manual",
    note_type: "plain_text",
    source: "web",
  };
  if (input.tags !== undefined) body.tags = input.tags.map((name) => ({ id: "0", name, type: "manual" }));
  if (input.topic_id) body.topic_id = input.topic_id;
  if (input.topic_directory_id) body.topic_directory_id = input.topic_directory_id;
  const apiPath = input.topic_id ? "/voicenotes/web/topics/notes" : "/voicenotes/web/notes";
  return request<BijiResp<NoteSummary>>(LEGACY_API, apiPath, { method: "POST", body });
}

// ──────────────────── AI: Link Analysis ────────────────────

export interface AnalyzeLinkResult {
  note_id?: string;
  link_title?: string;
  title?: string;
  content: string;
  tags: string[];
  note_data?: Record<string, unknown>;
}

export interface AnalyzeLinkOptions extends SseOptions {
  /** Custom instruction passed through as the `content` field. */
  prompt?: string;
  /** Drop into a KB topic — numeric id in string form. */
  topic_id?: string;
  /** Directory id under the topic; pass the topic's `root_dir.id` for the root level. */
  topic_directory_id?: string;
}

export async function analyzeLink(url: string, options: AnalyzeLinkOptions = {}): Promise<AnalyzeLinkResult> {
  const sdkOptions: AiAnalyzeLinkOptions = {
    client_note_id: options.client_note_id,
    onSubmitting: options.onSubmitting,
    prompt: options.prompt,
    topic_id: options.topic_id,
    topic_directory_id: options.topic_directory_id,
    signal: options.signal,
    onNoteId: options.onNoteId,
    onChunk: options.onChunk,
  };
  const sse = await aiAnalyzeLink(url, sdkOptions);
  return {
    note_id: sse.noteInfo?.note_id,
    link_title: sse.noteInfo?.link_title,
    title: sse.noteInfo?.title,
    content: sse.content,
    tags: sse.noteInfo?.tags ?? [],
    note_data: sse.noteInfo?.noteData,
  };
}

// ──────────────────── Local Media Upload ────────────────────

const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"]);

export interface UploadLocalMediaOptions extends SseOptions {
  /** Force the media kind. Auto-detected from file extension otherwise. */
  kind?: LocalMediaKind;
  /** Override duration in milliseconds. If omitted, defaults to 0 and biji will probe it server-side. */
  duration_ms?: number;
  prompt?: string;
  topic_id?: string;
  topic_directory_id?: string;
  /** "custom" (default) lets biji infer; some flows use named template ids. */
  prompt_template_id?: string;
}

export interface UploadLocalMediaResult {
  file_id: string;
  note_id?: string;
  title?: string;
  content: string;
  oss_url: string;
  kind: LocalMediaKind;
}

async function prepareMedia(
  abs: string, kind: LocalMediaKind, type: string, opts: UploadLocalMediaOptions,
): Promise<LocalMediaTokenResponse> {
  // Reuse one descriptor for both passes. The signed upload needs the digest
  // before sending any bytes, including when the server has already seen it.
  const file = await fs.promises.open(abs, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size) throw new Error(`Empty or invalid media file: ${abs}`);
    const hash = createHash("md5");
    const buffer = Buffer.allocUnsafe(Math.min(stat.size, 512 * 1024));
    for (let offset = 0; offset < stat.size;) {
      opts.signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
      if (!bytesRead) throw new Error("Media file changed while hashing");
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    opts.signal?.throwIfAborted();
    const getToken = kind === "video" ? getLocalVideoUploadToken : getLocalAudioUploadToken;
    const response = await getToken({
      duration_ms: opts.duration_ms ?? 0, local_name: path.basename(abs),
      md5: hash.digest("base64"), size_byte: stat.size, type,
    }, opts.signal);
    checkApiResponse(response);
    const token = response.c;
    if (!token?.token_info) throw new Error("Failed to obtain upload token");
    const current = await file.stat();
    if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) {
      throw new Error("Media file changed before upload");
    }
    if (!token.is_uploaded) {
      await uploadMediaToOss(token.token_info, { file, size: stat.size }, opts.signal);
    }
    return token;
  } finally {
    await file.close();
  }
}

export async function uploadLocalMedia(
  filePath: string,
  opts: UploadLocalMediaOptions = {},
): Promise<UploadLocalMediaResult> {
  const abs = path.resolve(filePath);
  opts.signal?.throwIfAborted();
  if (opts.duration_ms !== undefined && (!Number.isSafeInteger(opts.duration_ms) || opts.duration_ms < 0)) {
    throw new Error("Duration must be a non-negative integer in milliseconds");
  }
  const ext = path.extname(abs).toLowerCase();
  const kind = opts.kind ?? (VIDEO_EXT.has(ext) ? "video" : "audio");
  const type = ext.slice(1) || (kind === "video" ? "mp4" : "mp3");
  const token = await prepareMedia(abs, kind, type, opts);
  opts.signal?.throwIfAborted();

  const sseOpts = {
    client_note_id: opts.client_note_id,
    onSubmitting: opts.onSubmitting,
    prompt: opts.prompt,
    topic_id: opts.topic_id,
    topic_directory_id: opts.topic_directory_id,
    prompt_template_id: opts.prompt_template_id,
    signal: opts.signal,
    onNoteId: opts.onNoteId,
    onChunk: opts.onChunk,
  };

  const sse =
    kind === "video"
      ? await aiAnalyzeLocalVideo(token, opts.duration_ms ?? 0, sseOpts)
      : await aiAnalyzeLocalAudio(token, opts.duration_ms ?? 0, sseOpts);

  return {
    file_id: token.file_id,
    note_id: sse.noteInfo?.note_id,
    title: sse.noteInfo?.title || sse.noteInfo?.link_title,
    content: sse.content,
    oss_url: token.token_info.get_url,
    kind,
  };
}
