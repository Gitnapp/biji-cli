import type { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { dbPath } from "./paths.js";
import type { Job, JobKind, JobPayload, JobResult, JobStatus, LinkPayload, UploadPayload } from "./types.js";

let _db: DatabaseSync | null = null;

/**
 * Lazy-load the built-in `node:sqlite` driver (Node >=22.13, also provided by
 * Bun). Loading it here rather than at module scope means consumers that never
 * touch the queue (e.g. the MCP server's other ~93 tools) keep working on an
 * older runtime — only queue operations fail, with a clear message.
 */
function loadDriver(): typeof import("node:sqlite") {
  // node:sqlite still emits an ExperimentalWarning on some Node versions; it
  // would pollute every CLI queue command's stderr, so swallow just that one.
  const emit = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
    const msg = typeof w === "string" ? w : w.message;
    if (/sqlite/i.test(msg)) return;
    return (emit as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("node:sqlite") as typeof import("node:sqlite");
  } catch (e) {
    throw new Error(
      `queue subsystem unavailable: node:sqlite failed to load (${(e as Error).message}). ` +
      `Use Node >=22.13 (or the standalone biji binary).`,
    );
  } finally {
    process.emitWarning = emit;
  }
}

/** better-sqlite3-style transaction: BEGIN IMMEDIATE so concurrent workers serialize on the write lock. */
function transaction<T>(d: DatabaseSync, fn: () => T): T {
  d.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    d.exec("COMMIT");
    return r;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

/** Serialize short, synchronous operations shared by local queue processes. */
export function withQueueLock<T>(fn: () => T): T {
  return transaction(db(), fn);
}

export function db(): DatabaseSync {
  if (_db) return _db;
  const { DatabaseSync } = loadDriver();
  const d = new DatabaseSync(dbPath());
  try {
    initialize(d);
  } catch (err) {
    d.close();
    throw err;
  }
  _db = d;
  return d;
}

function initialize(d: DatabaseSync): void {
  d.exec("PRAGMA busy_timeout = 5000");
  // Two first-time openers can both hold a read lock. SQLite may skip its
  // busy handler when upgrading to WAL to avoid deadlock. Retry only that step.
  for (let attempt = 0; ; attempt++) {
    try {
      d.exec("PRAGMA journal_mode = WAL");
      break;
    } catch (err) {
      const busy = (err as { errcode?: number }).errcode === 5 || (err as Error).message === "database is locked";
      if (!busy || attempt >= 5) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
    }
  }
  d.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      result TEXT,
      error TEXT,
      batch_id TEXT,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      dedupe_key TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_status_created ON jobs(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_batch ON jobs(batch_id);
    CREATE TABLE IF NOT EXISTS queue_pause (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      reason TEXT NOT NULL,
      paused_at INTEGER NOT NULL
    );
  `);
  migrate(d);
}

/**
 * Equal keys mean "same target": link jobs key off the URL, upload jobs key
 * off the file path. URLs are NOT normalized — `?utm_source=…` variants count
 * as distinct (predictable, avoids accidental dedupe of meaningful params).
 */
export function dedupeKey(kind: JobKind, payload: JobPayload): string {
  if (kind === "link") return `link:${(payload as LinkPayload).url}`;
  if (kind === "upload") return `upload:${resolve((payload as UploadPayload).file)}`;
  return `${kind}:${JSON.stringify(payload)}`;
}

function migrate(d: DatabaseSync): void {
  const cols = d.prepare("PRAGMA table_info(jobs)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "dedupe_key")) {
    transaction(d, () => {
      if (d.prepare("PRAGMA table_info(jobs)").all().some(c => c.name === "dedupe_key")) return;
      d.exec("ALTER TABLE jobs ADD COLUMN dedupe_key TEXT");
      const rows = d.prepare("SELECT id, kind, payload FROM jobs").all() as Array<{ id: string; kind: string; payload: string }>;
      const upd = d.prepare("UPDATE jobs SET dedupe_key = ? WHERE id = ?");
      for (const r of rows) {
        try {
          const p = JSON.parse(r.payload) as JobPayload;
          upd.run(dedupeKey(r.kind as JobKind, p), r.id);
        } catch {
          /* leave NULL */
        }
      }
    });
  }
  d.exec("CREATE INDEX IF NOT EXISTS idx_dedupe ON jobs(dedupe_key, status)");
}

function genId(): string {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${t}_${r}`;
}

function rowToJob(row: Record<string, unknown>): Job {
  return {
    id: row.id as string,
    kind: row.kind as JobKind,
    payload: JSON.parse(row.payload as string) as JobPayload,
    status: row.status as JobStatus,
    attempt: row.attempt as number,
    max_attempts: row.max_attempts as number,
    result: row.result ? (JSON.parse(row.result as string) as JobResult) : undefined,
    error: (row.error as string | null) ?? undefined,
    batch_id: (row.batch_id as string | null) ?? undefined,
    created_at: row.created_at as number,
    started_at: (row.started_at as number | null) ?? undefined,
    finished_at: (row.finished_at as number | null) ?? undefined,
  };
}

export interface AddJobInput {
  kind: JobKind;
  payload: JobPayload;
  batch_id?: string;
  max_attempts?: number;
}

export interface AddJobOptions {
  /** Skip dedupe check and always insert a fresh row. */
  force?: boolean;
}

export interface AddJobResult {
  /** New job id, populated when an insert happened. */
  id?: string;
  /** Existing job we deduplicated against, populated when insert was skipped. */
  deduped?: Job;
}

// A partial failure with a note ID also protects an already-created note.
const BLOCKS_RESUBMISSION = "(status IN ('pending','running','done') OR (status='failed' AND result IS NOT NULL))";
const LIVE_BY_KEY = `SELECT * FROM jobs WHERE dedupe_key = ? AND ${BLOCKS_RESUBMISSION}
  ORDER BY created_at DESC, rowid DESC`;

export function findLiveByDedupeKey(key: string): Job[] {
  return db().prepare(LIVE_BY_KEY).all(key).map(rowToJob);
}

export function addJob(input: AddJobInput, opts: AddJobOptions = {}): AddJobResult {
  return addJobs([input], opts)[0];
}

/** A write lock covers both lookup and insert, including across CLI/MCP processes. */
export function addJobs(inputs: AddJobInput[], opts: AddJobOptions = {}): AddJobResult[] {
  if (!inputs.length) return [];
  const d = db();
  const find = d.prepare(`${LIVE_BY_KEY} LIMIT 1`);
  const insert = d.prepare(
    "INSERT INTO jobs (id, kind, payload, status, attempt, max_attempts, batch_id, created_at, dedupe_key) VALUES (?, ?, ?, 'pending', 0, ?, ?, ?, ?)",
  );
  return transaction(d, () => inputs.map(input => {
    const attempts = input.max_attempts ?? 3;
    if (!Number.isSafeInteger(attempts) || attempts < 1) throw new Error("max attempts must be a positive integer");
    const payload = input.kind === "upload"
      ? { ...input.payload, file: resolve((input.payload as UploadPayload).file) }
      : input.payload;
    const key = dedupeKey(input.kind, payload);
    const existing = !opts.force && find.get(key);
    if (existing) return { deduped: rowToJob(existing) };
    const id = genId();
    insert.run(id, input.kind, JSON.stringify(payload), attempts, input.batch_id ?? null, Date.now(), key);
    return { id };
  }));
}

export interface QueuePause {
  reason: "manual" | "quota";
  paused_at: number;
}

export function getPause(): QueuePause | null {
  const row = db().prepare("SELECT reason, paused_at FROM queue_pause WHERE id=1").get();
  return row ? { reason: row.reason as QueuePause["reason"], paused_at: row.paused_at as number } : null;
}

export function pauseQueue(reason: QueuePause["reason"] = "manual"): void {
  db().prepare("INSERT OR IGNORE INTO queue_pause (id, reason, paused_at) VALUES (1, ?, ?)").run(reason, Date.now());
}

export function resumeQueue(): void {
  db().exec("DELETE FROM queue_pause WHERE id=1");
}

/** Check the global pause and claim the next job in the same write transaction. */
export function claimNext(): Job | null {
  const d = db();
  return transaction(d, (): Job | null => {
    if (getPause()) return null;
    const row = d.prepare(
      "SELECT id FROM jobs WHERE status = 'pending' ORDER BY created_at, rowid LIMIT 1",
    ).get() as { id?: string } | undefined;
    if (!row?.id) return null;
    d.prepare(
      "UPDATE jobs SET status='running', attempt = attempt + 1, started_at = ? WHERE id = ? AND status='pending'",
    ).run(Date.now(), row.id);
    const updated = d.prepare("SELECT * FROM jobs WHERE id = ?").get(row.id) as Record<string, unknown>;
    return rowToJob(updated);
  });
}

/** A worker can die after the remote write but before the summary finishes. */
export function checkpointSubmission(id: string, clientNoteId: string): void {
  const result = { submission_unknown: true, client_note_id: clientNoteId };
  db().prepare("UPDATE jobs SET result=? WHERE id=? AND status='running'").run(JSON.stringify(result), id);
}

export function markUncertain(id: string, error: string): void {
  db()
    .prepare("UPDATE jobs SET status='failed', error=?, finished_at=? WHERE id=? AND status='running'")
    .run("Submission not confirmed. Check for an existing note before retrying. " + error, Date.now(), id);
}

export function checkpointNote(id: string, noteId: string): void {
  db().prepare("UPDATE jobs SET result=? WHERE id=? AND status='running'").run(JSON.stringify({ note_id: noteId }), id);
}

export function finishJob(id: string, result: JobResult): void {
  db().prepare(
    "UPDATE jobs SET status='done', result=?, error=NULL, finished_at=? WHERE id=?",
  ).run(JSON.stringify(result), Date.now(), id);
}

export function failJob(id: string, error: string, retry: boolean, noteId?: string): void {
  if (retry) {
    db().prepare("UPDATE jobs SET status='pending', error=?, result=NULL, started_at=NULL WHERE id=?").run(error, id);
  } else {
    db().prepare(
      "UPDATE jobs SET status='failed', error=?, result=?, finished_at=? WHERE id=?",
    ).run(error, noteId ? JSON.stringify({ note_id: noteId }) : null, Date.now(), id);
  }
}

/** Stop future claims atomically with returning an unaccepted request to pending. */
export function pauseForQuota(id: string, error: string, noteId?: string): void {
  const d = db();
  transaction(d, () => {
    pauseQueue("quota");
    if (noteId) return failJob(id, error, false, noteId);
    d.prepare(
      "UPDATE jobs SET status='pending', attempt=attempt-1, result=NULL, started_at=NULL, error=? WHERE id=? AND status='running'",
    ).run(error, id);
  });
}

/**
 * Worker startup recovery: jobs whose `started_at` is older than
 * `stuckThresholdMs` are considered abandoned (previous worker crashed mid-run)
 * and returned to 'pending' unless a note was already created. The threshold avoids misclassifying a job that's
 * genuinely still in-flight on a sibling worker. Jobs without a `started_at`
 * (legacy rows) are always reset.
 */
export function resetStuckRunning(stuckThresholdMs: number): number {
  const cutoff = Date.now() - stuckThresholdMs;
  return db()
    .prepare(
      `UPDATE jobs SET
       status=CASE WHEN result IS NULL THEN 'pending' ELSE 'failed' END,
       started_at=CASE WHEN result IS NULL THEN NULL ELSE started_at END,
       finished_at=CASE WHEN result IS NULL THEN NULL ELSE ? END,
       error=CASE WHEN result IS NULL THEN error ELSE 'Worker interrupted during submission. Check for an existing note before retrying.' END
     WHERE status='running' AND (started_at IS NULL OR started_at < ?)`,
    )
    .run(Date.now(), cutoff).changes as number;
}

export interface CountsByStatus {
  pending: number;
  running: number;
  done: number;
  failed: number;
  canceled: number;
  total: number;
}

export function counts(batch?: string): CountsByStatus {
  const sql = "SELECT status, COUNT(*) as n FROM jobs" + (batch ? " WHERE batch_id=?" : "") + " GROUP BY status";
  const rows = db().prepare(sql).all(...(batch ? [batch] : [])) as Array<{ status: string; n: number }>;
  const out: CountsByStatus = { pending: 0, running: 0, done: 0, failed: 0, canceled: 0, total: 0 };
  for (const r of rows) {
    if (r.status === "pending" || r.status === "running" || r.status === "done" || r.status === "failed" || r.status === "canceled") {
      out[r.status] = r.n;
    }
    out.total += r.n;
  }
  return out;
}

export interface ListFilter {
  status?: JobStatus;
  limit?: number;
  batch_id?: string;
  oldest_first?: boolean;
}

export function listJobs(filter: ListFilter = {}): Job[] {
  let sql = "SELECT * FROM jobs WHERE 1=1";
  const args: Array<string | number> = [];
  if (filter.status) { sql += " AND status = ?"; args.push(filter.status); }
  if (filter.batch_id) { sql += " AND batch_id = ?"; args.push(filter.batch_id); }
  sql += filter.oldest_first ? " ORDER BY created_at, rowid LIMIT ?" : " ORDER BY created_at DESC, rowid DESC LIMIT ?";
  args.push(filter.limit ?? 50);
  const rows = db().prepare(sql).all(...args) as Array<Record<string, unknown>>;
  return rows.map(rowToJob);
}

export function getJob(id: string): Job | null {
  const row = db().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  return row ? rowToJob(row) : null;
}

export function requeueFailed(ids: string[], batch?: string): number {
  if (!ids.length) {
    // A partial result or a later submission might already have a remote note.
    return db().prepare(
      `UPDATE jobs SET status='pending', attempt=0, error=NULL, finished_at=NULL, started_at=NULL
       WHERE status='failed' AND result IS NULL
       AND NOT EXISTS (SELECT 1 FROM jobs AS other
         WHERE other.dedupe_key=jobs.dedupe_key AND ${BLOCKS_RESUBMISSION})` +
      (batch !== undefined ? " AND batch_id=?" : ""),
    ).run(...(batch !== undefined ? [batch] : [])).changes as number;
  }
  const stmt = db().prepare(
    "UPDATE jobs SET status='pending', attempt=0, result=NULL, error=NULL, finished_at=NULL, started_at=NULL WHERE id=? AND status IN ('failed','canceled','done')",
  );
  return withQueueLock(() => {
    let n = 0;
    for (const id of ids) n += stmt.run(id).changes as number;
    return n;
  });
}

export function cancelJob(id: string): boolean {
  return db().prepare(
    "UPDATE jobs SET status='canceled', finished_at=? WHERE id=? AND status='pending'",
  ).run(Date.now(), id).changes as number > 0;
}

export function clearDone(): number {
  return db().prepare("DELETE FROM jobs WHERE status='done'").run().changes as number;
}

export function clearAll(): number {
  return db().prepare("DELETE FROM jobs").run().changes as number;
}
