/**
 * The CI flake of 2026-11-09 (ENOTEMPTY, "Directory not empty: /tmp/headless-chrome-XXXX", from measureLive): ui/headlessChrome.ts removed the throwaway
 * profile while Chrome's helper processes were still writing into it, because scripts/live-dump.mjs ended only the main process. A stand-in for Chrome here
 * starts such a helper (a loop that keeps writing into the profile) and lets live-dump give up; the helper must be gone, and the folder with it, when
 * measureLive returns. And clearing a scratch folder never throws.
 */
import { describe, expect, it } from "vitest";

import { measureLive, node, removeDir } from "./headlessChrome.ts";

const fs = node.getBuiltinModule("node:fs") as {
  chmodSync(path: string, mode: number): void;
  existsSync(path: string): boolean;
  mkdirSync(path: string, options: { recursive: boolean }): void;
  mkdtempSync(prefix: string): string;
  readFileSync(path: string, encoding: "utf8"): string;
  rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
  writeFileSync(path: string, data: string, options?: { mode: number }): void;
};
const os = node.getBuiltinModule("node:os") as { tmpdir(): string };
const childProcess = node.getBuiltinModule("node:child_process") as {
  spawnSync(command: string, args: string[], options: { encoding: "utf8" }): { stdout: string };
};
const scratch = () => fs.mkdtempSync(`${os.tmpdir()}/headless-chrome-test-`);

/** A process that has exited but is not yet collected by its parent (a zombie) is gone for this purpose. */
const running = (pid: string) => {
  const stat = childProcess.spawnSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" }).stdout.trim();
  return stat !== "" && !stat.startsWith("Z");
};

describe("headless Chrome's throwaway profile", () => {
  it("ends Chrome's whole process tree before the profile is removed", { timeout: 30_000 }, () => {
    const home = scratch();
    try {
      const fake = `${home}/chrome`;
      const pidFile = `${home}/helper.pid`;
      fs.writeFileSync(
        fake,
        [
          "#!/bin/sh",
          'for a in "$@"; do case "$a" in --user-data-dir=*) P=$(echo "$a" | cut -d= -f2-);; esac; done',
          'mkdir -p "$P"',
          // the helper: keeps writing into the profile, as Chrome's renderer and GPU processes do while it exits
          '( while :; do : > "$P/f$RANDOM"; done ) &',
          'echo $! > "$HELPER_PID_FILE"',
          'echo "DevTools listening on ws://127.0.0.1:1/none" >&2',
          "sleep 60",
        ].join("\n"),
        { mode: 0o755 },
      );
      node.env.HELPER_PID_FILE = pidFile;
      expect(measureLive(fake, "<!doctype html><pre id=out></pre>", 1_000)).toBeNull();
      const helper = fs.readFileSync(pidFile, "utf8").trim();
      expect(helper).toMatch(/^\d+$/u);
      expect(running(helper)).toBe(false);
    } finally {
      node.env.HELPER_PID_FILE = undefined;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("never throws when a scratch folder will not go", { timeout: 15_000 }, () => {
    const home = scratch();
    try {
      const stuck = `${home}/profile/locked`;
      fs.mkdirSync(stuck, { recursive: true });
      fs.writeFileSync(`${stuck}/file`, "x");
      fs.chmodSync(stuck, 0o555);
      expect(() => removeDir(`${home}/profile`)).not.toThrow();
    } finally {
      fs.chmodSync(`${home}/profile/locked`, 0o755);
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
