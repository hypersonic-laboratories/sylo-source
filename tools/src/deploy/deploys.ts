import type { GitHubApi } from "./github.ts";

const PAGE_SIZE = 100;
const MAX_JOB_PAGES = 10;
/** How many earlier runs' jobs are read at most. A job whose deploy isn't among them deploys again: a needless deploy, never a missed one. */
export const MAX_RUNS_READ = 50;

/** How many runs' jobs are asked for at once: a job lookup is half a second, and the deploy job waits for fifty of them one by one. */
export const JOBS_AT_ONCE = 8;

const COMMIT = /^[0-9a-f]{40}$/;

/**
 * A run of the workflow. `headSha` is the commit the run deployed, not the one the run was started on: a nightly or a manual promotion runs
 * deploy.yml at main's tip but deploys another commit, which its `run-name` carries ("staging <sha>"). `startedAt` is when its latest attempt
 * started, so re-running an old run makes it the newest.
 */
export interface WorkflowRun {
  readonly id: number;
  readonly headSha: string;
  readonly startedAt: number;
}

/** The commit a deploy.yml run's `run-name` ("<target> <sha>") says it deploys. */
const DEPLOYED = /^(?:staging|production) ([0-9a-f]{40})$/;

/** A job of a run, from any of its attempts (the first when `attempt` is absent); `completedAt` is undefined until it ends. */
export interface RunJob {
  readonly name: string;
  readonly conclusion: string | undefined;
  readonly completedAt: number | undefined;
  readonly attempt?: number;
  /** The labels the job asked its runner for (`runs-on`): which pool ran it. */
  readonly labels?: readonly string[];
  /** Whether a step that deploys ("Deploy ...", which every deploy job has) ran: what the job deploys may be live, which a job a later push's
   * check stopped before it, or one replaced while it waited, never put live. */
  readonly deploying?: boolean;
}

/**
 * The longest a run can take from its start to its last job's end: a deploy waits for the one in front of it, and every job has a timeout
 * (ci's longest 45 minutes, a deploy's 45). A deploy that ended later than this after a run started was made after everything that run did.
 */
export const MAX_RUN_MS = 4 * 60 * 60 * 1000;

/**
 * A job's last successful deploy: the commit its run deployed, the run, and when the job ended. `doubt` says why what it held may not be what is
 * live: a later deploy of the job failed, timed out or was cancelled once its deploy step ran (it may have put its commit live before it did, such
 * as a health check that failed after Wrangler activated it; a job a later push's check stopped before it did not), or the deploy of an earlier run is still going and will. A revert of that commit would
 * then differ from the success in nothing.
 */
export interface Deploy {
  readonly sha: string;
  readonly runId: number;
  readonly completedAt: number;
  readonly doubt: string | undefined;
}

const RETRIES = 4;
const RETRY_MS = 1_000;

/** GitHub answers a 5xx now and then (a 502 on an old run's jobs ended a deploy): retry those and network errors with a growing pause, nothing else. */
async function getJson(
  api: GitHubApi,
  path: string,
  what: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let response: Response | undefined;
    try {
      response = await api.fetch(`${api.baseUrl}/repos/${api.repository}/${path}`, {
        headers: { authorization: `Bearer ${api.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (attempt >= RETRIES) {
        throw error;
      }
    }
    if (response !== undefined && response.status === 200) {
      return await response.json();
    }
    if (response !== undefined && (response.status < 500 || attempt >= RETRIES)) {
      throw new Error(`${what} failed with HTTP ${response.status}`);
    }
    await sleep(RETRY_MS * 2 ** attempt);
  }
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && name in value ? (value as Record<string, unknown>)[name] : undefined;
}

function list(body: unknown, name: string, what: string): unknown[] {
  const items = field(body, name);
  if (!Array.isArray(items)) {
    throw new Error(`${what} returned no ${name} list`);
  }
  return items;
}

function time(value: unknown, what: string): number {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(parsed)) {
    throw new Error(`${what} has no readable time`);
  }
  return parsed;
}

function workflowRun(value: unknown, deployRun = true): WorkflowRun {
  const id = field(value, "id");
  const headSha = field(value, "head_sha");
  if (typeof id !== "number" || !Number.isSafeInteger(id) || typeof headSha !== "string" || !COMMIT.test(headSha)) {
    throw new Error("a listed run has no id or commit");
  }
  // Only deploy.yml's run-name names a deployed commit; another workflow's title is a commit message, which says nothing of the kind.
  const title = field(value, "display_title");
  const [, deployed] = (deployRun && typeof title === "string" ? title.match(DEPLOYED) : null) ?? [];
  return { id, headSha: deployed ?? headSha, startedAt: time(field(value, "run_started_at"), `run ${id}`) };
}

function runJob(value: unknown): RunJob {
  const name = field(value, "name");
  const conclusion = field(value, "conclusion");
  const completedAt = field(value, "completed_at");
  if (typeof name !== "string" || (conclusion !== null && typeof conclusion !== "string")) {
    throw new Error("a listed job has no name or conclusion");
  }
  const attempt = field(value, "run_attempt");
  const labels = field(value, "labels");
  const steps = field(value, "steps");
  const deploying =
    Array.isArray(steps) &&
    steps.some((step) => {
      const named = field(step, "name");
      const result = field(step, "conclusion");
      return typeof named === "string" && named.startsWith("Deploy ") && typeof result === "string" && result !== "skipped";
    });
  return {
    name,
    conclusion: conclusion ?? undefined,
    completedAt: completedAt === null ? undefined : time(completedAt, `job ${name}`),
    ...(typeof attempt === "number" && Number.isSafeInteger(attempt) ? { attempt } : {}),
    ...(Array.isArray(labels) ? { labels: labels.filter((label): label is string => typeof label === "string") } : {}),
    ...(deploying ? { deploying } : {}),
  };
}

/**
 * The runs of `workflow` (its file name) on `branch`, whatever started them, the newest hundred, those still running among them: a deploy in a
 * run still going is a deploy to compare with.
 */
export async function listRuns(api: GitHubApi, workflow: string, branch: string): Promise<WorkflowRun[]> {
  const query = new URLSearchParams({ branch, exclude_pull_requests: "true", per_page: String(PAGE_SIZE) });
  const what = `listing the runs of ${workflow} on ${branch}`;
  const body = await getJson(api, `actions/workflows/${encodeURIComponent(workflow)}/runs?${query}`, what);
  return list(body, "workflow_runs", what).map((value) => workflowRun(value));
}

/** Every job of the run, from every attempt, so a deploy an earlier attempt made still counts after a partial re-run. */
export async function listRunJobs(api: GitHubApi, runId: number): Promise<RunJob[]> {
  const jobs: RunJob[] = [];
  for (let page = 1; page <= MAX_JOB_PAGES; page++) {
    const what = `listing the jobs of run ${runId}`;
    const body = await getJson(api, `actions/runs/${runId}/jobs?filter=all&per_page=${PAGE_SIZE}&page=${page}`, what);
    const listed = list(body, "jobs", what);
    jobs.push(...listed.map(runJob));
    if (listed.length < PAGE_SIZE) {
      return jobs;
    }
  }
  throw new Error(`run ${runId} has more than ${MAX_JOB_PAGES * PAGE_SIZE} jobs`);
}

/**
 * Each of `jobs`' last successful deploy among `runs`, leaving out the run asking (`currentRunId`). A job that succeeded counts whatever the
 * rest of its run did; one skipped, failed, cancelled or never started (a pending job a newer push replaced) doesn't, though a failure after the
 * last success, and a deploy of an earlier run still going, are noted (`doubt`). Absent when none is found.
 * The newest by when the job ended wins, so it is the one that is live, whichever run started first.
 */
export async function lastDeploys(
  runs: readonly WorkflowRun[],
  jobsOf: (runId: number) => Promise<readonly RunJob[]>,
  jobs: readonly string[],
  currentRunId: number,
): Promise<ReadonlyMap<string, Deploy>> {
  const seen: Seen = { succeeded: new Map(), failedAt: new Map(), going: new Set() };
  const newestFirst = runs.filter((run) => run.id !== currentRunId).toSorted((a, b) => b.startedAt - a.startedAt || b.id - a.id);
  // The jobs of the next few runs are asked for ahead, in the order they are read: reading stops when a deploy settles the rest, and those asked
  // for beyond it are the only waste.
  const asked = new Map<number, Promise<readonly RunJob[]>>();
  const jobsAt = (index: number): Promise<readonly RunJob[]> => {
    for (const run of newestFirst.slice(index, Math.min(index + JOBS_AT_ONCE, MAX_RUNS_READ))) {
      if (!asked.has(run.id)) {
        // A lookup that fails is the failure of the read that awaits it, never an unhandled rejection of one nobody reached.
        const lookup = jobsOf(run.id);
        lookup.catch(() => undefined);
        asked.set(run.id, lookup);
      }
    }
    return asked.get(newestFirst[index]?.id ?? 0) ?? Promise.resolve([]);
  };
  for (const [index, run] of newestFirst.entries()) {
    // Runs overlap, so a run that started before a deploy ended may still have deployed after it: only one that started more than the longest
    // a run takes before the deploy ended can't have, nor can any run before it in this order.
    const settled = jobs.every((job) => (seen.succeeded.get(job)?.completedAt ?? Number.NEGATIVE_INFINITY) > run.startedAt + MAX_RUN_MS);
    if (settled || index >= MAX_RUNS_READ) {
      break;
    }
    for (const job of await jobsAt(index)) {
      if (jobs.includes(job.name)) {
        note(seen, run, job, currentRunId);
      }
    }
  }
  return new Map([...seen.succeeded].map(([name, deploy]) => [name, { ...deploy, doubt: doubtOf(seen, name, deploy.completedAt) }]));
}

interface Seen {
  readonly succeeded: Map<string, Omit<Deploy, "doubt">>;
  readonly failedAt: Map<string, number>;
  readonly going: Set<string>;
}

function doubtOf(seen: Seen, name: string, succeededAt: number): string | undefined {
  if (seen.going.has(name)) {
    return "a deploy of it from an earlier run is still going";
  }
  return (seen.failedAt.get(name) ?? Number.NEGATIVE_INFINITY) > succeededAt ? "a later deploy of it failed" : undefined;
}

/**
 * Records a deploy job of `run`: its success if it is the newest, the end of a failure (when its deploy step ran), or that an
 * earlier run's job has not ended.
 */
function note(seen: Seen, run: WorkflowRun, job: RunJob, currentRunId: number): void {
  if (job.completedAt === undefined) {
    if (job.conclusion === undefined && run.id < currentRunId) {
      seen.going.add(job.name);
    }
    return;
  }
  const ended = job.conclusion === "failure" || job.conclusion === "timed_out" || job.conclusion === "cancelled";
  if (ended && job.deploying === true) {
    seen.failedAt.set(job.name, Math.max(seen.failedAt.get(job.name) ?? Number.NEGATIVE_INFINITY, job.completedAt));
  }
  const best = seen.succeeded.get(job.name);
  if (job.conclusion === "success" && (best === undefined || job.completedAt > best.completedAt)) {
    seen.succeeded.set(job.name, { sha: run.headSha, runId: run.id, completedAt: job.completedAt });
  }
}

/** A run of a workflow that ended well, with the event that started it. */
export interface SuccessfulRun extends WorkflowRun {
  readonly event: string;
}

/** The newest hundred runs of `workflow` on `branch` that concluded `success`, with what started each. */
export async function listSuccessfulRuns(api: GitHubApi, workflow: string, branch: string): Promise<SuccessfulRun[]> {
  const query = new URLSearchParams({ branch, status: "success", exclude_pull_requests: "true", per_page: String(PAGE_SIZE) });
  const what = `listing the successful runs of ${workflow} on ${branch}`;
  const body = await getJson(api, `actions/workflows/${encodeURIComponent(workflow)}/runs?${query}`, what);
  return list(body, "workflow_runs", what).map((value) => {
    const event = field(value, "event");
    if (typeof event !== "string") {
      throw new Error("a listed run has no event");
    }
    return { ...workflowRun(value, false), event };
  });
}
