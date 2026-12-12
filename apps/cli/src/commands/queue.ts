import { Command } from "commander";
import * as fs from "fs";
import { registerQueueExport } from "./queue-export.js";
import {
  enqueueBatch,
  type BatchOptions,
  cancelJob,
  clearAll,
  clearDone,
  clearPid,
  counts,
  getPause,
  getJob,
  isWorkerAlive,
  listJobs,
  logPath,
  pauseQueue,
  requeueFailed,
  resumeQueue,
  runWorker,
  startIfNeeded,
  stopDaemon,
  writePid,
  type JobStatus,
  type LinkPayload,
  type UploadPayload,
} from "@gitnapp/biji-queue";

function readListFile(file: string): string[] {
  const out: string[] = [];
  const text = fs.readFileSync(file, "utf-8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    out.push(line);
  }
  return out;
}

function fmtAgo(ms: number | undefined): string {
  if (!ms) return "—";
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function jobOneLineWhat(kind: string, payload: LinkPayload | UploadPayload): string {
  if (kind === "link") return (payload as LinkPayload).url;
  if (kind === "upload") return (payload as UploadPayload).file;
  return JSON.stringify(payload);
}

export function registerQueueCommand(program: Command): void {
  const q = program
    .command("queue")
    .description("Background job queue — submit URLs, worker runs in background");
  registerQueueExport(q);

  const add = q.command("add [urls...]")
    .description("Enqueue URLs as link jobs (worker auto-starts unless paused)")
    .option("-f, --file <path>", "read URLs from a file (one per line; # comments)");
  const upload = q.command("upload [files...]")
    .description("Enqueue local audio/video files as upload jobs")
    .option("-f, --file-list <path>", "read file paths from a list (one per line)")
    .option("-k, --kind <audio|video>", "force media kind (auto-detected from extension)");

  for (const [cmd, kind] of [[add, "link"], [upload, "upload"]] as const) {
    cmd
      .option("--topic <alias>", "drop resulting notes into a KB topic")
      .option("-p, --prompt <text>", "custom AI instruction")
      .option("--batch <name>", "tag these jobs with a batch id (for status/retry)")
      .option("--max-attempts <n>", "max attempts per job", Number, 3)
      .option("--force", "skip dedupe, even if a note was already created")
      .option("--no-daemon", "don't auto-start worker")
      .option("--json", "JSON output")
      .action((targets: string[], opts: BatchOptions & { file?: string; fileList?: string; json?: boolean }) => {
        const file = opts.file ?? opts.fileList;
        const all = [...targets, ...(file ? readListFile(file) : [])];
        if (!all.length) throw new Error(`No ${kind === "link" ? "URLs" : "files"}. Pass as args or via -f <file>.`);
        if (opts.kind !== undefined && opts.kind !== "audio" && opts.kind !== "video") {
          throw new Error("--kind must be 'audio' or 'video'");
        }
        const result = enqueueBatch(kind, all, opts);
        if (opts.json) return void console.log(JSON.stringify(result, null, 2));
        const { enqueued, skipped, duplicates, daemon, pause } = result;
        const skipNote = skipped ? `, skipped ${skipped} duplicate(s) (use --force to override)` : "";
        console.log(`Enqueued ${enqueued} new ${kind} job(s)${skipNote}.`);
        for (const d of duplicates.slice(0, 5)) {
          console.log(`  · dup [${d.status}] ${d.existing_id}  ${("url" in d ? d.url : d.file).slice(0, 60)}`);
        }
        if (skipped > 5) console.log(`  · …and ${skipped - 5} more`);
        if (daemon) {
          console.log(`Worker ${daemon.started ? "started" : "running"} (pid=${daemon.pid}, log=${logPath()})`);
        } else if (pause) {
          console.log(`Queue paused (${pause.reason}). Run biji queue resume when ready.`);
        } else if (opts.daemon === false) {
          console.log("Worker not started (--no-daemon). Run: biji queue worker");
        }
        if (enqueued) console.log("Track:  biji queue status  |  biji queue list  |  biji queue logs -f");
      });
  }

  q.command("pause")
    .description("Pause the whole queue, allowing in-flight jobs to finish")
    .option("--json", "JSON output")
    .action((opts: { json?: boolean }) => {
      pauseQueue();
      console.log(opts.json ? JSON.stringify({ pause: getPause() }) : "Queue paused. Run biji queue resume when ready.");
    });

  q.command("resume")
    .description("Resume the whole queue and start a worker if jobs are pending")
    .option("--no-daemon", "resume without auto-starting the worker")
    .option("--json", "JSON output")
    .action((opts: { daemon?: boolean; json?: boolean }) => {
      resumeQueue();
      const pending = counts().pending;
      const state = startIfNeeded(opts.daemon !== false && pending > 0);
      console.log(opts.json ? JSON.stringify({ pending, ...state }) : `Queue resumed. ${pending} job(s) pending.`);
    });

  q.command("status")
    .description("Show worker liveness and queue summary")
    .option("--batch <name>", "limit counts to one batch (pause and worker are global)")
    .option("--json", "JSON output")
    .action((opts: { batch?: string; json?: boolean }) => {
      const alive = isWorkerAlive();
      const c = counts(opts.batch);
      const pause = getPause();
      if (opts.json) {
        console.log(JSON.stringify({ worker: alive, counts: c, batch: opts.batch, pause, log: logPath() }, null, 2));
        return;
      }
      if (pause) console.log(`Queue paused (${pause.reason}). Run biji queue resume when ready.`);
      if (opts.batch) console.log(`Batch:  ${opts.batch}`);
      console.log(`Worker: ${alive.alive ? `running (pid=${alive.pid})` : "not running"}`);
      console.log(`Queue:  pending=${c.pending} running=${c.running} done=${c.done} failed=${c.failed} canceled=${c.canceled}  (total=${c.total})`);
      console.log(`Log:    ${logPath()}`);
    });

  q.command("list")
    .description("List jobs (most recent first)")
    .option("-s, --status <status>", "filter by status (pending|running|done|failed|canceled)")
    .option("-n, --limit <n>", "limit", "20")
    .option("--batch <name>", "filter by batch id")
    .option("--json", "JSON output")
    .action((opts: { status?: string; limit?: string; batch?: string; json?: boolean }) => {
      const jobs = listJobs({
        status: opts.status as JobStatus | undefined,
        limit: Number(opts.limit ?? 20),
        batch_id: opts.batch,
      });
      if (opts.json) { console.log(JSON.stringify(jobs, null, 2)); return; }
      if (!jobs.length) { console.log("(no jobs)"); return; }
      for (const j of jobs) {
        const what = jobOneLineWhat(j.kind, j.payload).slice(0, 60);
        const note = j.result?.note_id ? ` → ${j.result.note_id}` : "";
        const err = j.error ? `  err=${j.error.slice(0, 50).replace(/\s+/g, " ")}` : "";
        console.log(`${j.id}  ${j.status.padEnd(8)} ${j.kind.padEnd(6)} a=${j.attempt}/${j.max_attempts}  ${fmtAgo(j.created_at).padEnd(8)}  ${what}${note}${err}`);
      }
    });

  q.command("show <id>")
    .description("Print a single job's full detail")
    .action((id: string) => {
      const j = getJob(id);
      if (!j) { console.error(`job not found: ${id}`); process.exit(1); }
      console.log(JSON.stringify(j, null, 2));
    });

  q.command("retry [ids...]")
    .description("Retry specific jobs (may create new notes) or failures without a note ID")
    .option("--all-failed", "retry failures without an assigned note ID")
    .option("--batch <name>", "limit --all-failed to one batch")
    .option("--no-daemon", "don't auto-start worker")
    .option("--json", "JSON output")
    .action((ids: string[], opts: { allFailed?: boolean; batch?: string; daemon?: boolean; json?: boolean }) => {
      if (!!ids.length === !!opts.allFailed || (opts.batch !== undefined && !opts.allFailed)) {
        throw new Error("Pass job ids or --all-failed [--batch <name>].");
      }
      const n = requeueFailed(ids, opts.batch);
      const { daemon, pause } = startIfNeeded(opts.daemon !== false && n > 0);
      if (opts.json) return void console.log(JSON.stringify({ requeued: n, daemon, pause }));
      console.log(`Re-queued ${n} job(s).`);
      if (pause) console.log(`Queue paused (${pause.reason}). Run biji queue resume when ready.`);
      if (daemon) console.log(`Worker ${daemon.started ? "started" : "running"} (pid=${daemon.pid})`);
    });

  q.command("cancel <ids...>")
    .description("Cancel pending jobs (running ones are not interrupted)")
    .action((ids: string[]) => {
      let n = 0;
      for (const id of ids) if (cancelJob(id)) n++;
      console.log(`Canceled ${n}/${ids.length} pending job(s).`);
    });

  q.command("clear")
    .description("Remove finished jobs (default: only 'done'; --all wipes everything)")
    .option("--all", "DELETE every job including pending/running")
    .action((opts: { all?: boolean }) => {
      if (opts.all) {
        const n = clearAll();
        console.log(`Deleted ${n} job(s) (full wipe).`);
      } else {
        const n = clearDone();
        console.log(`Deleted ${n} done job(s).`);
      }
    });

  q.command("logs")
    .description("Print the worker log (use -f to follow)")
    .option("-f, --follow", "follow new lines")
    .option("-n, --lines <n>", "tail N lines", "50")
    .action((opts: { follow?: boolean; lines?: string }) => {
      const lp = logPath();
      if (!fs.existsSync(lp)) { console.log("(no log file yet)"); return; }
      const data = fs.readFileSync(lp, "utf-8");
      const lines = data.split("\n");
      const n = Number(opts.lines ?? 50);
      process.stdout.write(lines.slice(-n - 1).join("\n"));
      if (!opts.follow) {
        if (!data.endsWith("\n")) process.stdout.write("\n");
        return;
      }
      let size = fs.statSync(lp).size;
      const timer = setInterval(() => {
        try {
          const cur = fs.statSync(lp).size;
          if (cur > size) {
            const fd = fs.openSync(lp, "r");
            const buf = Buffer.alloc(cur - size);
            fs.readSync(fd, buf, 0, buf.length, size);
            fs.closeSync(fd);
            process.stdout.write(buf);
            size = cur;
          }
        } catch { /* ignore */ }
      }, 1000);
      process.on("SIGINT", () => { clearInterval(timer); process.exit(0); });
    });

  q.command("worker")
    .description("Run the worker in the foreground (debug). With --daemon, marks itself as the background worker.")
    .option("--daemon", "mark this process as the queue daemon (writes PID, clears on exit)")
    .option("--drain", "exit once in-flight jobs finish and no more jobs can be claimed")
    .action(async (opts: { daemon?: boolean; drain?: boolean }) => {
      if (opts.daemon && opts.drain) throw new Error("Use --drain only in the foreground.");
      if (opts.daemon) {
        writePid(process.pid);
        const cleanup = (): void => clearPid();
        process.on("exit", cleanup);
        process.on("SIGTERM", cleanup);
        process.on("SIGINT", cleanup);
      }
      await runWorker({ drain: opts.drain });
    });

  q.command("stop")
    .description("Stop the background worker (SIGTERM — finishes in-flight then exits)")
    .action(() => {
      const r = stopDaemon();
      if (!r.stopped) {
        console.log("No worker running.");
      } else {
        console.log(`Sent SIGTERM to worker pid=${r.pid}. (worker will exit after finishing in-flight jobs)`);
      }
    });
}
