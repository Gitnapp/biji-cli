import { Command } from "commander";
import {
  describeHit,
  globalSearch,
  noteResults,
  positive,
  searchNotes,
  semanticSearch,
  type SearchOptions,
} from "@gitnapp/biji-client";

function snippet(s: string | undefined, max = 100): string {
  if (!s) return "";
  const flat = s.replace(/<\/?hl>/g, "").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "…" : flat;
}

function stripHl(s: string | undefined): string {
  return (s ?? "").replace(/<\/?hl>/g, "");
}

export function registerSearchCommand(program: Command): void {
  program
    .command("search <query>")
    .description("Search notes, multiple web scopes, or semantic matches via OpenAPI")
    .option("-n, --limit <num>", "max per scope (semantic: 1–10)", Number)
    .option("-p, --page <num>", "page number", Number)
    .option("--scope <type>", "all | notes | files | kb | works | chats | books")
    .option("--work-type <type>", "work | seed | journal | report (works scope)")
    .option("--semantic", "semantic recall, requires BIJI_API_KEY and BIJI_CLIENT_ID")
    .option("--topic <alias>", "restrict semantic search to one knowledge base")
    .option("--json", "structured results (legacy raw response for plain search)")
    .action(async (query: string, opts: SearchOptions & { json?: boolean; semantic?: boolean; topic?: string }) => {
      if (!query.trim()) throw new Error("Empty search query");
      if (opts.semantic) {
        if (opts.page !== undefined || opts.scope !== undefined || opts.workType !== undefined)
          throw new Error("Semantic search uses --topic and --limit, not keyword pagination or scopes");
        const result = await semanticSearch(query, opts.topic, opts.limit);
        if (opts.json) return void console.log(JSON.stringify(result, null, 2));
        console.log("Semantic matches (top results only)" + (result.partial ? " [partial]" : ""));
        for (const hit of result.results) console.log(describeHit(hit));
        return;
      }
      if (opts.topic !== undefined) throw new Error("--topic requires --semantic. For keyword lookup use kb search");
      if (opts.workType !== undefined && !["works", "all"].includes(opts.scope ?? ""))
        throw new Error("Use --work-type with --scope works or all");
      if (opts.scope !== undefined) {
        const result = await globalSearch(query, opts);
        if (opts.json) console.log(JSON.stringify(result, null, 2));
        else {
          console.log(result.count + " match(es)");
          for (const item of result.items) console.log("[" + item.scope + "] " + describeHit(item.record));
          for (const e of result.errors) console.error(e.scope + ": " + e.error);
        }
        if (result.partial) process.exitCode = 1;
        return;
      }
      const res = await searchNotes(query, positive(opts.page ?? 1, "page"), positive(opts.limit ?? 10, "limit", 100));
      const { items, total } = noteResults(res);
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      if (!items.length) {
        console.log(`No results for "${query}".`);
        return;
      }
      console.log(`Found ${total} (showing ${items.length}):\n`);
      for (const n of items) {
        const title = stripHl(n.title as string) || "(untitled)";
        const id = n.note_id as string;
        const prime = n.prime_id as string;
        const upd = (n.update_time as string) || (n.edit_time as string) || "";
        const body = snippet(n.content as string | undefined);
        console.log(`• ${title}`);
        console.log(`  ${id}  ${prime ? `[${prime}]  ` : ""}${upd}`);
        if (body) console.log(`  ${body}`);
        console.log("");
      }
    });
}
