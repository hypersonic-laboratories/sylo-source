// Whether a pull request into dev from a `sync/` or `revert/` branch is exactly what its name says, so gate.yml may pass it without running tests: the
// merge of main back into dev carries only what the batch already tested, and a revert must not wait for a suite. The branch's name proves nothing: the
// commits are read, and anything that is not provably git's own merge or revert of commits dev and main already hold runs as any other pull request.
import { isForwardOnly } from "./revert.ts";

/** Git, injected: a command's output, trimmed, or undefined when git exited non-zero (a conflict, a missing commit, an older git). */
export type PassGit = (args: readonly string[]) => string | undefined;

export type PassKind = "sync" | "revert";

export interface PassVerdict {
  /** The kind that was verified, or undefined: the pull request then runs the tests an ordinary one into dev runs. */
  readonly pass: PassKind | undefined;
  readonly why: string;
}

export interface PassRefs {
  /** The pull request's head commit. */
  readonly head: string;
  /** The tips of the base branch and of main, as the checkout fetched them. */
  readonly dev: string;
  readonly main: string;
}

/** The most merge commits a sync may add, and how far back on dev's first-parent chain a revert's commit is looked for. */
export const SYNC_MERGES_AT_MOST = 20;
export const REVERT_LOOKBACK = 50;

const COMMIT = /^[0-9a-f]{40,64}$/;
const short = (sha: string): string => sha.slice(0, 9);
const refused = (why: string): PassVerdict => ({ pass: undefined, why });

const isAncestor = (git: PassGit, commit: string, of: string): boolean => git(["merge-base", "--is-ancestor", commit, of]) !== undefined;
const treeOf = (git: PassGit, commit: string): string | undefined => git(["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]);

/** The tree git writes for a merge with no conflict, or undefined: a conflict exits 1, and anything but one tree id is not an answer. */
function mergedTree(git: PassGit, args: readonly string[]): string | undefined {
  const tree = git(["merge-tree", "--write-tree", ...args]);
  return tree !== undefined && COMMIT.test(tree) ? tree : undefined;
}

/**
 * A sync is verified when every commit of the head that neither dev nor main holds is a merge commit of exactly two parents whose tree is the one git
 * itself writes by merging those parents with no conflict. Each parent is then on dev, on main, or such a merge itself, so the head's content is git's own
 * combination of commits both branches already hold: a hand-resolved conflict, an edit added to a merge or a commit of its own makes a tree or a
 * commit that fails this. A head that main already holds (a fast-forward of main) adds no commit and is verified too; a head dev holds is not a sync.
 */
export function verifySync(git: PassGit, refs: PassRefs): PassVerdict {
  if (isAncestor(git, refs.head, refs.dev)) {
    return refused(`${short(refs.head)} is already on dev, so it merges nothing of main`);
  }
  // Parents before children, so a merge is judged after the merges it stands on.
  const listed = git(["rev-list", "--topo-order", "--reverse", "--parents", refs.head, `^${refs.dev}`, `^${refs.main}`]);
  if (listed === undefined) {
    return refused("git could not list the head's commits beside dev and main");
  }
  const added = listed
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.trim().split(/\s+/));
  if (added.length > SYNC_MERGES_AT_MOST) {
    return refused(`${added.length} commits are on neither dev nor main, more than the ${SYNC_MERGES_AT_MOST} merges a sync is read for`);
  }
  for (const [commit = "", ...parents] of added) {
    const [first, second] = parents;
    if (parents.length !== 2 || first === undefined || second === undefined) {
      return refused(`${short(commit)} is on neither dev nor main and is not a merge of two parents`);
    }
    const tree = treeOf(git, commit);
    const merged = mergedTree(git, [first, second]);
    if (tree === undefined || merged === undefined || tree !== merged) {
      return refused(
        `${short(commit)} is not the tree git writes by merging ${short(first)} and ${short(second)} (a conflict, or a change added to the merge)`,
      );
    }
  }
  return {
    pass: "sync",
    why:
      added.length === 0
        ? `${short(refs.head)} is a commit of main`
        : `${added.length} merge commit(s) beside dev and main, each the tree git writes by merging its two parents`,
  };
}

/**
 * Whether `tree` is the revert `reverted` with nothing else changed but migration files put back as `parent` has them, which the automatic revert does
 * for each migration the reverted commit added (revert.ts): every path that differs is a forward-only migration that `reverted` lacks and `tree` holds
 * byte for byte as `parent` does.
 */
function keepsOnlyMigrations(git: PassGit, reverted: string, tree: string, parent: string): boolean {
  const differs = git(["diff", "--no-renames", "--name-status", reverted, tree]);
  if (differs === undefined || differs === "") {
    return false;
  }
  return differs.split("\n").every((line) => {
    const [status, path, ...rest] = line.split("\t");
    if (status !== "A" || path === undefined || rest.length > 0 || !isForwardOnly(path)) {
      return false;
    }
    const kept = git(["rev-parse", "--verify", "--quiet", `${tree}:${path}`]);
    return kept !== undefined && kept === git(["rev-parse", "--verify", "--quiet", `${parent}:${path}`]);
  });
}

/**
 * A revert is verified when all of this holds, read on the last REVERT_LOOKBACK commits of dev's own first-parent chain, counted from dev's tip (the
 * commits that landed on dev itself, never the main-side commits a sync brought in): the head is one commit whose one parent is among them; and the head's
 * tree is the one git writes by reverting, on that parent, one single-parent commit among them that is the parent or older (the three-way merge of the
 * parent and the reverted commit's parent, with the reverted commit as the base, with no conflict). So neither the branch's base nor the reverted commit
 * is older than dev's last REVERT_LOOKBACK. That tree may also keep, as the parent has them, the migration files the reverted commit added (the
 * automatic revert never deletes one a deploy applied). The commit message is not read: the tree alone decides.
 */
export function verifyRevert(git: PassGit, refs: PassRefs): PassVerdict {
  const parents = git(["rev-list", "--parents", "-n", "1", refs.head])?.split(/\s+/).slice(1);
  if (parents === undefined) {
    return refused(`git could not read ${short(refs.head)}`);
  }
  const [parent] = parents;
  if (parents.length !== 1 || parent === undefined) {
    return refused(`${short(refs.head)} has ${parents.length} parents, and a revert is one commit with one`);
  }
  const tree = treeOf(git, refs.head);
  const listed = git(["rev-list", "--first-parent", "--parents", "-n", String(REVERT_LOOKBACK), refs.dev]);
  if (tree === undefined || listed === undefined) {
    return refused("git could not read the head's tree or dev's recent commits");
  }
  // Newest first: dev's tip, then each commit's first parent.
  const recent = listed
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([commit]) => commit !== undefined && commit !== "");
  const at = recent.findIndex(([commit]) => commit === parent);
  if (at === -1) {
    return refused(`${short(refs.head)}'s parent ${short(parent)} is not one of the last ${REVERT_LOOKBACK} commits on dev's first-parent chain`);
  }
  for (const [commit = "", before, ...more] of recent.slice(at)) {
    // A merge commit's revert needs a chosen side, and a root commit has nothing to go back to: neither is looked for.
    if (before === undefined || more.length > 0) {
      continue;
    }
    const reverted = mergedTree(git, [`--merge-base=${commit}`, parent, before]);
    if (reverted === tree) {
      return { pass: "revert", why: `${short(refs.head)} is git's revert of ${short(commit)} on ${short(parent)}, both among dev's last ${REVERT_LOOKBACK}` };
    }
    if (reverted !== undefined && keepsOnlyMigrations(git, reverted, tree, parent)) {
      return {
        pass: "revert",
        why: `${short(refs.head)} is git's revert of ${short(commit)} on ${short(parent)}, both among dev's last ${REVERT_LOOKBACK}, keeping the migrations it added`,
      };
    }
  }
  return refused(
    `${short(refs.head)} is not git's revert of a single-parent commit that is ${short(parent)} or before it among the last ${REVERT_LOOKBACK} on dev's first-parent chain`,
  );
}

/** The branch prefixes whose pull requests into dev gate.yml reads here; any other branch is never asked about. */
export const PASS_PREFIXES: Readonly<Record<string, PassKind>> = { "sync/": "sync", "revert/": "revert" };

/** The verdict for a pull request into dev from `branch`. Nothing passes on a name, an unreadable ref or a failed git command. */
export function pipelinePass(git: PassGit, branch: string, refs: PassRefs): PassVerdict {
  const kind = Object.entries(PASS_PREFIXES).find(([prefix]) => branch.startsWith(prefix))?.[1];
  if (kind === undefined) {
    return refused(`${branch} is not a sync/ or revert/ branch`);
  }
  for (const [name, sha] of Object.entries(refs)) {
    if (!COMMIT.test(sha)) {
      return refused(`${name} is not a commit id`);
    }
  }
  return kind === "sync" ? verifySync(git, refs) : verifyRevert(git, refs);
}

/** `pass=` for $GITHUB_OUTPUT: `sync`, `revert`, or empty when the pull request runs its tests. */
export const passOutput = (verdict: PassVerdict): string => `pass=${verdict.pass ?? ""}`;
