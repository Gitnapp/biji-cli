# Original text response contract

The CLI reads full text only from the existing `getNoteOriginal(note_id)` API
(`/voicenotes/web/notes/<id>/original`). Neither the generated note's `content`
nor the SSE summary is an original-text fallback.

## Evidence checked for 0.3.0

- The [public biji.com web client](https://imgcdn.umiwi.com/fe-static/prod/home/js/home.aae07688.legacy.js)
  was inspected on 2026-10-09 without authentication. Its original-text API
  uses this route, and its original-content renderer parses `content` as JSON
  when it contains `sentence_list`, then displays each sentence's `text` in
  order. Other originals are rendered as text/Markdown. The downloaded asset's
  SHA-256 is `ccea4794bef1705c2974000a19855a9d55ae57ba70e8d16aba996210efefab11`.
- A [public link-original implementation and test](https://github.com/AndyZhengyan/obsidian-getnote-importer/blob/e44eb07282a06f4ba6368090582188d9f8dc76db/src/api-clients/webapi-client.ts#L102)
  explicitly read the original endpoint's `c.content` string.
- A [public transcript implementation](https://github.com/ccBilly-aipm/getnote-web-mcp/blob/237e93fb53f1c1ded4194dd76a989cf2f1addb19/getnote_core.py#L232)
  parses the original endpoint's `c.content` as a JSON object containing
  `sentence_list` with `text` fields.

These are source-level schema evidence, not a live authenticated API verification.
No real notes, tokens, paid parsing calls, or private captures were used. The test
fixtures are synthetic and contain invented text.

## Accepted content

- Plain nonempty text in `content`, optionally wrapped in `c` / `data`.
- JSON-encoded or object transcript content with a nonempty `sentence_list`.
  Every sentence must have a string `text`; the CLI joins sentences with a
  newline, preserves their order and embedded newlines, and omits timing and
  speaker metadata from the textual `content`.
- Direct string or transcript-object responses follow the same interpretation.

Blank content, empty transcripts, missing/malformed sentence text, unknown
structured content, `h.c` errors, and API `message` errors fail explicitly.
Unverified aliases such as `transcript`, `original_content`, or `text` are not
guessed. Original content must come from the dedicated endpoint.

The command waits for the existing parsing stream to finish before fetching the
original. It does not retry the creation request or silently fall back to a
summary. Server readiness/status codes for originals have not been independently
verified; unavailable originals report an error rather than initiating another
possibly billable parse.

## Read-only recovery in 0.5.0

`get <note_id> --original` uses the same decoder via `readOriginal` in the shared
client. A numeric note ID goes directly to the original endpoint. A non-numeric
slug first requires a note lookup. Neither path submits another analysis.

`queue export --batch NAME --out DIR` reads assigned IDs from completed and
interrupted jobs. An original is saved only after the dedicated endpoint returns
usable text. Queue completion alone does not verify original availability.
Use `--dry-run --json` to inspect missing IDs and existing files offline.
