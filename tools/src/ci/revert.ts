// The staged change of an automatic revert, shared by dev's (dev-red.ts) and main's (main-red.ts), and the files a revert leaves as they are: a
// migration the reverted commit added was applied by the deploy within a minute of its merge, and the backend refuses to start on a database holding a
// migration its build lacks (`migrate.unknown_version`), so a revert that deleted it would break every deploy after it.

/** The directories of migrations a deploy applies once and never takes back: the backend's, which apps/api/src/run.ts applies before it serves. */
export const FORWARD_ONLY_DIRS: readonly string[] = ["apps/api/migrations/"];

export const isForwardOnly = (path: string): boolean => FORWARD_ONLY_DIRS.some((dir) => path.startsWith(dir));

const short = (sha: string): string => sha.slice(0, 9);

/** Git in the revert's clone: a command's stdout, or a throw when it exits non-zero. */
export type RevertGit = (...args: string[]) => Promise<string>;

/**
 * Stages the revert of `sha` on the checked-out branch (`onto` names it in errors), then puts back, as the branch has it, each migration file the revert
 * would delete: one the reverted commit added. A migration it changed or deleted is reverted like any other file, since the database checked the earlier
 * text. Returns the paths kept. Throws when the revert does not apply cleanly, and when only kept files were left to revert.
 */
export async function stageRevert(run: RevertGit, sha: string, onto: string): Promise<string[]> {
  try {
    await run("revert", "--no-commit", sha);
  } catch (error) {
    await run("revert", "--abort").catch(() => undefined);
    throw new Error(`the revert of ${short(sha)} does not apply cleanly to ${onto}: ${(error as Error).message}`, { cause: error });
  }
  const removed = await run("diff", "--cached", "--no-renames", "--diff-filter=D", "--name-only", "-z", "HEAD", "--", ...FORWARD_ONLY_DIRS);
  const kept = removed.split("\0").filter((path) => path !== "");
  if (kept.length > 0) {
    await run("checkout", "HEAD", "--", ...kept);
  }
  if ((await run("diff", "--cached", "--name-only", "HEAD")).trim() === "") {
    await run("revert", "--abort").catch(() => undefined);
    throw new Error(`the revert of ${short(sha)} would only delete migrations ${onto} already applied, which a revert keeps: nothing is left to revert`);
  }
  return kept;
}

/** The commit message's line naming the kept migrations, or nothing when none was kept. */
export const keptLine = (kept: readonly string[]): string[] =>
  kept.length === 0 ? [] : ["", `Kept as they are, as migrations the deploy already applied: ${kept.join(", ")}`];

/** The revert pull request's paragraph naming the kept migrations and why, or nothing when none was kept. */
export function keptParagraph(kept: readonly string[], branch: string): string[] {
  if (kept.length === 0) {
    return [];
  }
  return [
    "",
    `Kept as ${branch} has them: ${kept.map((path) => `\`${path}\``).join(", ")}. The reverted commit added these migrations, and the deploy applied them within a minute of its merge; the backend refuses to start on a database holding a migration its build lacks (\`migrate.unknown_version\`), so a revert never deletes one. The database keeps the schema either way, so the code reverted here runs on it whether the files stay or go. To undo the schema itself, add a new migration that does.`,
  ];
}
