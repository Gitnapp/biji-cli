# Changelog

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
