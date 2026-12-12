import { getNoteOriginal } from "./api.js";
import { BijiApiError, checkApiResponse, noteIdOf } from "./client.js";

/**
 * Interpret only the dedicated original endpoint, never note/SSE content.
 * The public web client reads content as text or JSON-encoded sentence_list.
 * See docs/original-response.md for the source and supported response shapes.
 */
export function originalText(value: unknown, depth = 0): string | undefined {
  if (depth > 5) return undefined;
  if (typeof value === "string") {
    if (!value.trim()) return undefined;
    let decoded: unknown;
    try {
      decoded = JSON.parse(value);
    } catch {
      if (/^\s*[\[{]/.test(value) && /"sentence_list"\s*:/.test(value)) return undefined;
      return value;
    }
    // Structured content must be interpreted, not printed as raw transcript JSON.
    return decoded && typeof decoded === "object" ? originalText(decoded, depth + 1) : value;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  if ("sentence_list" in obj) {
    if (!Array.isArray(obj.sentence_list) || !obj.sentence_list.length) return undefined;
    const sentences: string[] = [];
    for (const sentence of obj.sentence_list) {
      if (!sentence || typeof sentence !== "object" || typeof sentence.text !== "string") return undefined;
      sentences.push(sentence.text);
    }
    const text = sentences.join("\n");
    return text.trim() ? text : undefined;
  }
  for (const key of ["c", "data", "content"]) {
    if (key in obj) return originalText(obj[key], depth + 1);
  }
  return undefined;
}

/** A read-only lookup. Retrying this call never starts another analysis. */
export async function readOriginal(noteId: string, signal?: AbortSignal) {
  if (!noteIdOf(noteId)) throw new Error("Invalid note_id");
  try {
    const response = await getNoteOriginal(noteId, signal);
    checkApiResponse(response);
    const envelope = response as { message?: string; h?: { c?: number } } | null;
    const content = envelope?.message || Number(envelope?.h?.c ?? 0) !== 0 ? undefined : originalText(response);
    if (content === undefined) throw new Error("original text is empty or has an unsupported response format");
    return { note_id: noteId, content, content_kind: "fulltext", content_source: "original" } as const;
  } catch (err) {
    const reason = err instanceof Error ? err.message : "lookup failed";
    throw new BijiApiError(
      `Full text unavailable for note ${noteId}: ${reason}. AI summary was not used as full text.`,
      err instanceof BijiApiError ? err.code : undefined,
    );
  }
}
