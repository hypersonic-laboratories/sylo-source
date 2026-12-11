// The tests of `dev` after a merge (.github/workflows/dev-tests.yml). Nothing waits for them and nothing is reverted: when the tests on dev's tip fail, tools/ci/attribute.sh
// runs the failing test ids at each first-parent commit of the range one by one, and this file turns what it saw into one comment on each culprit pull request. A failing
// test is blamed on the first commit of the range where it fails, never on a guess, and each failing test has its own culprit, so a red with several causes names
// each of them. Reads the runs and commits through the API; nothing from the event but the shas.
import type { GitHubApi } from "../deploy/github.ts";
import { arrayOf, field, request } from "./main-red.ts";

export const DEV_TESTS_WORKFLOW = "dev-tests.yml";
/** The title of the annotation the gate's test jobs write with every failing test id (flaky.ts, FAILED_TITLE). */
const FAILED_TITLE = "tests-failed";
/** The comment's first line: a run that comments again on the same pull request and commit finds it and says nothing twice. */
export const marker = (sha: string): string => `<!-- dev-tests sha=${sha} -->`;
const short = (sha: string): string => sha.slice(0, 9);
const fileOf = (id: string): string => id.split("::")[0] ?? id;

/** What attribute.sh saw: the ids failing at the commit before the range, and at each commit of it, oldest first. A line is `<sha>\t<id>`, the baseline's sha is `base`. */
export interface Observations {
  readonly baseline: ReadonlySet<string>;
  /** The commits tested, oldest first, with the chased ids that failed at each. */
  readonly commits: readonly { readonly sha: string; readonly failing: ReadonlySet<string> }[];
}

export interface Attribution {
  /** Each commit that broke tests, with the ids it broke, in the order of the range. */
  readonly culprits: readonly { readonly sha: string; readonly ids: readonly string[] }[];
  /** Failing before the range began: an earlier merge's, already reported by its own run. */
  readonly earlier: readonly string[];
  /** Failing at the tip but at no commit tested alone: a flake, or a break two merges make together. */
  readonly unexplained: readonly string[];
}

export function parseObservations(text: string, order: readonly string[]): Observations {
  const baseline = new Set<string>();
  const seen = new Map<string, Set<string>>(order.map((sha) => [sha, new Set<string>()]));
  for (const line of text.split("\n")) {
    const [sha, ...rest] = line.split("\t");
    const id = rest.join("\t");
    if (sha === undefined || id === "") {
      continue;
    }
    if (sha === "base") {
      baseline.add(id);
    } else if (seen.has(sha)) {
      seen.get(sha)?.add(id);
    }
  }
  return { baseline, commits: order.map((sha) => ({ sha, failing: seen.get(sha) ?? new Set<string>() })) };
}

/** Each id goes to the first commit where it fails, unless it already failed before the range. Several causes give several culprits. */
export function attribute(chased: readonly string[], seen: Observations): Attribution {
  const earlier: string[] = [];
  const unexplained: string[] = [];
  const byCommit = new Map<string, string[]>();
  for (const id of chased) {
    if (seen.baseline.has(id)) {
      earlier.push(id);
      continue;
    }
    const first = seen.commits.find((commit) => commit.failing.has(id));
    if (first === undefined) {
      unexplained.push(id);
    } else {
      byCommit.set(first.sha, [...(byCommit.get(first.sha) ?? []), id]);
    }
  }
  const culprits = seen.commits.flatMap((commit) => (byCommit.has(commit.sha) ? [{ sha: commit.sha, ids: byCommit.get(commit.sha) ?? [] }] : []));
  return { culprits, earlier, unexplained };
}

/** The comment on a culprit pull request: its failing files first, then the tests. */
export function commentFor(sha: string, ids: readonly string[], runUrl: string): string {
  const files = [...new Set(ids.map(fileOf))];
  return [
    marker(sha),
    `The tests on dev failed after this merge (\`${short(sha)}\`): run alone at each merge of the range, ${files.length === 1 ? "this file first fails" : "these files first fail"} here.`,
    "",
    ...files.map((file) => `- \`${file}\``),
    "",
    ids.length > 12 ? `${ids.length} failing tests, among them:` : "Failing tests:",
    ...ids.slice(0, 12).map((id) => `- \`${id.replace(/[`\n]/g, "'")}\``),
    "",
    `Run: ${runUrl}. Nothing is reverted and nothing waits; fix it forward in a new pull request, or tell the lane that owns the file.`,
  ].join("\n");
}

/** A test id's file is a plain repository path: ids reach a shell, file paths and comments. */
const TEST_FILE = /^[A-Za-z0-9._/@+-]+\.test\.[cm]?[jt]sx?$/;
export const validId = (id: string): boolean => id.includes("::") && TEST_FILE.test(fileOf(id)) && !fileOf(id).includes("..") && !fileOf(id).startsWith("-");

async function pages(api: GitHubApi, path: string, what: string): Promise<unknown[]> {
  const found: unknown[] = [];
  for (let page = 1; page <= 10; page++) {
    const got = arrayOf(await request(api, "GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, what), undefined, what);
    found.push(...got);
    if (got.length < 100) {
      break;
    }
  }
  return found;
}

/** The files a job's "test failed twice" annotation names as broken, not flaky; undefined when the job wrote none (no retry ran). */
function brokenFiles(notes: readonly unknown[]): Set<string> | undefined {
  const twice = notes.filter((note) => field(note, "title") === "test failed twice");
  if (twice.length === 0) {
    return undefined;
  }
  const broken = new Set<string>();
  for (const note of twice) {
    for (const line of String(field(note, "message") ?? "").split("\n")) {
      if (TEST_FILE.test(line.trim())) {
        broken.add(line.trim());
      }
      if (line.startsWith("These passed the retry")) {
        break;
      }
    }
  }
  return broken;
}

/** The valid ids a job's tests-failed annotations name, less the files that passed the job's own retry: those are flakes, and chasing one blames a merge for load. */
async function annotatedIds(api: GitHubApi, jobId: unknown): Promise<string[]> {
  const all = await pages(api, `check-runs/${String(jobId)}/annotations`, "reading annotations");
  const broken = brokenFiles(all);
  return all
    .filter((note) => field(note, "title") === FAILED_TITLE)
    .flatMap((note) =>
      String(field(note, "message") ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter(validId),
    )
    .filter((id) => broken === undefined || broken.has(fileOf(id)));
}

/** The tests-failed ids of the failed jobs of a run, less the known-red ones. */
export async function failedIds(api: GitHubApi, runId: number, known: ReadonlySet<string>): Promise<string[]> {
  const what = `listing the jobs of run ${runId}`;
  const jobs = arrayOf(await request(api, "GET", `actions/runs/${runId}/jobs?filter=latest&per_page=100`, what), "jobs", what);
  const ids = new Set<string>();
  for (const job of jobs.filter((one) => field(one, "conclusion") === "failure")) {
    for (const id of await annotatedIds(api, field(job, "id"))) {
      if (!known.has(id)) {
        ids.add(id);
      }
    }
  }
  return [...ids];
}

/** The commits the run tests: the first-parent merges after the last passed tip, the newest MAX_RANGE of them, oldest first (attribute.sh takes the same). */
export const MAX_RANGE = 40;
export function testedRange(base: string, tip: string, git: (args: string[]) => string): string[] {
  const listed = (
    base === ""
      ? git(["rev-list", "--first-parent", "--reverse", "-n", String(MAX_RANGE), tip])
      : git(["rev-list", "--first-parent", "--reverse", `${base}..${tip}`])
  )
    .split("\n")
    .filter((line) => /^[0-9a-f]{40}$/.test(line));
  return listed.slice(-MAX_RANGE);
}

/** The newest earlier run of this workflow that passed on an ancestor of the tip: its commit, which is where this run's range starts. */
export async function lastPassedTip(api: GitHubApi, tip: string, isAncestor: (sha: string) => boolean): Promise<string | undefined> {
  const what = "listing the dev tests' runs";
  const runs = arrayOf(
    await request(api, "GET", `actions/workflows/${DEV_TESTS_WORKFLOW}/runs?branch=dev&event=push&status=success&per_page=30`, what),
    "workflow_runs",
    what,
  );
  for (const run of runs) {
    const sha = String(field(run, "head_sha"));
    if (sha !== tip && isAncestor(sha)) {
      return sha;
    }
  }
  return undefined;
}

export interface ReportInput {
  readonly runUrl: string;
  readonly attribution: Attribution;
  /** The commits tested: a commit the observations name that isn't one of them is ignored. */
  readonly range: readonly string[];
}

/** Comments once on each culprit pull request, and says what it did. */
export async function reportDevTests(api: GitHubApi, input: ReportInput): Promise<string> {
  const said: string[] = [];
  for (const culprit of input.attribution.culprits.filter((one) => input.range.includes(one.sha))) {
    const found = arrayOf(
      await request(api, "GET", `commits/${culprit.sha}/pulls?per_page=30`, `listing the pull requests of ${short(culprit.sha)}`),
      undefined,
      "the pull request list",
    );
    const merged = found.find((one) => field(one, "merge_commit_sha") === culprit.sha && typeof field(one, "merged_at") === "string");
    if (merged === undefined) {
      said.push(`${short(culprit.sha)}: no merged pull request to tell (${culprit.ids.length} failing)`);
      continue;
    }
    const number = Number(field(merged, "number"));
    const earlier = await pages(api, `issues/${number}/comments`, `reading the comments of #${number}`);
    if (earlier.some((one) => String(field(one, "body") ?? "").startsWith(marker(culprit.sha)))) {
      said.push(`#${number}: told already`);
      continue;
    }
    await request(api, "POST", `issues/${number}/comments`, `commenting on #${number}`, { body: commentFor(culprit.sha, culprit.ids, input.runUrl) });
    said.push(`#${number}: told (${culprit.ids.length} failing at ${short(culprit.sha)})`);
  }
  const { earlier, unexplained } = input.attribution;
  if (earlier.length > 0) {
    said.push(`${earlier.length} failing before the range`);
  }
  if (unexplained.length > 0) {
    said.push(`${unexplained.length} failing at the tip but at no commit alone: ${[...new Set(unexplained.map(fileOf))].join(", ")}`);
  }
  return `dev-tests: ${said.join("; ") || "nothing to say"}.`;
}
