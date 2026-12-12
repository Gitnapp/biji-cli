import { BijiApiError, readOriginal, noteIdOf } from "@gitnapp/biji-client";

export type ParseOutputMode = "fulltext" | "summary";

export { originalText } from "@gitnapp/biji-client";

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
  const original = await readOriginal(noteId);
  // note_data is generated note metadata and may itself contain the AI summary.
  const { note_data: _noteData, ...metadata } = result;
  return { ...metadata, ...original };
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
