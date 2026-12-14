import { Command } from "commander";
import { readFileSync } from "node:fs";
import {
  batchTags,
  createTag,
  deleteTag,
  generateNoteTags,
  idOf,
  names,
  searchTags,
  tagCatalog,
  type TagListOptions,
} from "@gitnapp/biji-client";

export function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

export function registerTagCommand(program: Command): void {
  const tag = program.command("tag").alias("tags").description("Manage tags and apply them across notes");
  const show = async (opts: TagListOptions & { json?: boolean }, id?: string) => {
    const result = await tagCatalog(id, opts);
    if (opts.json) return void console.log(JSON.stringify(result, null, 2));
    for (const r of result.items) console.log([r.note_id ?? r.id, r.name ?? r.title, r.note_count ?? ""].join("\t"));
    if (result.has_more) console.log("Next " + (id ? "cursor: " + result.next_cursor : "page: " + result.next_page));
  };
  const list = tag.command("list").description("List tags and counts").option("-p, --page <n>", "start page", Number);
  const notes = tag
    .command("notes <tagId>")
    .description("List notes with a tag")
    .option("--cursor <id>", "resume after this note");
  for (const cmd of [list, notes])
    cmd.option("-n, --limit <n>", "page size", Number).option("--all", "all pages").option("--json", "JSON result");
  list.action((opts) => show(opts));
  notes.action((id, opts) => show(opts, id));

  tag
    .command("search <query>")
    .description("Look up tag names")
    .option("--json", "JSON response")
    .action(async (query) => {
      console.log(JSON.stringify(await searchTags(query), null, 2));
    });
  tag
    .command("create <name>")
    .description("Create a manual tag")
    .option("--json", "JSON response")
    .action(async (name) => {
      console.log(JSON.stringify(await createTag(names([name])[0]), null, 2));
    });
  tag
    .command("delete <tagId>")
    .description("Delete the tag itself across notes")
    .option("-y, --yes", "confirm tag deletion")
    .option("--json", "JSON response")
    .action(async (id, opts) => {
      if (!opts.yes) throw new Error("Tag deletion requires --yes");
      await deleteTag(idOf(id));
      console.log(opts.json ? JSON.stringify({ deleted: id }) : "Deleted tag " + id);
    });
  tag
    .command("suggest <noteId>")
    .description("Request AI tag suggestions for one note")
    .option("--json", "JSON response")
    .action(async (id) => {
      console.log(JSON.stringify(await generateNoteTags(idOf(id)), null, 2));
    });
  const add = tag
    .command("add <name> [noteIds...]")
    .description("Add tags, preserving other tags")
    .option("--tag <name>", "also add this tag (repeatable)", collect);
  const remove = tag
    .command("remove <tagId> [noteIds...]")
    .description("Remove this tag only from specified notes")
    .option("-y, --yes", "confirm removal");
  for (const cmd of [add, remove])
    cmd
      .option("-f, --file <path>", "additional note IDs, one per line")
      .option("--dry-run", "preview without any API calls")
      .option("--json", "per-note JSON report")
      .action(
        async (
          target: string,
          ids: string[],
          opts: { file?: string; yes?: boolean; tag?: string[]; dryRun?: boolean; json?: boolean },
        ) => {
          if (cmd === remove && !opts.yes && !opts.dryRun) throw new Error("Tag removal requires --yes");
          const extra = opts.file
            ? readFileSync(opts.file, "utf8")
                .split(/\r?\n/)
                .map((x) => x.trim())
                .filter((x) => x && !x.startsWith("#"))
            : [];
          const report = await batchTags(
            [...ids, ...extra],
            cmd === add ? { add: [target, ...(opts.tag ?? [])] } : { remove: target },
            opts.dryRun,
          );
          if (opts.json) console.log(JSON.stringify(report, null, 2));
          else for (const item of report.items) console.log([item.note_id, item.status, item.error ?? ""].join("\t"));
          if (report.failed) process.exitCode = 1;
        },
      );
}
