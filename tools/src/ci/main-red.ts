import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { GitHubApi } from "../deploy/github.ts";
import { keptLine, keptParagraph, stageRevert } from "./revert.ts";

/** The label of the one open issue that says main is red, and the title it carries. */
export const MAIN_RED_LABEL = "main-red";
export const MAIN_RED_TITLE = "main is red";

/** The jobs of main's ci that the ruleset requires by name: when one fails on main, main is red. The quarantine job is not among them. */
export const REQUIRED_JOBS: readonly string[] = ["checks", "gitleaks", "rust"];

/**
 * The runs that are main's ci, and the events of theirs that count: gate.yml's nightly and hand-started full runs. A push to main runs no ci of its
 * own, so `push` finds none today; it stays so that the revert (off while nothing names a commit but a push run) works if a push ever runs one.
 */
export const SOURCES: readonly { readonly workflow: string; readonly events: readonly string[] }[] = [
  { workflow: "gate.yml", events: ["push", "schedule", "workflow_dispatch"] },
];

/** How many of the newest runs are read, at most, to find one that decided: a job lookup each. Pushes in a burst leave many whose ci was replaced. */
export const MAX_RUNS_JUDGED = 30;

export interface CiRun {
  readonly id: number;
  readonly url: string;
  readonly sha: string;
  readonly createdAt: number;
  /** The event that started the run: only a push run names the commit that broke main (a nightly's commit is just main's tip at the time). */
  readonly event: string;
}

export interface CiJob {
  readonly name: string;
  readonly conclusion: string | null;
  /** When the job ended; the red streak's age counts from the first failed required job's end. */
  readonly completedAt?: number;
}

export type Verdict =
  | { readonly state: "red"; readonly run: CiRun; readonly failed: readonly string[] }
  | { readonly state: "green"; readonly run: CiRun }
  | { readonly state: "unknown" };

/** A job's name as gate.yml gives it; a called workflow's jobs are listed as `ci / <name>`, which an older run of main may still carry. */
export const jobName = (name: string): string => name.replace(/^ci \/ /, "");

const FAILED = new Set(["failure", "timed_out"]);

/**
 * What a run says about main, from its jobs: red as soon as a required job failed (the run may be going on), green once all of them passed,
 * and undecided otherwise: a cancelled run (a newer push replaced it), a skipped ci, or required jobs still running say nothing.
 */
export function judgeJobs(jobs: readonly CiJob[]): { readonly state: "red"; readonly failed: readonly string[] } | { readonly state: "green" } | undefined {
  const named = (required: string): CiJob[] => jobs.filter((job) => jobName(job.name) === required);
  const failed = REQUIRED_JOBS.filter((required) => named(required).some((job) => job.conclusion !== null && FAILED.has(job.conclusion)));
  if (failed.length > 0) {
    return { state: "red", failed };
  }
  const passed = REQUIRED_JOBS.every((required) => {
    const found = named(required);
    return found.length > 0 && found.every((job) => job.conclusion === "success");
  });
  return passed ? { state: "green" } : undefined;
}

/** The newest run, in `runs`, that decided, and what it decided; `unknown` when none of the newest did. */
export async function verdictOf(runs: readonly CiRun[], jobsOf: (run: CiRun) => Promise<readonly CiJob[]>): Promise<Verdict> {
  const newest = [...runs].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_RUNS_JUDGED);
  for (const run of newest) {
    const judged = judgeJobs(await jobsOf(run));
    if (judged?.state === "red") {
      return { state: "red", run, failed: judged.failed };
    }
    if (judged?.state === "green") {
      return { state: "green", run };
    }
  }
  return { state: "unknown" };
}

export interface OpenIssue {
  readonly number: number;
  readonly body: string;
}

export type Action =
  | { readonly kind: "create"; readonly body: string }
  | { readonly kind: "update"; readonly number: number; readonly body: string; readonly comment: string }
  | { readonly kind: "close"; readonly number: number; readonly comment: string }
  | { readonly kind: "close-duplicate"; readonly number: number; readonly of: number };

const MARKER = /<!-- main-red run=(\d+) -->/;

const short = (sha: string): string => sha.slice(0, 9);

/** The issue's body for a red main: the run that shows it, the range of commits since the last green full run (`range`, a line) and the marker the next pass compares with. */
export function redBody(verdict: Extract<Verdict, { state: "red" }>, range?: string): string {
  return [
    "Main's ci is failing, so main is red.",
    "",
    `- Latest failing run: ${verdict.run.url} (commit \`${short(verdict.run.sha)}\`)`,
    `- Failed required jobs: ${verdict.failed.join(", ")}`,
    ...(range === undefined ? [] : [`- ${range}`]),
    "",
    "Do not merge to main until this issue closes, except the change that makes it green again. This issue closes by itself once main's ci passes.",
    "",
    "This issue is kept by the main-red workflow (`.github/workflows/main-red.yml`): it opens within minutes of a failed ci run on main, updates when a newer run fails too, and closes when a run passes.",
    `<!-- main-red run=${verdict.run.id} -->`,
  ].join("\n");
}

/** What to do to the open issues, for what main's ci says. Several open issues are one too many: the oldest stays and the rest close. */
export function plan(verdict: Verdict, open: readonly OpenIssue[], range?: string): Action[] {
  if (verdict.state === "unknown") {
    return [];
  }
  const [keep, ...extra] = [...open].sort((a, b) => a.number - b.number);
  const duplicates = keep === undefined ? [] : extra.map((issue): Action => ({ kind: "close-duplicate", number: issue.number, of: keep.number }));
  if (verdict.state === "green") {
    return keep === undefined
      ? []
      : [
          { kind: "close", number: keep.number, comment: `Main is green again: ${verdict.run.url} (commit \`${short(verdict.run.sha)}\`) passed. Closing.` },
          ...duplicates,
        ];
  }
  const body = redBody(verdict, range);
  if (keep === undefined) {
    return [{ kind: "create", body }];
  }
  const [, recorded = "0"] = keep.body.match(MARKER) ?? [];
  if (Number(recorded) === verdict.run.id) {
    return duplicates;
  }
  const comment = `Still red: ${verdict.run.url} (commit \`${short(verdict.run.sha)}\`) failed ${verdict.failed.join(", ")}.`;
  return [{ kind: "update", number: keep.number, body, comment }, ...duplicates];
}

export function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && name in value ? (value as Record<string, unknown>)[name] : undefined;
}

export async function request(api: GitHubApi, method: string, path: string, what: string, body?: unknown, tolerate: readonly number[] = []): Promise<unknown> {
  const response = await api.fetch(`${api.baseUrl}/repos/${api.repository}/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${api.token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok && !tolerate.includes(response.status)) {
    throw new Error(`${what} failed with HTTP ${response.status}`);
  }
  // A dispatch answers 204 with no body.
  const text = response.ok ? await response.text() : "";
  return text === "" ? undefined : JSON.parse(text);
}

export function arrayOf(body: unknown, name: string | undefined, what: string): unknown[] {
  const items = name === undefined ? body : field(body, name);
  if (!Array.isArray(items)) {
    throw new Error(`${what} returned no list`);
  }
  return items;
}

/**
 * The runs that say whether a branch is red. On main: gate.yml's nightly and hand-started full runs. On any other branch (a rehearsal of the
 * revert): gate.yml's own push runs, of which there are none today.
 */
export function sourcesFor(branch: string): typeof SOURCES {
  return branch === "main" ? SOURCES : [{ workflow: "gate.yml", events: ["push"] }];
}

/** The newest runs of a branch's ci (main's by default). */
export async function listCiRuns(api: GitHubApi, branch = "main"): Promise<CiRun[]> {
  const runs: CiRun[] = [];
  for (const { workflow, events } of sourcesFor(branch)) {
    for (const event of events) {
      const query = new URLSearchParams({ branch, event, exclude_pull_requests: "true", per_page: "20" });
      const what = `listing the ${event} runs of ${workflow} on ${branch}`;
      const body = await request(api, "GET", `actions/workflows/${workflow}/runs?${query}`, what);
      for (const run of arrayOf(body, "workflow_runs", what)) {
        const id = field(run, "id");
        const sha = field(run, "head_sha");
        const url = field(run, "html_url");
        const created = Date.parse(String(field(run, "created_at")));
        if (typeof id !== "number" || typeof sha !== "string" || typeof url !== "string" || Number.isNaN(created)) {
          throw new Error(`${what} returned a run without an id, commit, address or time`);
        }
        runs.push({ id, sha, url, createdAt: created, event });
      }
    }
  }
  return runs;
}

/** The jobs of a run's latest attempt, called ones included. */
export async function listCiJobs(api: GitHubApi, run: CiRun): Promise<CiJob[]> {
  const what = `listing the jobs of run ${run.id}`;
  const body = await request(api, "GET", `actions/runs/${run.id}/jobs?filter=latest&per_page=100`, what);
  return arrayOf(body, "jobs", what).map((job) => {
    const name = field(job, "name");
    const conclusion = field(job, "conclusion");
    if (typeof name !== "string" || (conclusion !== null && typeof conclusion !== "string")) {
      throw new Error(`${what} returned a job without a name or conclusion`);
    }
    const ended = Date.parse(String(field(job, "completed_at")));
    return Number.isNaN(ended) ? { name, conclusion } : { name, conclusion, completedAt: ended };
  });
}

async function openIssues(api: GitHubApi): Promise<OpenIssue[]> {
  const what = "listing the open main-red issues";
  const query = new URLSearchParams({ labels: MAIN_RED_LABEL, state: "open", per_page: "100" });
  const body = await request(api, "GET", `issues?${query}`, what);
  return arrayOf(body, undefined, what)
    .filter((issue) => field(issue, "pull_request") === undefined)
    .map((issue) => {
      const number = field(issue, "number");
      const text = field(issue, "body");
      if (typeof number !== "number") {
        throw new Error(`${what} returned an issue without a number`);
      }
      return { number, body: typeof text === "string" ? text : "" };
    });
}

async function commentOn(api: GitHubApi, number: number, text: string): Promise<void> {
  await request(api, "POST", `issues/${number}/comments`, `commenting on issue ${number}`, { body: text });
}

async function apply(api: GitHubApi, action: Action): Promise<string> {
  switch (action.kind) {
    case "create": {
      // The label may not exist yet; 422 says it does.
      await request(
        api,
        "POST",
        "labels",
        "creating the main-red label",
        { name: MAIN_RED_LABEL, color: "B60205", description: "Main's ci is failing" },
        [422],
      );
      const opened = await request(api, "POST", "issues", "opening the main-red issue", { title: MAIN_RED_TITLE, body: action.body, labels: [MAIN_RED_LABEL] });
      return `opened issue #${String(field(opened, "number"))}`;
    }
    case "update":
      await request(api, "PATCH", `issues/${action.number}`, `updating issue ${action.number}`, { body: action.body });
      await commentOn(api, action.number, action.comment);
      return `updated issue #${action.number}`;
    case "close":
      await commentOn(api, action.number, action.comment);
      await request(api, "PATCH", `issues/${action.number}`, `closing issue ${action.number}`, { state: "closed", state_reason: "completed" });
      return `closed issue #${action.number}`;
    case "close-duplicate":
      await commentOn(api, action.number, `Duplicate of #${action.of}. Closing.`);
      await request(api, "PATCH", `issues/${action.number}`, `closing issue ${action.number}`, { state: "closed", state_reason: "not_planned" });
      return `closed duplicate issue #${action.number}`;
  }
}

/**
 * One pass of the alarm: reads main's ci, and opens, updates or closes the one "main is red" issue to match. Idempotent, so a run from every
 * finished ci and a run on a schedule can overlap in time without a second issue (the workflow serializes them too). Returns what it did, for the log.
 */
export async function mainRed(api: GitHubApi, rangeOf?: (redSha: string) => Promise<string | undefined>): Promise<string> {
  const verdict = await verdictOf(await listCiRuns(api), (run) => listCiJobs(api, run));
  const range = verdict.state === "red" ? await rangeOf?.(verdict.run.sha) : undefined;
  const actions = plan(verdict, verdict.state === "unknown" ? [] : await openIssues(api), range);
  const done: string[] = [];
  for (const action of actions) {
    done.push(await apply(api, action));
  }
  const said =
    verdict.state === "unknown" ? "no run of main's ci has decided yet" : `main is ${verdict.state} (${verdict.run.url}, commit ${short(verdict.run.sha)})`;
  return `main-red: ${said}; ${done.length === 0 ? "nothing to change" : done.join(", ")}.`;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The revert: when a branch has been red for a while, a pull request that reverts the commit that broke it.
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** The label of a revert this tool opened; auto-land merges a pull request with it on green with no review. */
export const AUTO_REVERT_LABEL = "auto-revert";

/** A red streak is acted on once it is this old, so a fix merged right after the red wins; the schedule runs every five minutes, so it acts by 15. */
export const MIN_RED_MS = 10 * 60_000;

/** A green fix pull request holds the revert back only this long, so a fix that never lands can't keep a branch red for ever. */
export const MAX_FIX_WAIT_MS = 30 * 60_000;

/** A revert's branch is named for the first red commit; a branch or pull request of that name, in any state, is the one revert of that streak. */
export const revertBranch = (sha: string): string => `revert/${short(sha)}`;

export interface RedStreak {
  /** The oldest run of the unbroken run of red ones that ends at the newest decided run. */
  readonly first: CiRun;
  readonly newest: CiRun;
  /** When the first red run's first failed required job ended: when the branch went red. */
  readonly redAt: number;
  /** False when the window of runs read ended before a green one: the streak may be older than `first`. */
  readonly complete: boolean;
}

/** The red streak that main (or a branch) is in now, or undefined when its newest decided run is green or none decided. */
export async function redStreakOf(runs: readonly CiRun[], jobsOf: (run: CiRun) => Promise<readonly CiJob[]>): Promise<RedStreak | undefined> {
  const newest = [...runs].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_RUNS_JUDGED);
  const red: { run: CiRun; redAt: number }[] = [];
  let complete = false;
  for (const run of newest) {
    const jobs = await jobsOf(run);
    const judged = judgeJobs(jobs);
    if (judged?.state === "green") {
      complete = true;
      break;
    }
    if (judged?.state === "red") {
      const ended = jobs.filter((job) => judged.failed.includes(jobName(job.name)) && job.completedAt !== undefined).map((job) => job.completedAt as number);
      red.push({ run, redAt: ended.length === 0 ? run.createdAt : Math.min(...ended) });
    }
  }
  const first = red.at(-1);
  const last = red[0];
  return first === undefined || last === undefined ? undefined : { first: first.run, newest: last.run, redAt: first.redAt, complete };
}

export interface Culprit {
  readonly sha: string;
  /** The commit's first line. */
  readonly subject: string;
  readonly parents: number;
  /** The pull request this commit is the squash merge of, when GitHub knows one. */
  readonly pull?: { readonly number: number; readonly title: string; readonly labels: readonly string[]; readonly head: string };
  readonly files: readonly string[];
}

export interface OpenPull {
  readonly number: number;
  readonly draft: boolean;
  readonly labels: readonly string[];
  readonly title: string;
  readonly body: string;
  /** The head's commit time. */
  readonly pushedAt: number;
  /** Whether every required check passed on the head. */
  readonly green: boolean;
  readonly files: readonly string[];
}

/**
 * A fix that is already on its way: an open pull request that is ready, is not a revert, passed every required check on its head, has a head newer
 * than the red, and either names the red (the issue, the culprit's pull request or its commit) or changes a file the culprit changed.
 */
export function isGreenFix(pull: OpenPull, culprit: Culprit, streak: RedStreak, issue: number | undefined): boolean {
  if (pull.draft || !pull.green || pull.labels.includes(AUTO_REVERT_LABEL) || pull.pushedAt < streak.first.createdAt) {
    return false;
  }
  const named = [issue, culprit.pull?.number]
    .filter((number): number is number => number !== undefined)
    .map((number) => new RegExp(`(^|\\W)#${number}(\\W|$)`));
  const text = `${pull.title}\n${pull.body}`;
  const mentions = named.some((pattern) => pattern.test(text)) || text.includes(culprit.sha.slice(0, 9));
  return mentions || pull.files.some((file) => culprit.files.includes(file));
}

export type RevertDecision = { readonly kind: "wait" | "skip"; readonly why: string } | { readonly kind: "revert" };

export interface RevertFacts {
  readonly streak: RedStreak;
  readonly now: number;
  /** Whether a revert branch or pull request for the first red commit exists, in any state. */
  readonly revertExists: boolean;
  /** Undefined until read; the culprit is read only once the streak is old enough. */
  readonly culprit: Culprit | undefined;
  readonly pulls: readonly OpenPull[];
  readonly issue: number | undefined;
}

/** The rules that need only the streak and the clock: whether it is worth reading anything more. */
export function decideEarly(streak: RedStreak, now: number): { readonly kind: "wait" | "skip"; readonly why: string } | undefined {
  if (!streak.complete) {
    return { kind: "skip", why: "the red streak starts before the runs read, so its first commit is not known" };
  }
  if (streak.first.event !== "push") {
    return { kind: "skip", why: `the first red run was a ${streak.first.event} run, which names no commit` };
  }
  return now - streak.redAt < MIN_RED_MS ? { kind: "wait", why: "red for less than ten minutes, so a fix merged now wins" } : undefined;
}

/** Whether to open a revert now, and if not, why not. Pure: the rules of the revert in one place. */
export function decideRevert(facts: RevertFacts): RevertDecision {
  const { streak, now, culprit } = facts;
  const early = decideEarly(streak, now);
  if (early !== undefined) {
    return early;
  }
  if (facts.revertExists) {
    return { kind: "skip", why: `a revert of ${short(streak.first.sha)} was already opened` };
  }
  if (culprit === undefined || culprit.parents !== 1 || culprit.pull === undefined) {
    return { kind: "skip", why: `${short(streak.first.sha)} is not the squash merge of a pull request` };
  }
  if (/^revert\b/i.test(culprit.subject) || culprit.pull.labels.includes(AUTO_REVERT_LABEL) || culprit.pull.head.startsWith("revert/")) {
    return { kind: "skip", why: `${short(streak.first.sha)} is itself a revert, and a revert is never reverted` };
  }
  if (culprit.files.some((file) => file.startsWith(".github/workflows/"))) {
    return { kind: "skip", why: "the commit changes a workflow file, which this job's token may not push" };
  }
  const fix = now - streak.redAt < MAX_FIX_WAIT_MS ? facts.pulls.find((pull) => isGreenFix(pull, culprit, streak, facts.issue)) : undefined;
  if (fix !== undefined) {
    return { kind: "skip", why: `pull request #${fix.number} is a fix that is already green` };
  }
  return { kind: "revert" };
}

const sh = promisify(execFile);

/** The numeric id GitHub gives the github-actions bot, in its commit address. */
export const BOT_ID = "41898282";

const labelsOf = (item: unknown): string[] => {
  const labels = field(item, "labels");
  return Array.isArray(labels) ? labels.map((label) => String(field(label, "name"))) : [];
};

/** The commit that broke the branch, as GitHub knows it. */
export async function culpritOf(api: GitHubApi, sha: string): Promise<Culprit> {
  const commit = await request(api, "GET", `commits/${sha}`, `reading commit ${short(sha)}`);
  const message = String(field(field(commit, "commit"), "message") ?? "");
  const parents = arrayOf(commit, "parents", `reading commit ${short(sha)}`).length;
  const files = (Array.isArray(field(commit, "files")) ? (field(commit, "files") as unknown[]) : []).map((file) => String(field(file, "filename")));
  const found = arrayOf(
    await request(api, "GET", `commits/${sha}/pulls?per_page=30`, `listing the pull requests of ${short(sha)}`),
    undefined,
    "the pull request list",
  );
  const merged = found.find((one) => field(one, "merge_commit_sha") === sha && typeof field(one, "merged_at") === "string");
  const pull =
    merged === undefined
      ? undefined
      : {
          number: Number(field(merged, "number")),
          title: String(field(merged, "title")),
          labels: labelsOf(merged),
          head: String(field(field(merged, "head"), "ref")),
        };
  return { sha, subject: message.split("\n")[0] ?? "", parents, files, ...(pull === undefined ? {} : { pull }) };
}

async function openPulls(api: GitHubApi, branch: string): Promise<OpenPull[]> {
  const listed = arrayOf(
    await request(api, "GET", `pulls?state=open&base=${encodeURIComponent(branch)}&per_page=50`, "listing the open pull requests"),
    undefined,
    "the pull request list",
  );
  const pulls: OpenPull[] = [];
  for (const pull of listed) {
    const number = Number(field(pull, "number"));
    const head = String(field(field(pull, "head"), "sha"));
    const labels = labelsOf(pull);
    const draft = field(pull, "draft") === true;
    if (draft || labels.includes(AUTO_REVERT_LABEL)) {
      continue;
    }
    const checks = await request(api, "GET", `commits/${head}/check-runs?per_page=100`, `reading the checks of #${number}`);
    const runs = arrayOf(checks, "check_runs", `reading the checks of #${number}`);
    const green = REQUIRED_JOBS.every((required) => {
      const named = runs.filter((one) => jobName(String(field(one, "name"))) === required);
      return named.length > 0 && named.every((one) => field(one, "conclusion") === "success");
    });
    if (!green) {
      continue;
    }
    const commit = await request(api, "GET", `commits/${head}`, `reading the head of #${number}`);
    const files = arrayOf(await request(api, "GET", `pulls/${number}/files?per_page=100`, `listing the files of #${number}`), undefined, "the file list").map(
      (file) => String(field(file, "filename")),
    );
    pulls.push({
      number,
      draft,
      labels,
      title: String(field(pull, "title") ?? ""),
      body: String(field(pull, "body") ?? ""),
      pushedAt: Date.parse(String(field(field(field(commit, "commit"), "committer"), "date"))),
      green,
      files,
    });
  }
  return pulls.filter((pull) => !Number.isNaN(pull.pushedAt));
}

/** The open pull request, or the existing branch, of a revert of this commit: whether one exists at all, in any state. */
export async function existingRevert(api: GitHubApi, sha: string): Promise<{ branch: boolean; pull?: { number: number; open: boolean; labels: string[] } }> {
  const [owner = ""] = api.repository.split("/");
  const head = `${owner}:${revertBranch(sha)}`;
  const pulls = arrayOf(
    await request(api, "GET", `pulls?state=all&head=${encodeURIComponent(head)}&per_page=5`, "looking for the revert pull request"),
    undefined,
    "the pull request list",
  );
  const branch = (await request(api, "GET", `git/ref/heads/${revertBranch(sha)}`, "looking for the revert branch", undefined, [404])) !== undefined;
  const found = pulls[0];
  return found === undefined
    ? { branch }
    : {
        branch,
        pull: {
          number: Number(field(found, "number")),
          open: field(found, "state") === "open",
          labels: labelsOf(found),
        },
      };
}

/** The number of the open "main is red" issue, for the revert's body. */
async function redIssue(api: GitHubApi): Promise<number | undefined> {
  return (await openIssues(api)).sort((a, b) => a.number - b.number)[0]?.number;
}

export interface RevertOptions {
  readonly branch: string;
  /** Decide and say what would be done, change nothing. */
  readonly dryRun: boolean;
  /** Leave ci to the caller (a rehearsal that starts no workflow). */
  readonly dispatch: boolean;
  readonly now: number;
  /** Where the clone is fetched from and pushed to. */
  readonly remote: string;
}

export async function git(dir: string, token: string, args: readonly string[]): Promise<string> {
  // The token travels in the environment as a header for this one command, never in an argument or a remote address.
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: dir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraheader",
    GIT_CONFIG_VALUE_0: header,
  };
  try {
    return (await sh("git", [...args], { cwd: dir, env, maxBuffer: 16 * 1024 * 1024 })).stdout;
  } catch (error) {
    // Never echo the environment: say the git verb and git's own message, which holds no header.
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
    throw new Error(`git ${args[0]} failed: ${stderr}`, { cause: error });
  }
}

/** Commits the revert of `culprit` on a branch cut from the tip of `base`, and pushes it. Throws when the revert doesn't apply cleanly. Returns the migration files it kept. */
async function pushRevert(api: GitHubApi, options: RevertOptions, culprit: Culprit, streak: RedStreak): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "main-red-"));
  try {
    const run = (...args: string[]): Promise<string> => git(dir, api.token, args);
    await run("init", "--quiet");
    await run("config", "user.name", "github-actions[bot]");
    await run("config", "user.email", `${BOT_ID}+github-actions[bot]@users.noreply.github.com`);
    await run("config", "commit.gpgsign", "false");
    await run("fetch", "--quiet", "--depth=200", options.remote, `+refs/heads/${options.branch}:refs/remotes/origin/base`);
    await run("checkout", "--quiet", "-B", revertBranch(culprit.sha), "refs/remotes/origin/base");
    const kept = await stageRevert(run, culprit.sha, options.branch);
    const message = [
      `Revert ${culprit.pull?.title ?? culprit.subject}`,
      "",
      `This reverts commit ${culprit.sha}, the first commit whose ci failed on ${options.branch}: ${streak.first.url}`,
      ...keptLine(kept),
    ].join("\n");
    await run("commit", "--quiet", "--no-verify", "-m", message);
    await run("push", "--quiet", options.remote, `HEAD:refs/heads/${revertBranch(culprit.sha)}`);
    return kept;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function revertBody(culprit: Culprit, streak: RedStreak, options: RevertOptions, issue: number | undefined, kept: readonly string[]): string {
  return [
    `Reverts ${culprit.pull === undefined ? `\`${short(culprit.sha)}\`` : `#${culprit.pull.number}`} (\`${short(culprit.sha)}\`), the first commit whose ci failed on ${options.branch}.`,
    "",
    `- Failing run: ${streak.first.url}`,
    `- Red since: ${new Date(streak.redAt).toISOString()}`,
    ...(issue === undefined ? [] : [`- Red issue: #${issue}`]),
    ...keptParagraph(kept, options.branch),
    "",
    "Opened by the main-red workflow (`.github/workflows/main-red.yml`) because no fix was green ten minutes after the red began. ci was started on this branch by the workflow, as a pull request opened with the workflow's token starts none. It merges on green like any other change; to keep the change instead, close this pull request and land a fix.",
  ].join("\n");
}

/** Says so when the first red commit has a revert already (and makes sure an open one carries the label); undefined when it has none. */
async function alreadyReverted(api: GitHubApi, sha: string, options: RevertOptions): Promise<string | undefined> {
  const existing = await existingRevert(api, sha);
  if (existing.pull === undefined && !existing.branch) {
    return undefined;
  }
  if (existing.pull?.open && !existing.pull.labels.includes(AUTO_REVERT_LABEL) && !options.dryRun) {
    await ensureLabel(api, existing.pull.number);
  }
  return `a revert of ${short(sha)} already exists${existing.pull === undefined ? " as a branch" : ` (#${existing.pull.number})`}; nothing to do.`;
}

/** One pass of the revert: if the branch has been red long enough and nothing better is on the way, opens the revert pull request. */
export async function mainRevert(api: GitHubApi, options: RevertOptions): Promise<string> {
  const said = (text: string): string => `main-revert: ${text}`;
  const streak = await redStreakOf(await listCiRuns(api, options.branch), (run) => listCiJobs(api, run));
  if (streak === undefined) {
    return said(`${options.branch} is not red; nothing to revert.`);
  }
  const early = decideEarly(streak, options.now);
  if (early !== undefined) {
    return said(`${early.kind === "wait" ? "waiting" : "skipped"}: ${early.why}.`);
  }
  const already = await alreadyReverted(api, streak.first.sha, options);
  if (already !== undefined) {
    return said(already);
  }
  const culprit = await culpritOf(api, streak.first.sha);
  const issue = await redIssue(api);
  const pulls = await openPulls(api, options.branch);
  const decision = decideRevert({ streak, now: options.now, revertExists: false, culprit, pulls, issue });
  if (decision.kind !== "revert") {
    return said(`${decision.kind === "wait" ? "waiting" : "skipped"}: ${decision.why}.`);
  }
  const title = `Revert ${(culprit.pull?.title ?? culprit.subject).replace(/\s*\(#\d+\)$/, "")}`;
  if (options.dryRun) {
    return said(
      `dry run: would revert ${short(culprit.sha)} onto ${options.branch} as ${revertBranch(culprit.sha)}, titled "${title}", for red since ${new Date(streak.redAt).toISOString()} (${streak.first.url}).`,
    );
  }
  const kept = await pushRevert(api, options, culprit, streak);
  if (options.dispatch) {
    // A push or pull request made with the workflow's token starts no workflow, except one started by workflow_dispatch: that is how the required checks get a run on the revert's head.
    await request(api, "POST", "actions/workflows/gate.yml/dispatches", "starting ci on the revert branch", { ref: revertBranch(culprit.sha) });
  }
  const opened = await request(api, "POST", "pulls", "opening the revert pull request", {
    title,
    head: revertBranch(culprit.sha),
    base: options.branch,
    body: revertBody(culprit, streak, options, issue, kept),
  });
  const number = Number(field(opened, "number"));
  await ensureLabel(api, number);
  return said(`opened revert pull request #${number} of ${short(culprit.sha)} onto ${options.branch}.`);
}

export async function ensureLabel(api: GitHubApi, number: number): Promise<void> {
  // The label may not exist yet; 422 says it does.
  await request(
    api,
    "POST",
    "labels",
    "creating the auto-revert label",
    { name: AUTO_REVERT_LABEL, color: "5319E7", description: "A revert opened by main-red" },
    [422],
  );
  await request(api, "POST", `issues/${number}/labels`, `labelling #${number}`, { labels: [AUTO_REVERT_LABEL] });
}
