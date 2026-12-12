import { Command } from "commander";

/**
 * Compact, agent-oriented usage guide. Printed by `biji ai` and by the top-level
 * `biji --ai` flag so an AI assistant driving the CLI can self-orient in one read.
 */
const AI_GUIDE = `# biji — AI agent guide

Get笔记 (biji.com) note-taking, driven from the terminal or as an MCP server.
Auth is JWT + refresh_token (~90d) stored at ~/.config/get-biji/auth.json; the JWT
auto-refreshes before each call. Most commands accept --json for machine output.

## Setup (once)
  biji auth login            # paste browser-exported auth JSON (see the printed tutorial)
  biji auth status           # check token validity
  biji doctor                # diagnose auth / build / queue / MCP-client config
  biji doctor --json         # machine-readable; exit 1 if any check fails

## Notes
  biji write "<text>"                 # create a note (markdown → TipTap)
  biji write -t "<title>" -f <file>   # from a file; or pipe via stdin
  biji search "<query>" -n 15         # full-text search
  biji get <prime_id>                 # fetch one note
  biji get <note_id> --original --content-only  # existing original or transcript, no new parse
  biji edit <id>                      # open in $EDITOR
  biji rm <prime_id>                  # delete (goes to recycle bin)
  biji link <url>                     # parse URL, print full original text
  biji link summary <url> -p "<prompt>" # explicit AI summary (streaming)

## Knowledge base (topics)
  biji kb list --all                  # list all managed topics with id_alias + counts
  biji kb create "<name>" -d "<desc>" # create a new KB topic
  biji kb edit <alias> -n "<name>"    # rename or update topic description
  biji kb delete <alias> -y           # delete a KB topic (requires -y)
  biji kb resources <alias>           # list resources in a topic (--all / --recursive)
  biji kb add <alias> "<text>"        # new note straight into a KB topic
  biji kb link <alias> <url>           # parse into KB, print full original text
  biji kb link summary <alias> <url>   # explicit AI summary
  biji kb attach|remove|move ...      # manage note↔topic membership

## Media + export
  biji upload <file.mp3|mp4>          # upload, print full transcript
  biji upload summary <file.mp3|mp4>  # explicit AI summary
  biji export <noteId...> -t md --download <dir>   # pdf|docx|md|mp3 (async task)

## Yoda chat (RAG over your notes)
  biji chat "<question>"              # oneshot; --web / --dedao to widen scope
  biji chat                           # interactive REPL

## Background queue (bulk, non-blocking — worker auto-spawns, dedupes)
  biji queue add -f urls.txt --topic <alias> --batch <name>
  biji queue upload ./recordings/*.mp3
  biji queue status --batch <name> --json
  biji queue list --batch <name> --status failed
  biji queue export --batch <name> --out <dir> --dry-run --json
  biji queue export --batch <name> --out <dir> --limit 10
  biji queue pause                    # all batches, in-flight jobs finish
  biji queue resume                   # all batches, only after quota is available
  biji queue retry --all-failed --batch <name>   # skips assigned note IDs

## MCP server
Install into an AI client automatically:
  biji setup add claude-code | claude-desktop | cursor | windsurf | cline | gemini
  biji setup list                     # show config paths + current status
  biji setup add --file <config.json> # any other client (prints the snippet too)
Run directly: biji mcp   (stdio; or without installing: npx -y @gitnapp/biji-cli mcp)
The MCP server includes nine queue tools sharing the CLI's worker and pause state.

Parsing: --json content defaults to full text (content_kind=fulltext,
content_source=original). Only summary subcommands return AI summary content.
--quiet suppresses streaming but still prints content. Missing original text
fails explicitly; no silent summary fallback. --prompt still steers note creation.
Queue jobs store metadata. A done job does not prove its original was saved.
4001 pauses new claims. Check queue status before resuming. If a job already
has a note_id, use get --original or queue export to recover it without re-parsing.
Queue export skips existing files. Export --wait returns a server export task/URL.

Tip: append --json to most commands for structured output you can parse.`;

export function printAiGuide(): void {
  console.log(AI_GUIDE);
}

export function registerAiCommand(program: Command): void {
  program
    .command("ai")
    .description("Print an AI-agent oriented usage guide (same as `biji --ai`)")
    .action(() => printAiGuide());
}
