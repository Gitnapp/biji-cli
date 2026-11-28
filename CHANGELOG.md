# Changelog

## 0.4.0

Added full KB topic management and multi-page/recursive listing to the CLI, and fixed SDK lazy auth loading and `OPEN_API` web request headers:

- **KB topic management commands**:
  - `biji kb create <name> [-d <description>] [--json]`
  - `biji kb edit <topicIdAlias> [-n <name>] [-d <description>] [--json]`
  - `biji kb delete <topicIdAlias> -y [--json]` (requires `-y/--yes` confirmation)
- **Full KB listing**: `biji kb resources <topicIdAlias>` now supports `--all` (auto-paginate all pages) and `-r, --recursive` (recursively traverse all subdirectories, implies `--all`), powered by `listAllKbTopicResources` in `@gitnapp/biji-client`. Default single-page behavior is unchanged.
- **SDK auth lazy-loading**: `ensureFreshToken()` now automatically calls `loadAuth()` on first request when no token is loaded in memory, so direct `@gitnapp/biji-client` consumers no longer send unauthenticated requests (which caused biji.com to return HTTP 500 on `/v1/web/topic/create`). `setAuthStorage()` resets loaded state to preserve test isolation.
- **`OPEN_API` default headers**: Requests to `https://knowledge-api.trytalks.com` now automatically include the web client headers (`X-Av: 1.2.2`, `Xi-Client-Source: web`, `Xi-App-Client-Source: getnote`, `X-Request-ID`, and `x-d` decoded from JWT `device_id` when present).
- Added isolated mock regression tests covering SDK lazy auth, `OPEN_API` headers, `kb create/edit/delete`, and `kb resources --all/--recursive`.

## 0.3.0

`biji link`, `biji upload`, and `biji kb link` now return the original full text
or full transcript by default after parsing finishes. Explicit `summary`
subcommands return the AI-generated summary, including the previous streaming
behavior:

```bash
biji link summary <url>
biji upload summary <file>
biji kb link summary <topicIdAlias> <url>
```

- Default JSON `content` now contains full text, with `content_kind: "fulltext"`
  and `content_source: "original"`. Default link JSON omits generated `note_data`
  that can contain a summary. Scripts consuming summaries must use `summary`;
  its JSON retains the previous fields and adds `content_kind: "summary"`.
- `--quiet` suppresses streaming but still prints the selected content once.
- JSON-encoded audio transcripts are decoded into ordered sentence text.
- Missing originals, lookup errors, unsupported formats, and missing note IDs
  fail explicitly without using a summary as full text.
- `summary` is a reserved subcommand name. Use `./summary` for a file with that
  name, or a numeric topic ID for a KB alias named `summary`.
- Existing prompts, note creation, SDK/MCP calls, queue metadata, and export
  waiting behavior are unchanged.
- Added isolated mock regressions, command help, and original-schema evidence.
