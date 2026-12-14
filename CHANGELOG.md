# Changelog

## 0.6.0

- Browse notes by date, type and source. Manage tags, apply them in batches and search the recycle bin.
- Search six content scopes or request semantic recall via the public API. Limit chat to selected notes and knowledge bases.
- Recognize images, add documents to a knowledge base, organize folders and download permitted files.
- Back up personal notes or one knowledge base with checksummed revisions and a local HTML index. Rerun with `sync` to fetch changes.
- List and manage blogger and live subscriptions. Preview changes before confirming them.
- Protect rich text on append, reject failed business responses and avoid blind retries after uncertain submissions.
- Track remaining gaps and test evidence in [docs/progress.md](docs/progress.md).

## 0.5.0

- Read existing originals with `biji get <id> --original`. Use `queue export --batch <name> --out <dir>` for resumable Markdown exports. Preview offline with `--dry-run`.
- Queue jobs require a note ID and nonblank parsed content. HTTP and API errors now fail explicitly. The worker saves note IDs as soon as they arrive and aborts timed-out requests. Check for an existing note before retrying an interrupted job.
- The usage limit (4001) pauses all batches, including after a restart. Restore processing with `queue resume`. HTTP 429 and 40014 keep exponential backoff. CLI and MCP share pause state, batch filters and duplicate protection.
- Submit batches in one transaction, resolve upload paths at submission and serialize worker startup. A failed job with a note ID now blocks duplicate submission and bulk retry. Explicit job retries or `--force` can still create another note.
- Stream media uploads with bounded buffers. Load the MCP server only for `biji mcp`.
- `kb list --all` and topic lookup now traverse pages. Resource listing handles directory-only pages and reports pagination errors. KB moves and removals validate binding IDs and return exit code 1 on partial failure.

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
