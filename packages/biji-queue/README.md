# @gitnapp/biji-queue

Local SQLite-backed job queue + detached background worker for biji.com batch jobs (link analysis, media upload).
Internal workspace package (not published) — bundled into `@gitnapp/biji-cli`.

Requires Node >=22.13 (uses the built-in `node:sqlite`, no native addons). State lives in `$XDG_CONFIG_HOME/get-biji/queue/` (`queue.db`, `worker.pid`, `worker.log`).

```ts
import { enqueueBatch, counts, getPause } from "@gitnapp/biji-queue";

const r = enqueueBatch("link", ["https://example.com/post"], { batch: "demo", daemon: false });
console.log(r.enqueued, r.skipped, counts("demo"), getPause());
```

Submission deduplicates URLs and absolute file paths within one transaction. Pending, running and done rows block duplicates, as do failures with an assigned note ID. Explicit retries and `force: true` can create new notes.

Run `biji queue worker --drain` to process eligible jobs in the foreground and exit when idle or paused. Quota error 4001 persists a global pause. Check `biji queue status` before using `biji queue resume`. A completed job stores metadata. Use `biji queue export --batch demo --out ./texts` to save original text separately.
