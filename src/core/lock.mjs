import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "./classify.mjs";
import { ensureDir, nowJst } from "./html.mjs";

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export class LockError extends Error {
  constructor(holder) {
    super(`Chromium profile locked by PID ${holder?.pid} (${holder?.mode})`);
    this.code = "profile_locked";
    this.exitCode = EXIT_CODES.profile_locked;
    this.holder = holder;
  }
}

/**
 * Acquire an exclusive PID-verified lockfile so cron and interactive login never collide
 * on the same Chromium persistent userDataDir.
 */
export function acquireLock(lockPath, mode = "scrape") {
  ensureDir(path.dirname(lockPath));
  if (fs.existsSync(lockPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (isProcessAlive(existing?.pid)) {
        throw new LockError(existing);
      }
      fs.unlinkSync(lockPath);
    } catch (err) {
      if (err instanceof LockError) throw err;
      try {
        fs.unlinkSync(lockPath);
      } catch {
        /* ignore stale corrupt lock */
      }
    }
  }

  const payload = { pid: process.pid, mode, started_at: nowJst() };
  fs.writeFileSync(lockPath, JSON.stringify(payload, null, 2) + "\n", { flag: "wx" });

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      const current = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (current?.pid === process.pid) fs.unlinkSync(lockPath);
    } catch {
      /* already removed */
    }
  };

  process.once("exit", release);
  return release;
}
