// The signer's two clones, as data: a fetch of `main` that runs nothing the repository brings (no hook, no filter, no submodule), the history questions the publish check asks, and
// the commit a checkout is at. The clones are the signer's own; nothing is ever built, imported or run from them.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { History } from "./publish.ts";

const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=never", "-c", "protocol.ext.allow=never", "-c", "core.fsmonitor=false"] as const;

/** The environment of a git call: nothing of the service's own but the path, and the monorepo's read-only deploy key when the unit holds one (the public repository needs none). */
function environment(dir: string): Record<string, string> {
  // biome-ignore lint/style/noProcessEnv: the unit's private credentials directory and the path, the only two things git is given.
  const { CREDENTIALS_DIRECTORY: credentials, PATH: path } = process.env;
  const key = credentials === undefined ? undefined : `${credentials}/monorepo-deploy-key`;
  return {
    PATH: path ?? "/usr/bin:/bin",
    HOME: dir,
    GIT_TERMINAL_PROMPT: "0",
    ...(key === undefined || !existsSync(key)
      ? {}
      : { GIT_SSH_COMMAND: `ssh -i ${key} -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/etc/hub-signer/known_hosts` }),
  };
}

export const git = (dir: string, ...args: string[]): string =>
  execFileSync("git", [...SAFE, "-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 26, env: environment(dir) }).trim();

/** Fetches `main` of the clone's origin and puts the working tree exactly on it; returns the commit. */
export function refresh(dir: string): string {
  git(dir, "fetch", "--quiet", "--no-tags", "--prune", "origin", "+refs/heads/main:refs/remotes/origin/main");
  git(dir, "checkout", "--quiet", "--detach", "--force", "refs/remotes/origin/main");
  git(dir, "clean", "--quiet", "-ffdx");
  return git(dir, "rev-parse", "HEAD");
}

/** The commit `main` is at on the remote now, without fetching it. */
export function remoteMain(dir: string): string {
  return git(dir, "ls-remote", "origin", "refs/heads/main").split(/\s/u)[0] ?? "";
}

/** The history of the community clone, along `main`'s first parent: a squash or a merge is the commit a pull request made. */
export function historyOf(dir: string): History {
  const log = (...args: string[]) =>
    git(dir, "log", "--first-parent", "--reverse", "--format=%H", ...args)
      .split("\n")
      .filter((each) => /^[0-9a-f]{40}$/u.test(each));
  return {
    introducedBy: (path) => log("--diff-filter=A", "--", path)[0],
    firstVersionBy: (entryPath) => log("--diff-filter=A", "--", `:(glob)${entryPath}/v*/**`)[0],
    changedAfter: (sha, path, ignore) => log(`${sha}..HEAD`, "--", path, ...ignore.map((each) => `:(exclude,glob)${each}`)),
    withdrawalCommits: () => log("--", "community/withdrawn.json"),
    withdrawnAt(sha) {
      try {
        return execFileSync("git", [...SAFE, "-C", dir, "show", `${sha}:community/withdrawn.json`], { maxBuffer: 1 << 24, env: environment(dir) });
      } catch {
        return undefined;
      }
    },
  };
}
