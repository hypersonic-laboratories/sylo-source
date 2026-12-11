import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangedFile, GitAnswers } from "./change.ts";
import { trackedFiles } from "./copy-out.ts";

// What the change check asks git: where the change starts, which paths it touches, and what they held there.

const MAX_BUFFER = 1024 * 1024 * 1024;

// Under a git hook these name the checkout the hook runs for; without them git works on the repository the command is run in.
const ELSEWHERE: readonly string[] = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_PREFIX"];

export function gitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !ELSEWHERE.includes(name)));
}

function git(repoRoot: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", args, { cwd: repoRoot, env: gitEnv(), encoding: "utf8", maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

export function gitAnswers(repoRoot: string): GitAnswers {
  const commit = (rev: string) => git(repoRoot, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]) || undefined;
  return {
    head: commit("HEAD") ?? "",
    mergeBase: git(repoRoot, ["merge-base", "HEAD", "origin/dev"]) || undefined,
    firstParent: commit("HEAD^1"),
    secondParent: commit("HEAD^2") !== undefined,
  };
}

// Against the working tree, so staged and unstaged edits count; untracked files are neither tracked nor published.
export function touchedPaths(repoRoot: string, base: string): string[] {
  const options = { cwd: repoRoot, env: gitEnv(), encoding: "utf8", maxBuffer: MAX_BUFFER } as const;
  const out = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, "--"], options);
  return out.split("\0").filter((path) => path !== "");
}

// Every path's blob at `base` from one `git cat-file --batch`; a path missing there, or not a file, is left out. Its input is one name a line, so a
// path holding a line break can't be asked for and is left out too (`changedFiles` judges such a path on neither side).
export function blobsAt(repoRoot: string, base: string, paths: readonly string[]): Map<string, Uint8Array> {
  const asked = paths.filter((path) => !path.includes("\n"));
  const blobs = new Map<string, Uint8Array>();
  if (asked.length === 0) {
    return blobs;
  }
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: repoRoot,
    env: gitEnv(),
    input: asked.map((path) => `${base}:${path}\n`).join(""),
    maxBuffer: MAX_BUFFER,
  });
  let at = 0;
  for (const path of asked) {
    const end = out.indexOf(0x0a, at);
    const header = out.subarray(at, end).toString("utf8");
    at = end + 1;
    // `<sha> <type> <size>` and the content with a line break after it, or `<name> missing` (or `ambiguous`) with nothing after.
    if (header.endsWith(" missing") || header.endsWith(" ambiguous")) {
      continue;
    }
    const fields = header.split(" ");
    const size = Number(fields[2]);
    if (fields[1] === "blob") {
      blobs.set(path, out.subarray(at, at + size));
    }
    at += size + 1;
  }
  return blobs;
}

// A file now: undefined where it is gone; a symlink or anything else that isn't a file has no text to judge, on either side.
function readNow(repoRoot: string, path: string): Uint8Array | undefined | "skip" {
  const stat = lstatSync(join(repoRoot, path), { throwIfNoEntry: false });
  if (stat === undefined) {
    return undefined;
  }
  return stat.isFile() ? readFileSync(join(repoRoot, path)) : "skip";
}

// With no base, every tracked file is judged against nothing.
export function changedFiles(repoRoot: string, base: string | undefined): ChangedFile[] {
  // A path holding a line break can't be read at the base, so it is judged on neither side: judged as new, all it already held would count.
  const paths = base === undefined ? trackedFiles(repoRoot) : touchedPaths(repoRoot, base).filter((path) => !path.includes("\n"));
  const blobs = base === undefined ? new Map<string, Uint8Array>() : blobsAt(repoRoot, base, paths);
  return paths.flatMap((path) => {
    const head = readNow(repoRoot, path);
    return head === "skip" ? [] : [{ path, base: blobs.get(path), head }];
  });
}
