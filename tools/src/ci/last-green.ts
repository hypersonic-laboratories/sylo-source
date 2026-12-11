import type { Git } from "../deploy/changes.ts";
import { MAX_RUNS_READ, type RunJob, type SuccessfulRun } from "../deploy/deploys.ts";

/** The workflow whose scheduled and hand-started runs on main are main's full check, and the job of it that stands for the whole. */
export const GATE_WORKFLOW = "gate.yml";
export const GATE_JOB = "checks";

/** The runner pool only main's code reaches (tools/ci/runner/job-started.sh refuses any other ref): a pull request's job never carries this label. */
export const MAIN_LABEL = "sylo-main";

/** The fast pool a pull request's jobs run on, in a fresh container per job that holds no secret. A full run's `checks` runs here too: the full
 * selection ran past the one `sylo-main` host's 90-minute limit and never finished. */
export const FAST_LABEL = "sylo-pr";

/**
 * The pools a full run's `checks` may have passed on and still certify a commit. The run is what is trusted, not the pool: only a run of its own
 * branch is read (GitHub is asked by the branch's name, pull requests excluded, and git confirms the commit is on it), so it is that branch's own
 * workflow at its commit. A production deploy and production's phone builds take the run of a push to `production` alone; a schedule or dispatch
 * of `main` certifies only an extension release. Only those two pools are accepted so a route to any other runner fails closed. A pool moved by
 * the repository variable SYLO_PR_RUNNER needs its label added here in the same change (docs/ops/ci.md). The `sylo-pr` checks job reads no
 * secret, and its ephemeral container holds none; the jobs that do hold one stay on `sylo-main`.
 */
export const TRUSTED_LABELS: readonly string[] = [MAIN_LABEL, FAST_LABEL];

/** The events whose runs are full runs of main: a pull request's run tests what changed, and says nothing of main. */
const FULL_EVENTS: readonly string[] = ["schedule", "workflow_dispatch"];

/** The one event of a full run of the production branch: gate.yml runs there on a push to it alone. */
const PRODUCTION_EVENT = "push";

/** The branches as the clone holds them. GitHub's run list is asked by name, which a tag of that name answers to as well, so git decides. */
export const MAIN_REF = "refs/remotes/origin/main";
export const PRODUCTION_REF = "refs/remotes/origin/production";

/** Where `lastGreen` reads the gate's successful runs on main and the repository's history. */
export interface LastGreenSources {
  readonly runs: () => Promise<readonly SuccessfulRun[]>;
  readonly jobsOf: (runId: number) => Promise<readonly RunJob[]>;
  readonly git: Git;
}

/** Whether a run's jobs show a full pass: its `checks` job, in its latest attempt, succeeded on one of the trusted pools (TRUSTED_LABELS). */
export function passedOnMain(jobs: readonly RunJob[]): boolean {
  const checks = jobs.filter((job) => job.name === GATE_JOB);
  const latest = Math.max(...checks.map((job) => job.attempt ?? 1));
  const last = checks.filter((job) => (job.attempt ?? 1) === latest);
  return last.length > 0 && last.every((job) => job.conclusion === "success" && (job.labels ?? []).some((label) => TRUSTED_LABELS.includes(label)));
}

/** The qualifying runs, newest first: a full run (of main: schedule or dispatch) whose `checks` job passed on a trusted pool. */
async function* qualifying(sources: Pick<LastGreenSources, "runs" | "jobsOf">, events: readonly string[] = FULL_EVENTS): AsyncGenerator<SuccessfulRun> {
  const newestFirst = (await sources.runs())
    .filter((run) => events.includes(run.event))
    .toSorted((a, b) => b.startedAt - a.startedAt || b.id - a.id)
    .slice(0, MAX_RUNS_READ);
  for (const run of newestFirst) {
    if (passedOnMain(await sources.jobsOf(run.id))) {
      yield run;
    }
  }
}

/** Whether `sha` is `head` or one of its ancestors. A commit the clone lacks is not. */
function isAncestor(git: Git, sha: string, head: string): boolean {
  try {
    git(["merge-base", "--is-ancestor", sha, head]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The newest full run of main that passed, at a commit that is `head` or its ancestor: what a migration hold, the red alarm's range and a promotion
 * compare with. A pull request's run, a run on any other pool and a commit that isn't an ancestor are ignored. Undefined when none is found among
 * the newest runs, or when GitHub can't be read: no certainty is never taken for some.
 */
export async function lastGreen(head: string, sources: LastGreenSources): Promise<{ readonly sha: string | undefined; readonly log: string }> {
  try {
    for await (const run of qualifying(sources)) {
      if (isAncestor(sources.git, run.headSha, head)) {
        return { sha: run.headSha, log: `main's last green full run is ${run.id} at ${run.headSha}.` };
      }
    }
  } catch (error) {
    return { sha: undefined, log: `::warning::main's full runs couldn't be read (${error instanceof Error ? error.message : String(error)}).` };
  }
  return { sha: undefined, log: `No full run of main that passed on ${TRUSTED_LABELS.join(" or ")} is at ${head} or before it.` };
}

/** Whether a qualifying run of `sources` is at exactly `sha`: the run, or undefined. */
async function runAt(sha: string, sources: Pick<LastGreenSources, "runs" | "jobsOf">, events: readonly string[]): Promise<SuccessfulRun | undefined> {
  for await (const run of qualifying(sources, events)) {
    if (run.headSha === sha) {
      return run;
    }
  }
  return undefined;
}

/**
 * Whether a full run of main passed at exactly `sha`, a commit of main: what a release by hand takes as proof that the commit was tested whole.
 * The commit must be main's own in the clone: the run list is asked for the name `main`, and a run started from a tag named `main` answers to it
 * too, with that tag's commit and that commit's workflow file.
 */
export async function certified(sha: string, sources: LastGreenSources): Promise<{ readonly ok: boolean; readonly log: string }> {
  if (!isAncestor(sources.git, sha, MAIN_REF)) {
    return { ok: false, log: `${sha} is not a commit of main (${MAIN_REF}), so no run certifies it.` };
  }
  try {
    const run = await runAt(sha, sources, FULL_EVENTS);
    if (run !== undefined) {
      return { ok: true, log: `${sha} passed a full run of main (${run.id}, ${run.event}) on a trusted pool (${TRUSTED_LABELS.join(" or ")}).` };
    }
  } catch (error) {
    return { ok: false, log: `main's full runs couldn't be read (${error instanceof Error ? error.message : String(error)}), so ${sha} isn't certified.` };
  }
  return {
    ok: false,
    log: `${sha} has no passed full run of main (schedule or workflow_dispatch of ${GATE_WORKFLOW} on ${TRUSTED_LABELS.join(" or ")}), so it isn't certified.`,
  };
}

/** Where `certifiedForProduction` reads: the gate's successful runs on the production branch, their jobs, and the clone. */
export interface ProductionSources extends Pick<LastGreenSources, "jobsOf" | "git"> {
  readonly productionRuns: () => Promise<readonly SuccessfulRun[]>;
}

/**
 * Whether a production deploy may take `sha`: the gate's run for the push to the production branch passed at exactly it, its `checks` on a trusted
 * pool, for a commit of that branch in the clone (gate.yml starts on a push to that branch and to no tag, and a tag named `production` on any other
 * commit is not on the branch). A full run of main at the commit does not count: only the push run holds production's store builds to their
 * contract (gate.yml, STORE_COMPAT_PRODUCTION), and every release is pushed to that branch before its tag.
 */
export async function certifiedForProduction(sha: string, sources: ProductionSources): Promise<{ readonly ok: boolean; readonly log: string }> {
  if (!isAncestor(sources.git, sha, PRODUCTION_REF)) {
    return { ok: false, log: `${sha} is not a commit of the production branch (${PRODUCTION_REF}), so no run certifies it for production.` };
  }
  try {
    const run = await runAt(sha, { runs: sources.productionRuns, jobsOf: sources.jobsOf }, [PRODUCTION_EVENT]);
    if (run !== undefined) {
      return { ok: true, log: `${sha} passed the production branch's full run (${run.id}, ${run.event}) on a trusted pool (${TRUSTED_LABELS.join(" or ")}).` };
    }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, log: `The production branch's runs couldn't be read (${why}), so ${sha} isn't certified.` };
  }
  return { ok: false, log: `${sha} has no passed run of ${GATE_WORKFLOW} for a push to the production branch, so it isn't certified for production.` };
}
