# @gitnapp/biji-cli

`biji` — CLI and MCP server for Get笔记 (biji.com). Write / link / search / edit notes, manage knowledge bases, upload audio/video, export, chat with Yoda, and batch jobs through a background queue. `biji mcp` serves the same features (~100 tools) to AI clients over stdio.

Requires Node ≥22.13. The package is a single self-contained file with no dependencies.

```bash
npm i -g @gitnapp/biji-cli
biji auth login
biji search "关键词"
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

The public web client handles original `content` as text or JSON-encoded `sentence_list` with per-sentence `text`. The CLI follows these shapes, joins sentences with newlines, and preserves embedded newlines. Empty/malformed transcripts and unknown formats fail explicitly. See the [source evidence and limits](https://github.com/Gitnapp/biji-cli/blob/main/docs/original-response.md); fixtures are synthetic, not authenticated API captures. Queue commands return job metadata, and export `--wait` returns export tasks/URLs; their behavior is unchanged.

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
