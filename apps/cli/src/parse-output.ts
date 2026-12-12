import { BijiApiError, getNoteOriginal, noteIdOf } from "@gitnapp/biji-client";

export type ParseOutputMode = "fulltext" | "summary";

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
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 5) return undefined;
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

export async function selectParseOutput<T extends { note_id?: string; content: string; note_data?: unknown }>(
  result: T,
  mode: ParseOutputMode,
): Promise<Omit<T, "note_data"> & { content_kind: ParseOutputMode; content_source?: string }> {
  const noteId = noteIdOf(result.note_id);
  if (mode === "summary") {
    if (!result.content?.trim()) throw new BijiApiError("Parse returned an empty summary", undefined, noteId);
    return { ...result, content_kind: mode };
  }
  if (!noteId) throw new Error("Full text unavailable: parsing returned no note_id. AI summary was not used as full text.");
  let response: unknown;
  try {
    response = await getNoteOriginal(noteId);
  } catch (err) {
    throw new Error(`Full text unavailable for note ${noteId}: ${(err as Error).message}. AI summary was not used as full text.`);
  }
  const envelope = response as { h?: { c?: number }; message?: string } | null;
  const code = envelope?.h?.c;
  const content = (code !== undefined && code !== 0) || envelope?.message ? undefined : originalText(response);
  if (content === undefined) {
    throw new Error(`Full text unavailable for note ${noteId}: original text is empty or has an unsupported response format. AI summary was not used as full text. Use the summary subcommand explicitly if needed.`);
  }
  // note_data is generated note metadata and may itself contain the AI summary.
  const { note_data: _noteData, ...metadata } = result;
  return { ...metadata, content, content_kind: mode, content_source: "original" };
}

/** Full text is printed once after parsing completes; only summary mode streams. */
export function parseChunkHandler(mode: ParseOutputMode, opts: { quiet?: boolean; json?: boolean }) {
  return mode === "summary" && !opts.quiet && !opts.json
    ? (text: string) => process.stdout.write(text)
    : undefined;
}

export function printParseContent(content: string, streamed: boolean): void {
  if (!streamed) process.stdout.write(content);
  process.stdout.write("\n\n");
}
