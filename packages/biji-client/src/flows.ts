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
import type { BijiResp, NoteSummary } from "./types.js";

// ──────────────────── Knowledge Base ────────────────────

export async function resolveKbTopic(
  aliasOrId: string,
): Promise<{ topic_id: string; topic_directory_id: string; name: string; description: string }> {
  const res = await listKbManagedTopics(1, 50);
  const list = res?.c?.list;
  const t = list?.find((x) => x.id_alias === aliasOrId || String(x.id) === aliasOrId);
  if (!t) {
    const known = list?.map((x) => `${x.id_alias} (${x.name})`).join(", ") ?? "(none)";
    throw new Error(`KB topic not found: ${aliasOrId}\nAvailable: ${known}`);
  }
  return {
    topic_id: String(t.id),
    topic_directory_id: String(t.root_dir?.id ?? ""),
    name: t.name,
    description: t.description ?? "",
  };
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

/**
 * Fetch every page of resources inside a KB topic directory, optionally
 * walking nested subdirectories recursively.
 */
export async function listAllKbTopicResources(
  topicIdAlias: string,
  directoryId: number | string,
  options: ListAllKbResourcesOptions = {},
): Promise<ListAllKbResourcesResult> {
  const maxPages = options.maxPages ?? 500;
  const resources: KbResourceEntry[] = [];
  const directories: KbDirectoryEntry[] = [];
  const visitedDirs = new Set<string>();
  const seenDirIds = new Set<string>();
  const queue: string[] = [String(directoryId)];
  let pagesFetched = 0;

  while (queue.length > 0) {
    const currentDir = queue.shift()!;
    if (visitedDirs.has(currentDir)) continue;
    visitedDirs.add(currentDir);

    let page = 1;
    while (page <= maxPages) {
      const res = await listKbTopicResources(topicIdAlias, currentDir, {
        page,
        sort: options.sort,
        resourceType: options.resourceType,
      });
      pagesFetched += 1;
      const data = (
        res as {
          c?: {
            resources?: KbResourceEntry[] | null;
            directories?: KbDirectoryEntry[] | null;
            has_next?: number | boolean;
          };
        }
      )?.c;
      const items = Array.isArray(data?.resources) ? data.resources : [];
      resources.push(...items);

      const subdirs = Array.isArray(data?.directories) ? data.directories : [];
      for (const dir of subdirs) {
        const subId = dir?.id !== undefined && dir?.id !== null ? String(dir.id) : "";
        if (!subId) continue;
        if (!seenDirIds.has(subId)) {
          seenDirIds.add(subId);
          directories.push(dir);
        }
        if (options.recursive && !visitedDirs.has(subId)) {
          queue.push(subId);
        }
      }

      if (!data?.has_next || items.length === 0) break;
      page += 1;
    }
  }

  return {
    resources,
    directories,
    pages_fetched: pagesFetched,
    total: resources.length,
  };
}

/**
 * Map note_ids → resource_ids inside a topic. Resource IDs are the per-topic
 * binding ids that removeResourceFromTopic/moveResourceToTopic require;
 * users normally only know note_ids.
 */
export async function resolveNoteIdsToResourceIds(
  topicIdAlias: string,
  directoryId: number | string,
  noteIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const want = new Set(noteIds);
  let page = 1;
  while (want.size > 0) {
    const res = await listKbTopicResources(topicIdAlias, directoryId, { page });
    const data = (res as { c?: { resources?: Array<{ id: number; resource_note_meta_data?: { id?: string } }>; has_next?: number } }).c;
    const items = data?.resources ?? [];
    for (const r of items) {
      const nid = r.resource_note_meta_data?.id;
      if (nid && want.has(nid)) {
        map.set(nid, r.id);
        want.delete(nid);
      }
    }
    if (!data?.has_next || items.length === 0) break;
    page += 1;
  }
  return map;
}

// ──────────────────── Notes ────────────────────

export interface CreateMarkdownNoteInput {
  content: string;
  title?: string;
  topic_id?: string;
  topic_directory_id?: string;
  /** Sent as-is when provided; omitted from the body otherwise. */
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
  if (input.tags !== undefined) body.tags = input.tags;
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
