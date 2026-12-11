// Vitest global setup shared by every project whose tests make temporary folders. A test that calls `mkdtemp(join(tmpdir(), ...))`
// and never removes the folder used to leave it in the machine's temporary folder for good (the vault-real store tests alone left
// 50 MB a test). This points the run's temporary folder at one folder of its own, which the teardown removes whole, so nothing a
// test makes outlives the run. Test workers and the processes tests start inherit `TMPDIR` (`TEMP` and `TMP` on Windows), so
// `os.tmpdir()` answers with it everywhere. The guard test (`global-setup.test.ts`) fails when a project with such tests lacks this.
import { mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Names the run's folder `sy-` plus six characters, short on purpose: a Unix socket path in a test's folder is limited to ~100 bytes.
const PREFIX = "sy-";

// Several projects of one run each name this file: the first makes the folder, the rest share it, and only the first removes it.
const MARK = "SYLO_TEST_TMP_RUN";

export async function setup(): Promise<() => Promise<void>> {
  if (process.env[MARK] !== undefined) {
    return async () => undefined;
  }
  const parent = tmpdir();
  const run = mkdtempSync(join(realpathSync(parent), PREFIX));
  const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
  process.env.TMPDIR = run;
  process.env.TEMP = run;
  process.env.TMP = run;
  process.env[MARK] = run;
  return async () => {
    delete process.env[MARK];
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    // A server or browser a test left running can still be writing as the folder goes: rm retries, and a folder still held after that
    // stays rather than failing a run whose tests passed.
    await rm(run, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 }).catch((error: unknown) => {
      process.stderr.write(`test temporary folder: couldn't delete it (${error instanceof Error ? error.name : "error"}); it stays in the temporary folder\n`);
    });
  };
}
