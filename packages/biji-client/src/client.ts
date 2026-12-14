import { randomUUID } from "crypto";
import { ensureFreshToken, getDeviceId, getToken } from "./auth.js";

export const NOTES_API = "https://notes-api.biji.com";
export const LEGACY_API = "https://get-notes.luojilab.com";
export const OPEN_API = "https://knowledge-api.trytalks.com";
export const YODA_API = "https://notes-api.biji.com";

/** A note may have been created before the stream reported an error. */
export class BijiApiError extends Error {
  constructor(message: string, readonly code?: number, readonly noteId?: string) {
    super(noteId ? `${message} (note_id=${noteId})` : message);
    this.name = "BijiApiError";
  }
}

/** Only interpret numeric envelope fields. Ordinary text can contain "4001". */
export function checkApiResponse(value: unknown, noteId?: string): void {
  if (!value || typeof value !== "object") return;
  const v = value as { h?: { c?: unknown }; code?: unknown; status_code?: unknown; status?: unknown };
  const limit = [4001, 40014, "4001", "40014"].includes(v.status as string | number) ? v.status : undefined;
  for (const raw of [v.h?.c, v.code, v.status_code, limit]) {
    if (typeof raw !== "number" && (typeof raw !== "string" || !/^-?\d+$/.test(raw))) continue;
    const code = Number(raw);
    if (!code || code === 200) continue;
    const hint = code === 4001 ? " (usage limit reached)" : code === 40014 ? " (rate limited)" : "";
    throw new BijiApiError(`Biji error ${code}${hint}`, code, noteId);
  }
}

export function noteIdOf(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return String(raw);
  if (typeof raw === "string" && /^[\w-]+$/.test(raw) && raw !== "0") return raw;
  return undefined;
}

/** A 64-bit resource identifier must survive the first JSON decode. */
export function decodeApiJson(text: string): unknown {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      if (context?.source && /^-?\d+$/.test(context.source)) return context.source;
      throw new Error(`Cannot decode integer without precision loss (${key})`);
    }
    return value;
  });
}

function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return undefined; }
}

function checkStreamError(value: unknown, id?: string, httpStatus?: number): void {
  if (!value || typeof value !== "object") return;
  const v = value as { data?: { msg?: unknown; note_id?: unknown }; error?: unknown };
  const noteId = noteIdOf(v.data?.note_id) ?? id;
  checkApiResponse(v, noteId);
  checkApiResponse(v.data, noteId);
  if (v.error) {
    checkApiResponse(v.error, noteId);
    throw new BijiApiError(httpStatus ? `Stream failed: HTTP ${httpStatus}` : "Stream error", httpStatus, noteId);
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  method?: string;
  body?: unknown;
  params?: Record<string, string | number | undefined>;
  extraHeaders?: Record<string, string>;
}

function buildHeaders(baseUrl: string, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/json;charset=UTF-8",
    "X-Appid": "3",
  };
  if (baseUrl === OPEN_API) {
    h["X-Av"] = "1.2.2";
    h["X-Request-ID"] = randomUUID();
    h["Xi-Client-Source"] = "web";
    h["Xi-App-Client-Source"] = "getnote";
    const deviceId = getDeviceId();
    if (deviceId) h["x-d"] = deviceId;
  }
  if (extra) Object.assign(h, extra);
  const token = getToken();
  if (token) h["Authorization"] = `Bearer ${token}`;
  return h;
}

export async function request<T = unknown>(
  baseUrl: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  await ensureFreshToken();
  const { method = "GET", body, params, extraHeaders } = options;
  let url = `${baseUrl}${path}`;
  if (params) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) sp.set(k, String(v));
    }
    const qs = sp.toString();
    if (qs) url += (url.includes("?") ? "&" : "?") + qs;
  }
  const init: RequestInit = { method, headers: buildHeaders(baseUrl, extraHeaders), signal: options.signal };
  if (body !== undefined) init.body = JSON.stringify(body);
  const resp = await fetch(url, init);
  const text = await resp.text();
  if (!resp.ok) {
    checkApiResponse(parseJson(text));
    throw new BijiApiError(`${method} ${path} → HTTP ${resp.status}`, resp.status);
  }
  if (resp.status === 204 && !text) return undefined as T;
  let result: unknown;
  try {
    result = decodeApiJson(text);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    if (path.endsWith("/original") && !/^\s*(?:<(!doctype|html)|[\[{])/i.test(text)) return text as T;
    throw new BijiApiError("Expected a JSON response from Get笔记");
  }
  checkApiResponse(result);
  return result as T;
}

export interface SseNoteInfo {
  note_id?: string;
  link_title?: string;
  title?: string;
  instruction?: string;
  tags?: string[];
  noteData?: Record<string, unknown>;
}

export interface SseResult {
  content: string;
  events: unknown[];
  noteInfo?: SseNoteInfo;
}

export interface SseOptions {
  signal?: AbortSignal;
  client_note_id?: string;
  onSubmitting?: () => void;
  /** Checkpoint the assigned note before processing the rest of a long stream. */
  onNoteId?: (id: string) => void;
  /** Called for every content chunk as it arrives — enables real-time streaming UX. */
  onChunk?: (text: string) => void;
}

/**
 * Stream a Server-Sent Events response and aggregate content.
 * Reads the body incrementally so consumers can render content as it arrives.
 */
export async function requestSSE(
  baseUrl: string,
  path: string,
  body: unknown,
  options: SseOptions = {},
): Promise<SseResult> {
  await ensureFreshToken();
  const url = `${baseUrl}${path}`;
  options.signal?.throwIfAborted();
  options.onSubmitting?.();
  const chat = path === "/yoda/web/v1/chats/stream";
  const resp = await fetch(url, {
    method: "POST",
    signal: options.signal,
    headers: {
      ...buildHeaders(baseUrl, chat ? { "Xi-App-Client-Source": "getnote", "Xi-Client-Source": "web" } : undefined),
      Accept: "text/event-stream",
      Connection: "keep-alive",
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok || !resp.body) {
    checkStreamError(await resp.json().catch(() => null), undefined, resp.status);
    throw new BijiApiError(`Stream failed: HTTP ${resp.status}`, resp.status);
  }

  const events: unknown[] = [];
  let content = "";
  let noteId = "";
  let linkTitle = "";
  let instruction = "";
  let title = "";
  const tags: string[] = [];
  let noteData: Record<string, unknown> | undefined;
  let hasBijiFormat = false;

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let errorEvent = false;
  let nonStreamBody = "";

  const handleLine = (line: string): void => {
    if (line.startsWith("event:")) {
      errorEvent = line.slice(6).trim() === "error";
      return;
    }
    if (!line.startsWith("data:")) {
      // The API may return a JSON error instead of SSE, even with HTTP 200.
      if (!events.length && !line.startsWith(":") && nonStreamBody.length < 65536) nonStreamBody += line;
      return;
    }
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let parsed: {
      msg_type?: number;
      data?: { msg?: string; note_id?: string; link_title?: string; content?: string };
      content?: string;
      text?: string;
      delta?: { content?: string };
    };
    try {
      parsed = JSON.parse(data);
    } catch {
      if (errorEvent) throw new BijiApiError("Stream error", undefined, noteId || undefined);
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const id = noteIdOf(parsed.data?.note_id) ?? (noteId || undefined);
    checkStreamError(parsed, id);
    if (errorEvent) throw new BijiApiError("Stream error", undefined, id);
    events.push(parsed);

    if (typeof parsed.msg_type === "number") {
      hasBijiFormat = true;
      const msg = parsed.data?.msg;
      if (chat && (parsed.msg_type === 8 || parsed.msg_type === 30009)) {
        throw new BijiApiError("Chat response unavailable", parsed.msg_type);
      }
      if (chat && (parsed.msg_type === 1 || parsed.msg_type === 2) && typeof msg === "string") {
        content += msg;
        options.onChunk?.(msg);
        return;
      }
      const inner = typeof msg === "string" ? parseJson(msg) : msg;
      checkApiResponse(inner, id);
      if (parsed.msg_type === -1) {
        if (id && id !== noteId) {
          noteId = id;
          options.onNoteId?.(id);
        }
        if (parsed.data?.link_title) linkTitle = parsed.data.link_title;
      } else if (parsed.msg_type === 1 && typeof msg === "string" && msg && msg !== "stop") {
        if (inner && typeof inner === "object" && !Array.isArray(inner)) {
          const obj = inner as { content?: string; title?: string; tags?: string[]; instruction?: string };
          if (obj.instruction) instruction += obj.instruction;
          if (obj.title) title += obj.title;
          if (typeof obj.content === "string" && obj.content) {
            content += obj.content;
            options.onChunk?.(obj.content);
          }
          if (obj.tags) tags.push(...obj.tags);
        } else {
          content += msg;
          options.onChunk?.(msg);
        }
      } else if (parsed.msg_type === -2 && inner && typeof inner === "object" && !Array.isArray(inner)) {
        noteData = inner as Record<string, unknown>;
      }
    } else {
      const piece = parsed.content ?? parsed.text ?? parsed.delta?.content ?? parsed.data?.content;
      if (typeof piece === "string") {
        content += piece;
        options.onChunk?.(piece);
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n")) !== -1) {
        handleLine(buf.slice(0, idx).trimEnd());
        buf = buf.slice(idx + 1);
      }
    }
    buf += decoder.decode();
    if (buf) handleLine(buf);
    if (!events.length) {
      checkStreamError(parseJson(nonStreamBody));
      throw new BijiApiError("Empty or invalid event stream");
    }
    if (errorEvent) throw new BijiApiError("Stream error", undefined, noteId || undefined);
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (noteId && !(err instanceof BijiApiError)) {
      throw new BijiApiError("Stream interrupted after note creation", undefined, noteId);
    }
    throw err;
  } finally {
    reader.releaseLock();
  }

  const result: SseResult = { content, events };
  if (hasBijiFormat) {
    result.noteInfo = {
      note_id: noteId || undefined,
      link_title: linkTitle || undefined,
      title: title || undefined,
      instruction: instruction || undefined,
      tags: tags.length > 0 ? tags : undefined,
      noteData,
    };
  }
  return result;
}
