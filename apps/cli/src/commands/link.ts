import { Command } from "commander";
import { analyzeLink } from "@gitnapp/biji-client";
import { selectParseOutput, parseChunkHandler, printParseContent } from "../parse-output.js";

interface LinkCmdOpts {
  quiet?: boolean;
  json?: boolean;
  prompt?: string;
  topic?: string;
  directory?: string;
}

export function registerLinkCommand(program: Command): void {
  const link = program.command("link [url]")
    .description("Parse a URL and print its full original text; use 'link summary' for AI summary");
  const summary = link.command("summary <url>").description("Parse a URL and print the AI summary (streaming)");
  for (const [cmd, mode] of [[link, "fulltext"], [summary, "summary"]] as const) {
    cmd
      .option("-q, --quiet", "suppress progress streaming; still print the selected content")
      .option("--json", "output selected content and metadata as JSON")
      .option("-p, --prompt <text>", "custom AI instruction sent as the `content` field")
      .option("--topic <topic_id>", "drop the resulting note into a KB topic (numeric id)")
      .option("--directory <dir_id>", "directory inside the topic; defaults to topic root if omitted")
      .action(async (url: string | undefined, _opts: LinkCmdOpts, command: Command) => {
        if (!url) command.error("missing required argument 'url'");
        const opts = command.optsWithGlobals<LinkCmdOpts>();
        const onChunk = parseChunkHandler(mode, opts);
        const parsed = await analyzeLink(url, {
          prompt: opts.prompt,
          topic_id: opts.topic,
          topic_directory_id: opts.directory,
          onChunk,
        });
        const result = await selectParseOutput(parsed, mode);
        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        printParseContent(result.content, !!onChunk);
        console.log("─".repeat(40));
        console.log(`note_id:    ${result.note_id ?? "—"}`);
        console.log(`link_title: ${result.link_title ?? "—"}`);
        if (result.title) console.log(`title:      ${result.title}`);
        if (result.tags.length) console.log(`tags:       ${result.tags.join(", ")}`);
        console.log(`length:     ${result.content.length} chars`);
      });
  }
}
