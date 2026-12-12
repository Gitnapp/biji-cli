# @gitnapp/biji-cli

`biji` — CLI and MCP server for Get笔记 (biji.com). Write / link / search / edit notes, manage knowledge bases, upload audio/video, export, chat with Yoda, and batch jobs through a background queue. `biji mcp` serves the same features (~100 tools) to AI clients over stdio.

Requires Node ≥22.13. The package is a single self-contained file with no dependencies.

```bash
npm i -g @gitnapp/biji-cli
biji auth login
biji search "关键词"
biji get <note_id> --original --content-only  # read an existing transcript
biji kb list --all --json
biji kb create "知识库名称" -d "简介"
biji kb resources <topicIdAlias> --all --json
biji --ai                       # compact usage guide for AI agents
```

## Parsing output

```bash
biji link <url>                              # full original text
biji link summary <url>                      # AI summary, streaming
biji upload podcast.mp3                      # full transcript
biji upload summary podcast.mp3             # AI summary
biji kb link <topicIdAlias> <url>             # full text, note saved to KB
biji kb link summary <topicIdAlias> <url>     # AI summary, note saved to KB
```

All three commands default to original text fetched from the note's `/original` endpoint after the parsing stream finishes. Only the explicit `summary` subcommand returns AI-generated summary content. `--quiet` suppresses streaming but prints the selected content once; `--json` returns metadata and `content`, with `content_kind: "fulltext"` and `content_source: "original"` by default, or `content_kind: "summary"` for the subcommand.

Compatibility: default `content` now means full text, and default link JSON omits `note_data` (which may contain a summary). Scripts that consumed summaries must use `summary`; its JSON keeps the previous fields. Prompts and note creation still work as before. `summary` is now a reserved subcommand name; use `./summary` for a file with that name or the numeric topic ID for a KB alias named `summary`. Missing/empty originals, lookup failures, missing note IDs, or unsupported original response shapes produce `Full text unavailable` on stderr and exit 1 without emitting summary content on stdout. Parsing is not retried automatically.

The CLI handles original `content` as plain text or a JSON-encoded `sentence_list`, joins sentences in order and preserves embedded newlines. See the [source evidence and limits](https://github.com/Gitnapp/biji-cli/blob/main/docs/original-response.md). Test fixtures use synthetic data.

## Recovering a batch

```bash
biji queue status --batch demo --json
biji queue export --batch demo --out ./texts --dry-run --json
biji queue export --batch demo --out ./texts --limit 10
biji queue export --batch demo --out ./texts
```

Queue jobs record metadata. The export command fetches existing originals by note ID, including IDs saved before an interruption. It writes one `<note_id>.md` per original and preserves existing files. An actual export exits 1 for missing IDs or failed lookups. The JSON report separates newly saved files from existing ones.

Usage limit 4001 pauses the whole queue across restarts. Inspect `queue status` and run `queue resume` once quota is available. Use `queue pause` to stop new claims manually. Bulk retries skip jobs with known notes. An explicit retry by job ID or a forced submission may create another note.

From the repository root, `pnpm test` builds all packages and runs isolated mock regressions, without login or network requests.

## MCP

```bash
biji setup add claude-code      # also: claude-desktop / cursor / windsurf / cline / gemini
biji setup list                 # config paths + status
biji mcp                        # run the stdio server directly
```

`setup add` registers this install's absolute path (`<node> <.../biji.js> mcp`). Use `--npx` to register `npx -y @gitnapp/biji-cli mcp` instead, or configure it by hand:

```json
{ "mcpServers": { "get-biji": { "command": "npx", "args": ["-y", "@gitnapp/biji-cli", "mcp"] } } }
```

`biji doctor` checks runtime, auth, queue and MCP-client setup. Full docs: https://github.com/Gitnapp/biji-cli
