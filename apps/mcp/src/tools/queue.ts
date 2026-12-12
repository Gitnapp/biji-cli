import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as queue from "@gitnapp/biji-queue";
import { json } from "../respond.js";

// ──────────────────── Queue (background batch jobs) ────────────────────
//
// Submit lots of URLs (or files) at once, return immediately, and let a
// local background worker process them serially-with-concurrency-3 against
// biji.com. Deduplication, retries with exponential backoff, and a per-job
// timeout are handled inside @gitnapp/biji-queue. The worker is a separate detached
// process so this MCP server can exit and the worker keeps going.

export function register(server: McpServer): void {
  server.tool(
    "queue_add",
    "Enqueue URLs. A worker auto-starts unless paused. Skips pending/running/done jobs and failures with assigned note IDs unless force=true.",
    {
      urls: z.array(z.string().min(1)).min(1).describe("URLs to analyze. Each becomes one job."),
      topic_alias: z.string().optional().describe("KB topic alias to drop resulting notes into (e.g. 'pYLReLmJ'). Omit for default 'all notes'."),
      prompt: z.string().optional().describe("Custom AI instruction applied to every URL in this batch."),
      batch: z.string().optional().describe("Tag jobs with a batch id so they can be retrieved as a group later."),
      max_attempts: z.number().int().positive().optional().describe("Max attempts including the first. Default 3."),
      force: z.boolean().optional().describe("Bypass dedupe — enqueue even if the same URL is already pending/running/done."),
    },
    async ({ urls, topic_alias, prompt, batch, max_attempts, force }) => json({
      ...queue.enqueueBatch("link", urls, { topic: topic_alias, prompt, batch, maxAttempts: max_attempts, force }),
      tip: "Track with queue_status, queue_list, or queue_show. Paused queues require queue_resume.",
    }),
  );

  server.tool(
    "queue_upload",
    "Enqueue audio/video files for upload and analysis. Skips active or already-created notes by absolute file path unless force=true.",
    {
      files: z.array(z.string().min(1)).min(1).describe("Absolute or cwd-relative file paths."),
      topic_alias: z.string().optional().describe("KB topic alias to drop notes into."),
      prompt: z.string().optional().describe("Custom AI instruction."),
      kind: z.enum(["audio", "video"]).optional().describe("Override media kind. Auto-detected from extension if omitted."),
      batch: z.string().optional(),
      max_attempts: z.number().int().positive().optional(),
      force: z.boolean().optional(),
    },
    async ({ files, topic_alias, prompt, kind, batch, max_attempts, force }) => json(
      queue.enqueueBatch("upload", files, { topic: topic_alias, prompt, kind, batch, maxAttempts: max_attempts, force }),
    ),
  );

  server.tool(
    "queue_status",
    "Show global worker and pause state, counts (optionally per batch), and log path.",
    { batch: z.string().min(1).optional() },
    async ({ batch }) => {
      const alive = queue.isWorkerAlive();
      const c = queue.counts(batch);
      return json({ worker: alive, counts: c, batch, pause: queue.getPause(), log_path: queue.logPath() });
    },
  );

  server.tool("queue_pause", "Pause all batches after in-flight jobs finish.", {}, async () => {
    queue.pauseQueue();
    return json({ pause: queue.getPause() });
  });

  server.tool(
    "queue_resume",
    "Resume all batches. This may submit pending jobs for analysis, so confirm quota is available first.",
    { start_worker: z.boolean().optional().describe("Start a worker if needed. Default true.") },
    async ({ start_worker }) => {
      queue.resumeQueue();
      const pending = queue.counts().pending;
      return json({ pending, ...queue.startIfNeeded(start_worker !== false && pending > 0) });
    },
  );

  server.tool(
    "queue_list",
    "List recent jobs (newest first). Filter by status and/or batch id.",
    {
      status: z.enum(["pending", "running", "done", "failed", "canceled"]).optional(),
      limit: z.number().optional().describe("Default 20."),
      batch: z.string().optional().describe("Filter by batch id."),
    },
    async ({ status, limit, batch }) => {
      const jobs = queue.listJobs({ status, limit: limit ?? 20, batch_id: batch });
      return json(jobs);
    },
  );

  server.tool(
    "queue_show",
    "Get the full record of one job (payload, result, error, timestamps).",
    { id: z.string().describe("Job id from queue_add or queue_list.") },
    async ({ id }) => {
      const job = queue.getJob(id);
      return {
        content: [{ type: "text", text: job ? JSON.stringify(job, null, 2) : `Job not found: ${id}` }],
      };
    },
  );

  server.tool(
    "queue_retry",
    "Retry explicit job IDs (may create new notes), or retry failures without a note ID.",
    {
      ids: z.array(z.string()).optional().describe("Job ids to retry."),
      all_failed: z.boolean().optional().describe("Retry failures without an assigned note ID."),
      batch: z.string().min(1).optional().describe("Limit all_failed to one batch."),
    },
    async ({ ids, all_failed, batch }) => {
      if (!!ids?.length === !!all_failed || (batch !== undefined && !all_failed)) {
        return { isError: true, content: [{ type: "text", text: "Provide ids or all_failed=true with an optional batch." }] };
      }
      const n = queue.requeueFailed(ids ?? [], batch);
      return json({ requeued: n, ...queue.startIfNeeded(n > 0) });
    },
  );

  server.tool(
    "queue_cancel",
    "Cancel pending jobs. Already-running jobs are NOT interrupted.",
    { ids: z.array(z.string()) },
    async ({ ids }) => {
      let canceled = 0;
      for (const id of ids) if (queue.cancelJob(id)) canceled++;
      return json({ canceled, total: ids.length });
    },
  );
}
