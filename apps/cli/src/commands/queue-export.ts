import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { BijiApiError, noteIdOf, readOriginal } from "@gitnapp/biji-client";
import { listJobs, type Job } from "@gitnapp/biji-queue";

interface ExportOptions {
  batch: string;
  out: string;
  limit?: number;
  dryRun?: boolean;
  json?: boolean;
}

// Publish only a complete file, without replacing a concurrent export or user edit.
function saveOriginal(target: string, content: string): void {
  const tmp = `${target}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.linkSync(tmp, target);
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(tmp);
  }
}

async function exportBatch(opts: ExportOptions) {
  if (!opts.batch.trim() || !opts.out.trim()) throw new Error("Batch and output directory must be nonempty");
  if (opts.limit !== undefined && (!Number.isSafeInteger(opts.limit) || opts.limit < 1)) {
    throw new Error("--limit must be a positive integer");
  }
  const jobs = listJobs({ batch_id: opts.batch, oldest_first: true, limit: -1 });
  if (!jobs.length) throw new Error(`No jobs found in batch ${opts.batch}`);
  const dir = resolve(opts.out);
  if (!opts.dryRun) fs.mkdirSync(dir, { recursive: true });
  const counts = { saved: 0, existing: 0, planned: 0, missing_id: 0, failed: 0, skipped: 0, deferred: 0 };
  const items: Array<{
    job_id: string; job_status: Job["status"]; note_id?: string;
    status: keyof typeof counts; file?: string; error?: string;
  }> = [];
  let remaining = opts.limit ?? Infinity;
  for (const job of jobs) {
    const noteId = noteIdOf(job.result?.note_id);
    const record = (status: keyof typeof counts, file?: string, error?: string) => {
      counts[status]++;
      items.push({ job_id: job.id, job_status: job.status, note_id: noteId, status, file, error });
    };
    if (job.status !== "done" && job.status !== "failed") {
      record("skipped");
      continue;
    }
    if (!noteId) {
      record("missing_id");
      continue;
    }
    const file = join(dir, `${noteId}.md`);
    try {
      const existing = fs.lstatSync(file, { throwIfNoEntry: false });
      if (existing) {
        if (!existing.isFile() || !existing.size) throw new Error("Target is empty or not a regular file. Inspect it before retrying.");
        record("existing", file);
      } else if (!remaining) {
        record("deferred", file);
      } else {
        remaining--;
        if (opts.dryRun) {
          record("planned", file);
        } else {
          const original = await readOriginal(noteId, AbortSignal.timeout(60_000));
          saveOriginal(file, original.content);
          record("saved", file);
        }
      }
    } catch (err) {
      record("failed", file, (err as Error).message);
      if (err instanceof BijiApiError && [401, 403, 429, 4001, 40014].includes(err.code ?? 0)) remaining = 0;
    }
  }
  return { batch: opts.batch, directory: dir, dry_run: !!opts.dryRun, total: jobs.length, counts, items };
}

export function registerQueueExport(q: Command): void {
  q.command("export")
    .description("Save existing originals as <note_id>.md without re-parsing or overwriting files")
    .requiredOption("--batch <name>", "export only this batch, oldest first")
    .requiredOption("--out <dir>", "output directory")
    .option("--dry-run", "preview locally without fetching originals or writing files")
    .option("--limit <n>", "maximum number of new original lookups", Number)
    .option("--json", "include the per-job report as JSON")
    .action(async (opts: ExportOptions) => {
      const report = await exportBatch(opts);
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`${opts.dryRun ? "Preview" : "Originals"}: ${report.directory}`);
        console.log(Object.entries(report.counts).map(([k, v]) => `${k}=${v}`).join(" "));
        for (const item of report.items) {
          if (item.error || item.status === "missing_id") console.error(`[${item.job_id}] ${item.error ?? "No note_id"}`);
        }
      }
      if (!opts.dryRun && (report.counts.failed || report.counts.missing_id)) process.exitCode = 1;
    });
}
