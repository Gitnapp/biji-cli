import { Command } from "commander";
import * as fs from "fs";
import { getNoteFromLegacy, updateNote, type NoteSummary, markdownToTipTap } from "@gitnapp/biji-client";
import { readStdin, openEditor } from "../io.js";

function appendDocument(note: NoteSummary, extra: string): string {
  const existing = note.json_content || markdownToTipTap(note.content ?? "");
  let doc;
  try {
    doc = typeof existing === "string" ? JSON.parse(existing) : existing;
  } catch {
    throw new Error("Invalid rich text. Refusing to append.");
  }
  if (doc?.type !== "doc" || !Array.isArray(doc.content)) {
    throw new Error("Unknown rich text structure. Refusing to append.");
  }
  return JSON.stringify({ ...doc, content: [...doc.content, ...JSON.parse(markdownToTipTap(extra)).content] });
}

export function registerEditCommand(program: Command): void {
  program
    .command("edit <id>")
    .description("Edit a note. <id> = note_id (numeric) or prime_id (slug). Default opens $EDITOR with current markdown.")
    .option("--append <text>", "append text to the end of the note")
    .option("--replace <text>", "replace the entire note content")
    .option("-f, --file <path>", "read replacement content from file")
    .option("-t, --title <title>", "set new title")
    .option("--json", "output raw API response")
    .action(async (id: string, opts: { append?: string; replace?: string; file?: string; title?: string; json?: boolean }) => {
      if ([opts.append, opts.replace, opts.file].filter((x) => x !== undefined).length > 1) {
        throw new Error("Use only one of --append, --replace or --file");
      }
      const fetched = await getNoteFromLegacy(id);
      const cRaw = fetched?.c as Record<string, unknown> | undefined;
      const note = ((cRaw?.data as NoteSummary | undefined) ?? (cRaw as NoteSummary | undefined));
      if (!note?.prime_id) {
        throw new Error("Could not load note or its prime_id");
      }

      let newContent = note.content ?? "";
      if (opts.append !== undefined) {
        newContent = (note.content ?? "") + (note.content?.endsWith("\n") ? "" : "\n\n") + opts.append;
      } else if (opts.replace !== undefined) {
        newContent = opts.replace;
      } else if (opts.file) {
        newContent = fs.readFileSync(opts.file, "utf-8");
      } else if (opts.title === undefined) {
        const piped = await readStdin();
        if (piped.trim()) {
          newContent = piped;
        } else {
          newContent = openEditor(note.content ?? "");
        }
      }

      const payload = { ...note, title: opts.title ?? note.title };
      if (newContent !== (note.content ?? "")) {
        payload.content = newContent;
        payload.json_content =
          opts.append !== undefined ? appendDocument(note, opts.append) : markdownToTipTap(newContent);
      }
      const res = await updateNote(note.prime_id, payload);
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`Note updated: ${payload.title || "(untitled)"} [${note.prime_id}]`);
    });
}
