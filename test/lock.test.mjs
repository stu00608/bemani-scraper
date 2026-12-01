import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LockError, acquireLock } from "../src/core/lock.mjs";

test("acquireLock cleans stale PID locks and rejects active locks", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-lock-"));
  const lockPath = path.join(tmpDir, ".scrape.lock");

  // Write a stale lock using an impossible PID
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, mode: "scrape" }));

  const release = acquireLock(lockPath, "scrape");
  const active = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  assert.equal(active.pid, process.pid);

  // Attempting to acquire while held by current PID must throw LockError
  assert.throws(() => acquireLock(lockPath, "login"), LockError);

  release();
  assert.equal(fs.existsSync(lockPath), false);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
