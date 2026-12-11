// The alarm for a red `dev` (.github/workflows/dev-gate.yml). `dev` merges with no check in the way; the gate runs after each merge on the newest tip. When
// it is red, one "dev is red" issue (label dev-red) names the first red commit, and when that commit is clearly the breaker (the tip before it was green
// and it is the only commit since) a revert pull request into dev is opened, labelled auto-revert, which auto-land merges. When it is green again the
// issue closes. Reads the runs and commits through the API; nothing from the event but the shas.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitHubApi } from "../deploy/github.ts";
import { AUTO_REVERT_LABEL, arrayOf, BOT_ID, culpritOf, ensureLabel, existingRevert, field, git, request, revertBranch } from "./main-red.ts";
import { keptLine, keptParagraph, stageRevert } from "./revert.ts";

export const DEV_RED_LABEL = "dev-red";
export const DEV_RED_TITLE = "dev is red";
export const DEV_GATE_WORKFLOW = "dev-gate.yml";
const short = (sha: string): string => sha.slice(0, 9);

export interface DevCommit {
  readonly sha: string;
  readonly subject: string;
  readonly parents: number;
}

export interface DevFacts {
  /** The tip this run judged. */
  readonly tip: string;
  /** dev's tip before the push that started the run. */
  readonly before: string;
  readonly failed: readonly string[];
  readonly runUrl: string;
  /** The newest earlier run of the gate that passed on an ancestor of the tip: its commit and the commits after it up to the tip, oldest first. */
  readonly green?: { readonly sha: string; readonly commits: readonly DevCommit[] };
  readonly issue?: { readonly number: number };
  readonly revertExists: boolean;
}

export type DevAction =
  | { readonly kind: "close"; readonly issue: number; readonly note: string }
  | { readonly kind: "issue"; readonly issue: number | undefined; readonly title: string; readonly body: string }
  | { readonly kind: "revert"; readonly sha: string; readonly subject: string };

/** The first red commit and whether it is the clear breaker: the previous tip was green, so this commit alone separates green from red. */
export function firstRed(facts: DevFacts): { readonly commit: DevCommit | undefined; readonly clear: boolean } {
  const { green } = facts;
  if (green === undefined) {
    return { commit: undefined, clear: false };
  }
  const commit = green.commits[0];
  return { commit, clear: commit !== undefined && green.commits.length === 1 && green.sha === facts.before && commit.parents === 1 };
}

export function redBody(facts: DevFacts, culprit: DevCommit | undefined, clear: boolean): string {
  const range = facts.green?.commits ?? [];
  return [
    `<!-- dev-red sha=${facts.tip} -->`,
    `dev's gate is red at \`${short(facts.tip)}\`: ${facts.failed.join(", ")} failed. ${facts.runUrl}`,
    "",
    culprit === undefined
      ? "No earlier green run of the gate is an ancestor of this tip, so the first red commit is not known."
      : `First red commit: \`${short(culprit.sha)}\` ${culprit.subject}${clear ? " (the tip before it was green, and it is the only commit since: a revert is opened)" : ""}.`,
    ...(range.length > 1
      ? [
          "",
          `Commits since the last green run (\`${short(facts.green?.sha ?? "")}\`), oldest first:`,
          ...range.slice(0, 40).map((c) => `- \`${short(c.sha)}\` ${c.subject}`),
        ]
      : []),
    "",
    "dev keeps merging and deploying while this is open; the issue closes itself when the gate is green on the newest tip.",
  ].join("\n");
}

export function planDevRed(facts: DevFacts): DevAction[] {
  if (facts.failed.length === 0) {
    return facts.issue === undefined ? [] : [{ kind: "close", issue: facts.issue.number, note: `Green at \`${short(facts.tip)}\`. ${facts.runUrl}` }];
  }
  const { commit, clear } = firstRed(facts);
  const actions: DevAction[] = [{ kind: "issue", issue: facts.issue?.number, title: DEV_RED_TITLE, body: redBody(facts, commit, clear) }];
  if (clear && commit !== undefined && !facts.revertExists) {
    actions.push({ kind: "revert", sha: commit.sha, subject: commit.subject });
  }
  return actions;
}

interface Run {
  readonly sha: string;
  readonly conclusion: string | undefined;
}

async function recentRuns(api: GitHubApi): Promise<Run[]> {
  const what = "listing the dev gate's runs";
  const body = await request(api, "GET", `actions/workflows/${DEV_GATE_WORKFLOW}/runs?branch=dev&event=push&status=completed&per_page=30`, what);
  return arrayOf(body, "workflow_runs", what).map((run) => ({
    sha: String(field(run, "head_sha")),
    conclusion: field(run, "conclusion") as string | undefined,
  }));
}

/** The newest green run on an ancestor of the tip, with the commits since it. */
export async function lastGreen(api: GitHubApi, tip: string): Promise<DevFacts["green"]> {
  for (const run of await recentRuns(api)) {
    if (run.conclusion !== "success" || run.sha === tip) {
      continue;
    }
    const what = `comparing ${short(run.sha)} with the tip`;
    const compared = await request(api, "GET", `compare/${run.sha}...${tip}`, what, undefined, [404]);
    if (compared !== undefined && ["ahead", "identical"].includes(String(field(compared, "status")))) {
      const commits = arrayOf(compared, "commits", what).map((commit) => ({
        sha: String(field(commit, "sha")),
        subject: String(field(field(commit, "commit"), "message") ?? "").split("\n")[0] ?? "",
        parents: arrayOf(commit, "parents", what).length,
      }));
      return { sha: run.sha, commits };
    }
  }
  return undefined;
}

/**
 * Where a run's checks start (dev-gate.yml's `base` job): the commit of the newest green run on an ancestor of the tip, the one the report names the first
 * red commit from. A run a newer push replaced while it waited, and a red run, leave their commits to the run that finishes. With no green run known, the
 * push's own range: the tip before it when that is a commit here, else the tip's parent. A green sha that isn't 40 hex counts as none.
 */
export function gateBase(green: string | undefined, before: string, parent: string, isCommit: (sha: string) => boolean): string {
  const sha = /^[0-9a-f]{40}$/;
  if (green !== undefined && sha.test(green)) {
    return green;
  }
  return sha.test(before) && !/^0+$/.test(before) && isCommit(before) ? before : parent;
}

async function openIssue(api: GitHubApi): Promise<{ number: number } | undefined> {
  const what = "listing the open dev-red issues";
  const found = arrayOf(await request(api, "GET", `issues?labels=${DEV_RED_LABEL}&state=open&per_page=30`, what), undefined, what).filter(
    (issue) => field(issue, "pull_request") === undefined,
  );
  const number = found.map((issue) => Number(field(issue, "number"))).sort((a, b) => a - b)[0];
  return number === undefined ? undefined : { number };
}

/** Commits the revert of `sha` on a branch cut from dev's tip, and pushes it. Returns the migration files it kept. */
export async function pushRevert(api: GitHubApi, remote: string, sha: string, subject: string, runUrl: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "dev-red-"));
  try {
    const run = (...args: string[]): Promise<string> => git(dir, api.token, args);
    await run("init", "--quiet");
    await run("config", "user.name", "github-actions[bot]");
    await run("config", "user.email", `${BOT_ID}+github-actions[bot]@users.noreply.github.com`);
    await run("config", "commit.gpgsign", "false");
    await run("fetch", "--quiet", "--depth=50", remote, "+refs/heads/dev:refs/remotes/origin/dev");
    await run("checkout", "--quiet", "-B", revertBranch(sha), "refs/remotes/origin/dev");
    const kept = await stageRevert(run, sha, "dev");
    const message = [`Revert ${subject}`, "", `This reverts commit ${sha}, the first commit whose gate failed on dev: ${runUrl}`, ...keptLine(kept)];
    await run("commit", "--quiet", "--no-verify", "-m", message.join("\n"));
    await run("push", "--quiet", remote, `HEAD:refs/heads/${revertBranch(sha)}`);
    return kept;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function ensureIssueLabel(api: GitHubApi): Promise<void> {
  await request(api, "POST", "labels", "creating the dev-red label", { name: DEV_RED_LABEL, color: "B60205", description: "dev's gate is red" }, [422]);
}

export interface DevRedInput {
  readonly tip: string;
  readonly before: string;
  readonly failed: readonly string[];
  readonly runUrl: string;
  readonly remote: string;
}

async function apply(api: GitHubApi, input: DevRedInput, action: DevAction): Promise<string> {
  if (action.kind === "close") {
    await request(api, "POST", `issues/${action.issue}/comments`, "commenting on the dev-red issue", { body: action.note });
    await request(api, "PATCH", `issues/${action.issue}`, "closing the dev-red issue", { state: "closed", state_reason: "completed" });
    return `closed #${action.issue}`;
  }
  if (action.kind === "issue") {
    await ensureIssueLabel(api);
    if (action.issue === undefined) {
      const made = await request(api, "POST", "issues", "opening the dev-red issue", { title: action.title, body: action.body, labels: [DEV_RED_LABEL] });
      return `opened issue #${String(field(made, "number"))}`;
    }
    await request(api, "PATCH", `issues/${action.issue}`, "updating the dev-red issue", { body: action.body });
    const still = `Still red at \`${short(input.tip)}\`: ${input.failed.join(", ")}. ${input.runUrl}`;
    await request(api, "POST", `issues/${action.issue}/comments`, "commenting on the dev-red issue", { body: still });
    return `updated issue #${action.issue}`;
  }
  const culprit = await culpritOf(api, action.sha);
  const title = culprit.pull?.title ?? action.subject;
  const kept = await pushRevert(api, input.remote, action.sha, title, input.runUrl);
  const named = culprit.pull === undefined ? `\`${short(action.sha)}\`` : `#${culprit.pull.number}`;
  const opened = await request(api, "POST", "pulls", "opening the revert pull request", {
    title: `Revert ${title.replace(/\s*\(#\d+\)$/, "")}`,
    head: revertBranch(action.sha),
    base: "dev",
    body: [
      `Reverts ${named}, the first commit whose gate failed on dev (the tip before it was green): ${input.runUrl}`,
      ...keptParagraph(kept, "dev"),
      "",
      "Opened by dev-gate.yml. auto-land merges it; to keep the change instead, close this pull request and land a fix. A lane reverted from dev re-lands with its fix in a new PR.",
    ].join("\n"),
  });
  await ensureLabel(api, Number(field(opened, "number")));
  return `opened revert #${String(field(opened, "number"))} of ${short(action.sha)} (${AUTO_REVERT_LABEL})`;
}

/** One pass: reads what it needs, plans, acts. Says what it did. */
export async function devRed(api: GitHubApi, input: DevRedInput): Promise<string> {
  const issue = await openIssue(api);
  const green = input.failed.length === 0 ? undefined : await lastGreen(api, input.tip);
  const probe = {
    tip: input.tip,
    before: input.before,
    failed: input.failed,
    runUrl: input.runUrl,
    ...(green === undefined ? {} : { green }),
    ...(issue === undefined ? {} : { issue }),
  };
  const { commit, clear } = firstRed({ ...probe, revertExists: false });
  const existing = clear && commit !== undefined ? await existingRevert(api, commit.sha) : { branch: false };
  const said: string[] = [];
  for (const action of planDevRed({ ...probe, revertExists: existing.branch || existing.pull !== undefined })) {
    said.push(await apply(api, input, action));
  }
  return `dev-red: ${said.join("; ") || (input.failed.length === 0 ? "green, no open issue" : "nothing to do")}.`;
}
