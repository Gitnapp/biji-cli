import type { Command } from "commander";
import {
  documentStatus,
  imageTask,
  recognizeImages,
  uploadDocument,
  type DocumentOptions,
  type ImageOptions,
} from "@gitnapp/biji-client";

function display(result: object, json?: boolean) {
  if (!json && "content" in result && typeof result.content === "string") {
    console.log(result.content);
    if ("note_id" in result) console.log("note_id: " + result.note_id);
  } else console.log(JSON.stringify(result, null, 2));
}

export function registerImages(program: Command) {
  program
    .command("image <files...>")
    .description("Recognize images and create a note. Uses AI quota unless previewing.")
    .option("--ocr", "ask for a verbatim transcription in web mode")
    .option("-p, --prompt <text>", "custom image analysis prompt")
    .option("--template <id>", "image template in web mode")
    .option("--topic <alias>", "knowledge base for the new note")
    .option("--directory <id>", "folder inside the web knowledge base")
    .option("--openapi", "use OpenAPI credentials and asynchronous image tasks")
    .option("--request-id <id>", "reuse the same ID for the same logical creation")
    .option("--no-wait", "return accepted OpenAPI task IDs immediately")
    .option("--timeout <ms>", "OpenAPI polling deadline", Number)
    .option("--dry-run", "validate local files without network access")
    .option("--json", "return structured analysis or task state")
    .action(async (files: string[], opts: ImageOptions & { json?: boolean }) =>
      display(await recognizeImages(files, opts), opts.json),
    );
  program
    .command("image-status <taskId>")
    .description("Read an existing OpenAPI image task and its note if ready")
    .option("--json", "JSON response")
    .action(async (id, opts) => display(await imageTask(id), opts.json));
}

export function registerDocuments(kb: Command) {
  kb.command("upload <topic> <file>")
    .description("Upload a document as a knowledge base file")
    .option("--directory <id>", "destination folder (default root)")
    .option("--openapi", "use OpenAPI credentials and account file capabilities")
    .option("--dry-run", "inspect the local file only")
    .option("--json", "report resource ID and processing status")
    .action(async (topic: string, file: string, opts: DocumentOptions & { json?: boolean }) =>
      display(await uploadDocument(topic, file, opts), opts.json),
    );
  kb.command("file-status <topic> <resourceId>")
    .description("Query web processing status for an uploaded file")
    .option("--json", "JSON response")
    .action(async (topic, id) => display(await documentStatus(topic, id), true));
}
