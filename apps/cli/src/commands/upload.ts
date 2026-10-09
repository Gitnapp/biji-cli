import { Command } from "commander";
import { resolveKbTopic, uploadLocalMedia, type LocalMediaKind } from "@gitnapp/biji-client";
import { selectParseOutput, parseChunkHandler, printParseContent } from "../parse-output.js";

interface UploadOpts {
  topic?: string;
  directory?: string;
  prompt?: string;
  kind?: LocalMediaKind;
  duration?: string;
  quiet?: boolean;
  json?: boolean;
}

export function registerUploadCommand(program: Command): void {
  const upload = program.command("upload [file]")
    .description("Upload audio/video and print the full transcript; use 'upload summary' for AI summary");
  const summary = upload.command("summary <file>").description("Upload audio/video and print the AI summary (streaming)");
  for (const [cmd, mode] of [[upload, "fulltext"], [summary, "summary"]] as const) {
    cmd
      .option("--topic <topicIdAlias>", "drop the resulting note into a KB topic")
      .option("--directory <dirId>", "directory id; defaults to the topic's root_dir")
      .option("-p, --prompt <text>", "custom AI instruction")
      .option("-k, --kind <audio|video>", "force media kind (auto-detected from extension)")
      .option("--duration <ms>", "duration in milliseconds (server probes if omitted)")
      .option("-q, --quiet", "suppress progress streaming; still print the selected content")
      .option("--json", "output result as JSON")
      .action(async (file: string | undefined, _opts: UploadOpts, command: Command) => {
        if (!file) command.error("missing required argument 'file'");
        const opts = command.optsWithGlobals<UploadOpts>();
        if (opts.kind && opts.kind !== "audio" && opts.kind !== "video") {
          console.error(`--kind must be 'audio' or 'video', got: ${opts.kind}`);
          process.exit(1);
        }
        const meta: Partial<{ topic_id: string; topic_directory_id: string; name: string }> = opts.topic
          ? await resolveKbTopic(opts.topic)
          : {};
        const onChunk = parseChunkHandler(mode, opts);
        const parsed = await uploadLocalMedia(file, {
          kind: opts.kind,
          duration_ms: opts.duration ? Number(opts.duration) : undefined,
          prompt: opts.prompt,
          topic_id: meta.topic_id,
          topic_directory_id: opts.directory ?? meta.topic_directory_id,
          onChunk,
        });
        const result = await selectParseOutput(parsed, mode);
        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        printParseContent(result.content, !!onChunk);
        console.log("─".repeat(40));
        if (meta.name) console.log(`topic:    ${meta.name} (${opts.topic})`);
        console.log(`file_id:  ${result.file_id}`);
        console.log(`note_id:  ${result.note_id ?? "—"}`);
        if (result.title) console.log(`title:    ${result.title}`);
        console.log(`length:   ${result.content.length} chars`);
      });
  }
}
