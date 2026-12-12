import { startIfNeeded } from "./daemon.js";
import { addJobs } from "./store.js";
import type { JobKind, JobStatus, UploadPayload } from "./types.js";

export interface BatchOptions {
  topic?: string;
  prompt?: string;
  batch?: string;
  kind?: UploadPayload["kind"];
  maxAttempts?: number;
  force?: boolean;
  daemon?: boolean;
}

type Duplicate = { existing_id: string; status: JobStatus } & ({ url: string } | { file: string });

/** Submit once, then start at most one worker for the batch. CLI and MCP share this path. */
export function enqueueBatch(kind: JobKind, targets: string[], opts: BatchOptions = {}) {
  if (!targets.length || targets.some(target => !target.trim())) throw new Error("Expected nonempty URLs or file paths");
  if (opts.batch !== undefined && !opts.batch.trim()) throw new Error("Batch name cannot be empty");
  const common = { topic_alias: opts.topic, prompt: opts.prompt };
  const results = addJobs(targets.map(target => ({
    kind,
    batch_id: opts.batch,
    max_attempts: opts.maxAttempts,
    payload: kind === "link" ? { url: target, ...common } : { file: target, kind: opts.kind, ...common },
  })), { force: opts.force });
  const ids: string[] = [];
  const duplicates: Duplicate[] = [];
  results.forEach(({ id, deduped }, i) => {
    if (id) ids.push(id);
    if (deduped) {
      const target = kind === "link" ? { url: targets[i] } : { file: targets[i] };
      duplicates.push({ ...target, existing_id: deduped.id, status: deduped.status });
    }
  });
  return {
    enqueued: ids.length, ids, skipped: duplicates.length, duplicates,
    ...startIfNeeded(opts.daemon !== false && ids.length > 0),
  };
}
