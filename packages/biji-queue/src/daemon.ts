import { spawn } from "child_process";
import * as fs from "fs";
import { logPath, pidPath } from "./paths.js";
import { getPause, withQueueLock } from "./store.js";

/** Used by the CLI and MCP. Submissions never implicitly resume a paused queue. */
export function startIfNeeded(requested: boolean) {
  const pause = getPause();
  return { pause, daemon: requested && !pause ? ensureDaemon() : null };
}

export interface AliveInfo {
  alive: boolean;
  pid?: number;
}

function readPid(): number | undefined {
  try {
    const pid = Number(fs.readFileSync(pidPath(), "utf-8").trim());
    return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

export function isWorkerAlive(): AliveInfo {
  const pid = readPid();
  if (pid === undefined) return { alive: false };
  try {
    process.kill(pid, 0);
    return { alive: true, pid };
  } catch {
    return { alive: false, pid };
  }
}

/** argv[1] inside a `bun build --compile` executable: /$bunfs/… (POSIX) or B:\~BUN\… (Windows). */
const BUN_EMBEDDED_SCRIPT = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/;

/**
 * How to re-invoke the running `biji` program with extra arguments. Under Node
 * that is `node [execArgv] <script> ...args`; in the compiled single-file
 * binary the executable itself is the program, so it's just `<exe> ...args`.
 */
export function selfCommand(args: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  if (!script || BUN_EMBEDDED_SCRIPT.test(script)) return { command: process.execPath, args };
  return { command: process.execPath, args: [...process.execArgv, script, ...args] };
}

/**
 * Ensure a background worker is running. If one isn't, spawn a detached
 * `biji queue worker --daemon` child and immediately unref so the parent can
 * exit.
 */
export function ensureDaemon(): { pid: number; started: boolean } {
  return withQueueLock(() => {
    const cur = isWorkerAlive();
    if (cur.alive && cur.pid !== undefined) return { pid: cur.pid, started: false };
    const cmd = selfCommand(["queue", "worker", "--daemon"]);
    const log = fs.openSync(logPath(), "a", 0o600);
    try {
      const child = spawn(cmd.command, cmd.args, {
        detached: true,
        stdio: ["ignore", log, log],
        env: process.env,
      });
      child.unref();
      if (child.pid === undefined) throw new Error("failed to spawn worker daemon");
      writePid(child.pid);
      return { pid: child.pid, started: true };
    } finally {
      fs.closeSync(log);
    }
  });
}

export function writePid(pid: number): void {
  const target = pidPath();
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, String(pid), { mode: 0o600 });
  fs.renameSync(tmp, target);
}

export function clearPid(owner = process.pid): void {
  if (readPid() === owner) {
    try { fs.unlinkSync(pidPath()); } catch { /* already removed */ }
  }
}

export function stopDaemon(): { stopped: boolean; pid?: number } {
  const cur = isWorkerAlive();
  if (!cur.alive || cur.pid === undefined) {
    if (cur.pid !== undefined) clearPid(cur.pid);
    return { stopped: false };
  }
  process.kill(cur.pid, "SIGTERM");
  return { stopped: true, pid: cur.pid };
}
