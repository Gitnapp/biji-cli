import type { Command } from "commander";
import { backupLibrary, type BackupOptions } from "@gitnapp/biji-client";

export function registerBackupCommand(program: Command) {
  program
    .command("backup")
    .alias("sync")
    .description("One-way backup. Reuse verified revisions, never delete originals or old local copies")
    .requiredOption("--out <dir>", "destination directory, bound to one scope")
    .option("--topic <alias>", "recursive knowledge base backup (default personal notes, or resume the existing scope)")
    .option("--no-attachments", "omit media attached to notes")
    .option("--no-originals", "omit separate original text and transcripts")
    .option("--dry-run", "scan remote metadata and local integrity only")
    .option("--limit <n>", "limit the number of entries, partial scans do not replace the full manifest", Number)
    .option("--json", "per-item results and completion state")
    .action(async (opts: BackupOptions & { json?: boolean }) => {
      const report = await backupLibrary(opts);
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(report.scope, report.dry_run ? "preview" : report.complete ? "complete" : "incomplete");
        console.log(JSON.stringify(report.counts));
        for (const r of report.items) if (r.error || report.dry_run) console.log(r.id, r.status, r.error ?? r.path);
        if (report.absent)
          console.log(report.absent + " previously backed up items absent remotely. Local copies retained.");
      }
      if (report.counts.failed || report.counts.deferred) process.exitCode = 1;
    });
}
