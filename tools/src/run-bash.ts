import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";

// Runs a bash script from a pnpm script on any platform. On Windows pnpm runs scripts through cmd.exe, whose `bash` can be WSL's, which can't
// reach a Windows checkout, so there the script runs in the bash that Git for Windows ships.

/** Git for Windows' bash launcher, `<install>/bin/bash.exe`, found a few folders above `git --exec-path` (`<install>/mingw64/libexec/git-core`). */
export function findGitBash(gitExecPath: string, exists: (path: string) => boolean = existsSync): string | undefined {
  let dir = gitExecPath;
  for (let depth = 0; depth < 5; depth += 1) {
    const bash = win32.join(dir, "bin", "bash.exe");
    if (exists(bash)) {
      return bash;
    }
    const parent = win32.dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
  return undefined;
}

/** The bash to run scripts with: Git's on Windows, never another `bash` on PATH; elsewhere the one on PATH. */
export function bashFor(platform: NodeJS.Platform, gitExecPath: () => string, exists: (path: string) => boolean = existsSync): string | undefined {
  return platform === "win32" ? findGitBash(gitExecPath(), exists) : "bash";
}

function main(args: readonly string[]): number {
  const [script, ...rest] = args;
  if (script === undefined) {
    console.error("usage: node tools/src/run-bash.ts <script> [arguments...]");
    return 2;
  }
  const bash = bashFor(process.platform, () => execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim());
  if (bash === undefined) {
    console.error("run-bash: no bash.exe above `git --exec-path`. Install Git for Windows, or run the script from Git Bash.");
    return 1;
  }
  const result = spawnSync(bash, [script, ...rest], { stdio: "inherit" });
  if (result.error !== undefined) {
    console.error(`run-bash: could not start ${bash}: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
