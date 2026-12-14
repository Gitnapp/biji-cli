import { BijiApiError, type SseOptions } from "@gitnapp/biji-client";
import { createHash } from "node:crypto";
import {
  checkpointNote,
  checkpointSubmission,
  claimNext,
  counts,
  failJob,
  finishJob,
  markUncertain,
  pauseForQuota,
  resetStuckRunning,
} from "./store.js";
import { runLinkJob, runUploadJob } from "./runners.js";
import type { Job, JobResult, LinkPayload, UploadPayload } from "./types.js";

const CONCURRENCY = 3;
const IDLE_EXIT_MS = 5 * 60_000;
const POLL_INTERVAL_MS = 1500;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 10 * 60_000;
const JOB_TIMEOUT_MS = 10 * 60_000;
const STUCK_THRESHOLD_MS = 15 * 60_000;

function log(line: string): void {
  process.stdout.write(`${new Date().toISOString()} ${line}\n`);
}

async function executeJob(job: Job, opts: SseOptions): Promise<JobResult> {
  if (job.kind === "link") return runLinkJob(job.payload as LinkPayload, opts);
  if (job.kind === "upload") return runUploadJob(job.payload as UploadPayload, opts);
  throw new Error(`unknown job kind: ${(job as { kind: string }).kind}`);
}

async function processOne(job: Job): Promise<void> {
  // Stable even for old rows and explicit retries. A forced new job gets a different ID.
  const hex = createHash("sha256")
    .update("biji:" + job.id)
    .digest("hex");
  const clientId = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "4" + hex.slice(13, 16),
    "a" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
  let submitted = false;
  const onSubmitting = () => {
    checkpointSubmission(job.id, clientId);
    submitted = true;
  };
  const label = `[${job.id}] ${job.kind}`;
  log(`${label} START attempt=${job.attempt}/${job.max_attempts}`);
  const controller = new AbortController();
  let noteId: string | undefined;
  const onNoteId = (id: string) => {
    if (controller.signal.aborted) return;
    noteId = id;
    checkpointNote(job.id, id);
  };
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Job timed out after ${JOB_TIMEOUT_MS / 1000}s`));
      controller.abort();
    }, JOB_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([
      executeJob(job, { signal: controller.signal, onNoteId, onSubmitting, client_note_id: clientId }),
      timeout,
    ]).finally(() => clearTimeout(timer));
    finishJob(job.id, result);
    log(`${label} OK note_id=${result.note_id ?? "—"} title="${(result.title ?? "—").slice(0, 60)}"`);
  } catch (e) {
    const msg = (e as Error).message || String(e);
    if (e instanceof BijiApiError) noteId ??= e.noteId;
    if (e instanceof BijiApiError && e.code === 4001) {
      pauseForQuota(job.id, msg, noteId);
      log(`${label} PAUSED: usage limit (4001). Run biji queue resume once quota is available.`);
      return;
    }
    if (
      submitted &&
      !noteId &&
      (!(e instanceof BijiApiError) || !e.code || e.code === 408 || (e.code >= 500 && e.code < 600))
    ) {
      markUncertain(job.id, msg);
      log(`${label} FAIL: unknown submission outcome, check before retrying`);
      return;
    }
    if (noteId || controller.signal.aborted) {
      failJob(job.id, msg, false, noteId);
      log(`${label} FAIL: ${noteId ? "note_id=" + noteId : "timeout"}; skipping automatic retry`);
      return;
    }
    const isRateLimit =
      e instanceof BijiApiError
        ? e.code === 40014 || e.code === 429
        : /\b40014\b|rate.?limit|too many request/i.test(msg);
    if (isRateLimit && job.attempt < job.max_attempts) {
      const wait = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (job.attempt - 1));
      log(`${label} RATE_LIMIT — sleeping ${wait}ms before requeue`);
      await new Promise((r) => setTimeout(r, wait));
      failJob(job.id, msg, true);
    } else if (job.attempt < job.max_attempts) {
      log(`${label} RETRY (${job.attempt}/${job.max_attempts}): ${msg.slice(0, 200).replace(/\s+/g, " ")}`);
      failJob(job.id, msg, true);
    } else {
      log(`${label} FAIL: ${msg.slice(0, 200).replace(/\s+/g, " ")}`);
      failJob(job.id, msg, false);
    }
  }
}

async function loop(signal: AbortSignal, drain: boolean): Promise<void> {
  const active = new Set<Promise<void>>();
  let lastWorkAt = Date.now();
  while (!signal.aborted) {
    while (active.size < CONCURRENCY) {
      const job = claimNext();
      if (!job) break;
      const task = processOne(job).finally(() => {
        active.delete(task);
        lastWorkAt = Date.now();
      });
      active.add(task);
    }
    if (drain && !active.size) return;
    if (drain || active.size === CONCURRENCY) {
      await Promise.race(active);
      continue;
    }
    if (!active.size && Date.now() - lastWorkAt > IDLE_EXIT_MS) {
      log(`idle ${Math.round(IDLE_EXIT_MS / 1000)}s — exiting`);
      return;
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  await Promise.all(active);
}

export async function runWorker(opts: { drain?: boolean } = {}): Promise<void> {
  const controller = new AbortController();
  const stop = () => { log("stopping after in-flight jobs"); controller.abort(); };
  const reset = resetStuckRunning(STUCK_THRESHOLD_MS);
  if (reset) log(`recovered ${reset} abandoned job(s); those with note IDs require manual review`);
  log(`worker started concurrency=${CONCURRENCY} pid=${process.pid} job_timeout=${Math.round(JOB_TIMEOUT_MS / 60000)}m backoff_max=${Math.round(BACKOFF_MAX_MS / 60000)}m queue=${JSON.stringify(counts())}`);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    await loop(controller.signal, !!opts.drain);
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
  log("worker exit");
}
