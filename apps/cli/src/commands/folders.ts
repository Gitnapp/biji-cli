import type { Command } from "commander";
import {
  changeFolder,
  downloadLibrary,
  inventory,
  searchLibrary,
  type DownloadOptions,
  type FolderOptions,
} from "@gitnapp/biji-client";

export function libraryOptions(command: Command) {
  return command
    .option("--type <kind>", "all | file | note")
    .option("--sort <order>", "created-desc | created-asc | edited-desc | edited-asc | name-asc | name-desc");
}

export function registerFolders(kb: Command) {
  const folders = kb.command("dir").alias("folder").description("List and manage folders inside a knowledge base");
  folders
    .command("list <topic>")
    .description("List child folders and their parent IDs")
    .option("--directory <id>", "start in this folder")
    .option("-r, --recursive", "include nested folders")
    .option("--json", "structured folder list")
    .action(async (topic, opts) => {
      const { directory, directories } = await inventory(topic, opts);
      if (opts.json) console.log(JSON.stringify({ directory, directories }, null, 2));
      else {
        console.log("Parent: " + directory);
        for (const row of directories) console.log([row.id, row.parent_id, row.name].join("\t"));
      }
    });
  const run = async (
    action: Parameters<typeof changeFolder>[1],
    topic: string,
    opts: FolderOptions & { yes?: boolean; json?: boolean },
  ) => {
    if (action === "delete" && !opts.yes && !opts.dryRun) throw new Error("Deleting a folder requires --yes");
    const result = await changeFolder(topic, action, opts);
    if (opts.json || opts.dryRun) console.log(JSON.stringify(result ?? { ok: true }, null, 2));
    else console.log("Folder operation completed: " + action);
  };
  const create = folders.command("create <topic> <name>").option("--parent <id>", "parent folder, defaults to root");
  const rename = folders.command("rename <topic> <id> <name>").alias("edit");
  const move = folders.command("move <topic> <id>").requiredOption("--parent <id>", "destination parent");
  const del = folders.command("delete <topic> <id>").option("-y, --yes", "confirm deletion");
  const files = kb
    .command("move-files <topic> <ids...>")
    .description("Move resource IDs inside one knowledge base")
    .requiredOption("--directory <id>", "destination folder");
  for (const cmd of [create, rename, move, del, files])
    cmd.option("--dry-run", "resolve IDs only").option("--json", "JSON output");
  create.action((topic, name, opts) => run("create", topic, { ...opts, name }));
  rename.action((topic, id, name, opts) => run("rename", topic, { ...opts, id, name }));
  move.action((topic, id, opts) => run("move", topic, { ...opts, id }));
  del.action((topic, id, opts) => run("delete", topic, { ...opts, id }));
  files.action((topic, ids, opts) => run("move-files", topic, { ...opts, resources: ids, parent: opts.directory }));

  libraryOptions(
    kb
      .command("search <topic> <query>")
      .description("Filter visible catalog names and note previews within this KB")
      .option("--directory <id>", "limit to a folder")
      .option("-r, --recursive", "include descendants")
      .option("--json", "JSON output"),
  ).action(async (topic, query, opts) => {
    const result = await searchLibrary(topic, query, opts);
    if (opts.json) return void console.log(JSON.stringify(result, null, 2));
    console.log(result.total + " match(es) in catalog fields");
    for (const r of result.resources)
      console.log([r.id, r.resource_note_meta_data?.title ?? r.resource_file_meta_data?.name ?? r.name].join("\t"));
  });

  kb.command("download <topic> [ids...]")
    .description("Download permitted files by resource ID, or all files in scope")
    .requiredOption("--out <dir>", "destination directory")
    .option("--directory <id>", "start at this folder")
    .option("-r, --recursive", "include child folders")
    .option("--limit <n>", "cap new downloads", Number)
    .option("--dry-run", "list remote files without downloading them")
    .option("--json", "JSON report")
    .action(async (topic: string, ids: string[], opts: DownloadOptions & { json?: boolean }) => {
      const report = await downloadLibrary(topic, { ...opts, ids });
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else {
        for (const item of report.items) console.log([item.id, item.status, item.path ?? item.error].join("\t"));
        console.log(JSON.stringify(report.counts));
      }
      if (!opts.dryRun && (report.counts.failed || report.counts.denied)) process.exitCode = 1;
    });
}
