import { Command } from "commander";
import { listCatalog, type CatalogOptions } from "@gitnapp/biji-client";

export function registerListCommand(program: Command): void {
  program
    .command("list")
    .description("Browse notes without a search term, across a half-open date range")
    .option("--since <date>", "inclusive YYYY-MM-DD (local) or timestamp with timezone")
    .option("--until <date>", "exclusive YYYY-MM-DD (local) or timestamp with timezone")
    .option("--time <field>", "time filter: created | edited", "created")
    .option("--sort <order>", "created-desc | created-asc | edited-desc | edited-asc", "created-desc")
    .option("--type <type>", "all | text | audio | link | image | recorder")
    .option("--source <sources>", "comma-separated source identifiers")
    .option("--cursor <cursor>", "resume with the previous next_cursor and same filters")
    .option("-n, --limit <n>", "max results, or page size with --all (1–100)", Number)
    .option("--all", "fetch all matching pages")
    .option("--json", "include items and pagination metadata")
    .action(async (opts: CatalogOptions & { json?: boolean }) => {
      const result = await listCatalog(opts);
      if (opts.json) return void console.log(JSON.stringify(result, null, 2));
      console.log(result.count + " note(s)");
      for (const n of result.items) {
        const date =
          opts.time === "edited" || opts.sort?.startsWith("edited") ? n.edit_time || n.updated_at : n.created_at;
        console.log([n.note_id, date, n.note_type, n.title || "(untitled)"].join("\t"));
      }
      if (result.has_more) console.log("Next cursor: " + result.next_cursor);
    });
}
