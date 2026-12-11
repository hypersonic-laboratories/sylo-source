import { execFileSync } from "node:child_process";

// What the copy-out and the push both ask git, kept apart from both so the push script loads Node's own modules alone: it runs in the job that
// holds the copy's deploy key, where nothing is installed (publish.ts; docs/ops/ci.md, "The public copy's repository").

// Uncommitted changes to tracked files would go into the copy without ever being reviewed here.
export function uncommitted(repoRoot: string): string[] {
  return execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: repoRoot, encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "");
}

/**
 * The copy's own git reads nothing of this machine's: no GIT_ variable (an author, a directory) and no global or system config (a signing key, a
 * hook path, a template, line-ending rewrites). Git for Windows reads `/dev/null` as an empty file too, where it refuses Node's `\\.\nul`.
 */
export function copyGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_"))),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}
