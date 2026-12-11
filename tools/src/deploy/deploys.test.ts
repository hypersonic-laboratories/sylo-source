import { afterEach, describe, expect, it, vi } from "vitest";
import { JOBS_AT_ONCE, lastDeploys, listRunJobs, listRuns, listSuccessfulRuns, MAX_RUN_MS, MAX_RUNS_READ, type RunJob, type WorkflowRun } from "./deploys.ts";
import { gitHubApi } from "./github.ts";

const TOKEN = "test-token-not-real";
const sha = (n: number) => n.toString(16).padStart(40, "0");
const at = (minute: number) => Date.UTC(2026, 0, 1, 0, minute);
const iso = (minute: number) => new Date(at(minute)).toISOString().replace(".000", "");

// A fetch that answers from a table of "path?query" keys and records what it was asked.
function fakeFetch(routes: Record<string, { status: number; body: unknown }>) {
  const seen: { url: string; authorization: string | null }[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    seen.push({ url: url.toString(), authorization: new Headers(init?.headers).get("authorization") });
    const route = routes[`${url.pathname}${url.search}`];
    return route === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(route.body), { status: route.status });
  };
  return { fetcher: fetcher as typeof fetch, seen };
}

const api = (fetcher: typeof fetch) => gitHubApi("owner/repo", TOKEN, "https://api.example.com/", fetcher);
const runsQuery = ["branch=main", "exclude_pull_requests=true", "per_page=100"].join("&");
const runsPath = `/repos/owner/repo/actions/workflows/deploy.yml/runs?${runsQuery}`;
const jobsPath = (run: number, page = 1) => `/repos/owner/repo/actions/runs/${run}/jobs?filter=all&per_page=100&page=${page}`;

describe("listRuns", () => {
  it("reads the workflow's runs on the branch, whatever started them, running ones too, sending the token only as a bearer header", async () => {
    const { fetcher, seen } = fakeFetch({
      [runsPath]: {
        status: 200,
        body: { total_count: 1, workflow_runs: [{ id: 7, head_sha: sha(1), run_started_at: iso(3), conclusion: "cancelled", event: "push" }] },
      },
    });
    expect(await listRuns(api(fetcher), "deploy.yml", "main")).toEqual([{ id: 7, headSha: sha(1), startedAt: at(3) }]);
    expect(seen).toEqual([{ url: `https://api.example.com${runsPath}`, authorization: `Bearer ${TOKEN}` }]);
  });

  it("fails on an HTTP error without the token, and on a run it can't read", async () => {
    const denied = listRuns(api(fakeFetch({ [runsPath]: { status: 403, body: {} } }).fetcher), "deploy.yml", "main");
    await expect(denied).rejects.toThrow(/HTTP 403/);
    await expect(denied).rejects.not.toThrow(TOKEN);
    for (const run of [{ id: 7, head_sha: "HEAD", run_started_at: iso(3) }, { id: 7, head_sha: sha(1), run_started_at: null }, { head_sha: sha(1) }]) {
      const { fetcher } = fakeFetch({ [runsPath]: { status: 200, body: { workflow_runs: [run] } } });
      await expect(listRuns(api(fetcher), "deploy.yml", "main")).rejects.toThrow();
    }
    await expect(listRuns(api(fakeFetch({ [runsPath]: { status: 200, body: [] } }).fetcher), "deploy.yml", "main")).rejects.toThrow(/no workflow_runs list/);
  });
});

describe("the commit a deploy run deployed", () => {
  it("is the one its run-name says, as a nightly or a promotion runs at main's tip but deploys another; a bare title says nothing", async () => {
    const body = {
      workflow_runs: [
        { id: 7, head_sha: sha(1), run_started_at: iso(3), display_title: `staging ${sha(9)}` },
        { id: 8, head_sha: sha(2), run_started_at: iso(4), display_title: "Fix a thing" },
        { id: 9, head_sha: sha(3), run_started_at: iso(5), display_title: `staging ${sha(10).toUpperCase()}` },
      ],
    };
    const { fetcher } = fakeFetch({ [runsPath]: { status: 200, body } });
    expect((await listRuns(api(fetcher), "deploy.yml", "main")).map((run) => run.headSha)).toEqual([sha(9), sha(2), sha(3)]);
  });
});

describe("listSuccessfulRuns", () => {
  const path = (workflow: string) => `/repos/owner/repo/actions/workflows/${workflow}/runs?branch=main&status=success&exclude_pull_requests=true&per_page=100`;

  it("asks for the runs that succeeded, names each one's event, and takes the commit from the run, never from its title", async () => {
    const body = { workflow_runs: [{ id: 5, head_sha: sha(1), run_started_at: iso(1), event: "schedule", display_title: `staging ${sha(9)}` }] };
    const { fetcher, seen } = fakeFetch({ [path("gate.yml")]: { status: 200, body } });
    expect(await listSuccessfulRuns(api(fetcher), "gate.yml", "main")).toEqual([{ id: 5, headSha: sha(1), startedAt: at(1), event: "schedule" }]);
    expect(seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("fails on a run with no event", async () => {
    const body = { workflow_runs: [{ id: 5, head_sha: sha(1), run_started_at: iso(1) }] };
    await expect(listSuccessfulRuns(api(fakeFetch({ [path("gate.yml")]: { status: 200, body } }).fetcher), "gate.yml", "main")).rejects.toThrow(/no event/);
  });
});

describe("a job's labels", () => {
  it("are the ones it asked its runner for, when listed", async () => {
    const { fetcher } = fakeFetch({
      [jobsPath(3)]: {
        status: 200,
        body: {
          jobs: [
            { name: "checks", conclusion: "success", completed_at: iso(2), labels: ["self-hosted", "sylo-main"] },
            { name: "x", conclusion: null, completed_at: null },
          ],
        },
      },
    });
    const jobs = await listRunJobs(api(fetcher), 3);
    expect(jobs.map((job) => job.labels)).toEqual([["self-hosted", "sylo-main"], undefined]);
  });
});

describe("listRunJobs", () => {
  it("notes whether a job's deploy step ran, which a guard that stopped it before, or a job replaced while it waited, never did", async () => {
    const step = (name: string, conclusion: string | null) => ({ name, conclusion });
    const { fetcher } = fakeFetch({
      [jobsPath(8)]: {
        status: 200,
        body: {
          jobs: [
            {
              name: "a",
              conclusion: "failure",
              completed_at: iso(1),
              steps: [step("Set up job", "success"), step("Deploy the edge Worker and more", "failure")],
            },
            { name: "b", conclusion: "cancelled", completed_at: iso(1), steps: [step("Deploy the web app", "cancelled")] },
            {
              name: "c",
              conclusion: "failure",
              completed_at: iso(1),
              steps: [step("A later push doesn't deploy instead", "failure"), step("Deploy the edge Worker", "skipped")],
            },
            { name: "d", conclusion: "cancelled", completed_at: iso(1), steps: [] },
            { name: "e", conclusion: "cancelled", completed_at: iso(1) },
            { name: "f", conclusion: "failure", completed_at: iso(1), steps: [step("Deploy the backend", null)] },
          ],
        },
      },
    });
    expect((await listRunJobs(api(fetcher), 8)).map((entry) => entry.deploying)).toEqual([true, true, undefined, undefined, undefined, undefined]);
  });

  it("reads every attempt's jobs, page by page", async () => {
    const job = (n: number) => ({ name: `job${n}`, conclusion: "success", completed_at: iso(n % 60), run_attempt: 1 });
    const { fetcher } = fakeFetch({
      [jobsPath(9, 1)]: { status: 200, body: { total_count: 101, jobs: Array.from({ length: 100 }, (_, n) => job(n)) } },
      [jobsPath(9, 2)]: { status: 200, body: { total_count: 101, jobs: [{ name: "staging", conclusion: null, completed_at: null }] } },
    });
    const jobs = await listRunJobs(api(fetcher), 9);
    expect(jobs).toHaveLength(101);
    expect(jobs[0]).toEqual({ name: "job0", conclusion: "success", completedAt: at(0), attempt: 1 });
    expect(jobs[100]).toEqual({ name: "staging", conclusion: undefined, completedAt: undefined });
  });
});

describe("lastDeploys", () => {
  const run = (id: number, headSha: string, startedAt: number): WorkflowRun => ({ id, headSha, startedAt });
  const job = (name: string, conclusion: string | undefined, completedAt?: number, deploying?: boolean): RunJob => ({
    name,
    conclusion,
    completedAt,
    ...(deploying === undefined ? {} : { deploying }),
  });

  function jobsFrom(table: Record<number, readonly RunJob[]>) {
    const asked: number[] = [];
    const jobsOf = async (runId: number) => {
      asked.push(runId);
      return table[runId] ?? [];
    };
    return { jobsOf, asked };
  }

  it("finds the run where the job last succeeded, past a run a newer push replaced and one where the job was skipped", async () => {
    const runs = [run(4, sha(4), at(40)), run(3, sha(3), at(30)), run(2, sha(2), at(20)), run(1, sha(1), at(10))];
    const { jobsOf, asked } = jobsFrom({
      // Run 3 was replaced while it waited: it never started a job. Run 4 is the one asking.
      2: [job("changes", "success", at(21)), job("staging", "skipped", at(21))],
      1: [job("staging", "success", at(15))],
    });
    const found = await lastDeploys(runs, jobsOf, ["staging"], 4);
    expect(found.get("staging")).toEqual({ sha: sha(1), runId: 1, completedAt: at(15), doubt: undefined });
    expect(asked).toEqual([3, 2, 1]);
  });

  it("counts a job that deployed in a run that failed or was cancelled afterwards", async () => {
    const runs = [run(2, sha(2), at(20)), run(1, sha(1), at(10))];
    const { jobsOf } = jobsFrom({
      2: [job("staging", "success", at(25)), job("staging-api", "cancelled", at(50))],
      1: [job("staging", "success", at(15))],
    });
    expect((await lastDeploys(runs, jobsOf, ["staging"], 99)).get("staging")?.sha).toBe(sha(2));
  });

  it("notes a failed or timed out deploy that ended after the last success, and not one before it or a skipped one", async () => {
    const runs = [run(4, sha(4), at(40)), run(3, sha(3), at(30)), run(2, sha(2), at(20)), run(1, sha(1), at(10))];
    const { jobsOf } = jobsFrom({
      4: [job("staging", "skipped", at(45)), job("staging-web", "timed_out", at(45), true), job("staging-link", "failure", at(45), true)],
      3: [job("staging", "failure", at(35), true), job("staging-link", "success", at(35))],
      2: [job("staging", "success", at(25)), job("staging-web", "success", at(25)), job("staging-link", "failure", at(25), true)],
      1: [job("staging", "success", at(15)), job("staging-web", "success", at(15)), job("staging-link", "success", at(15))],
    });
    const found = await lastDeploys(runs, jobsOf, ["staging", "staging-web", "staging-link"], 99);
    expect(found.get("staging")).toMatchObject({ sha: sha(2), doubt: "a later deploy of it failed" });
    expect(found.get("staging-web")).toMatchObject({ sha: sha(2), doubt: "a later deploy of it failed" });
    // Its failure in run 4 is the newest, after its success in run 3.
    expect(found.get("staging-link")).toMatchObject({ sha: sha(3), doubt: "a later deploy of it failed" });
    // A failure of the guard that stops a job when a later push deploys instead, or before any deploy step, put nothing live.
    const stopped = await lastDeploys(
      [run(2, sha(2), at(20)), run(1, sha(1), at(10))],
      jobsFrom({ 2: [job("staging", "failure", at(25), false)], 1: [job("staging", "success", at(15))] }).jobsOf,
      ["staging"],
      99,
    );
    expect(stopped.get("staging")).toMatchObject({ sha: sha(1), doubt: undefined });
    const quiet = await lastDeploys(
      [run(2, sha(2), at(20)), run(1, sha(1), at(10))],
      jobsFrom({ 2: [job("staging", "success", at(25))], 1: [job("staging", "failure", at(15), true)] }).jobsOf,
      ["staging"],
      99,
    );
    expect(quiet.get("staging")).toMatchObject({ sha: sha(2), doubt: undefined });
  });

  it("doubts a job whose deploy in an earlier run is still going, and one cancelled after it began, but not a newer run's pending job or one cancelled waiting", async () => {
    const runs = [run(4, sha(4), at(40)), run(3, sha(3), at(30)), run(2, sha(2), at(20)), run(1, sha(1), at(10))];
    const pending = job("staging", undefined);
    const { jobsOf } = jobsFrom({
      3: [job("staging-web", undefined), job("staging-link", "cancelled", at(35)), job("staging-api", "cancelled", at(35), true)],
      2: [pending, job("staging-web", "success", at(25)), job("staging-link", "success", at(25)), job("staging-api", "success", at(25))],
      1: [job("staging", "success", at(15))],
    });
    // Asked from run 3: run 2's pending staging deploy is in an earlier run, and run 3's own jobs are its own.
    const early = await lastDeploys(runs, jobsOf, ["staging", "staging-web"], 3);
    expect(early.get("staging")).toMatchObject({ sha: sha(1), doubt: "a deploy of it from an earlier run is still going" });
    expect(early.get("staging-web")?.doubt).toBeUndefined();
    // Asked from run 2: run 3's pending job is a newer run's, waiting behind this one; its job cancelled while waiting never began.
    const behind = jobsFrom({
      3: [job("staging-web", undefined), job("staging-link", "cancelled", at(35)), job("staging-api", "cancelled", at(35), true)],
      1: [job("staging-web", "success", at(15)), job("staging-link", "success", at(15)), job("staging-api", "success", at(15))],
    });
    const late = await lastDeploys(runs, behind.jobsOf, ["staging-web", "staging-link", "staging-api"], 2);
    expect(late.get("staging-web")?.doubt).toBeUndefined();
    expect(late.get("staging-link")?.doubt).toBeUndefined();
    expect(late.get("staging-api")?.doubt).toBe("a later deploy of it failed");
  });

  it("keeps each job's own last deploy", async () => {
    const runs = [run(2, sha(2), at(20)), run(1, sha(1), at(10))];
    const { jobsOf } = jobsFrom({
      2: [job("staging", "success", at(25)), job("staging-api", "failure", at(25))],
      1: [job("staging", "success", at(15)), job("staging-api", "success", at(15))],
    });
    const found = await lastDeploys(runs, jobsOf, ["staging", "staging-api"], 99);
    expect(found.get("staging")?.sha).toBe(sha(2));
    expect(found.get("staging-api")?.sha).toBe(sha(1));
  });

  it("finds nothing before the first deploy, and leaves out the run asking", async () => {
    expect((await lastDeploys([], jobsFrom({}).jobsOf, ["staging"], 1)).size).toBe(0);
    const { jobsOf, asked } = jobsFrom({ 5: [job("staging", "success", at(55))] });
    expect((await lastDeploys([run(5, sha(5), at(50))], jobsOf, ["staging"], 5)).size).toBe(0);
    expect(asked).toEqual([]);
  });

  it("takes an older run re-run last as the newest deploy", async () => {
    // Run 1, re-run after run 2 deployed, put its older commit back.
    const runs = [run(2, sha(2), at(20)), run(1, sha(1), at(30))];
    const { jobsOf } = jobsFrom({ 2: [job("staging", "success", at(25))], 1: [job("staging", "success", at(35))] });
    expect((await lastDeploys(runs, jobsOf, ["staging"], 99)).get("staging")?.sha).toBe(sha(1));
  });

  it("looks past a deploy a partial re-run kept from an earlier attempt, to a later one", async () => {
    // Run 2 deployed in its first attempt; run 1 deployed after it; run 2's re-run of another job started last.
    const runs = [run(2, sha(2), at(40)), run(1, sha(1), at(20))];
    const { jobsOf, asked } = jobsFrom({ 2: [job("staging", "success", at(15))], 1: [job("staging", "success", at(25))] });
    expect((await lastDeploys(runs, jobsOf, ["staging"], 99)).get("staging")?.sha).toBe(sha(1));
    expect(asked).toEqual([2, 1]);
  });

  it("stops once no older run can hold a later deploy: one that started more than the longest a run takes before it ended", async () => {
    const limit = MAX_RUN_MS / 60_000;
    const runs = [run(3, sha(3), at(0)), run(2, sha(2), at(-2)), run(1, sha(1), at(-limit - 10))];
    // Run 3 deployed just inside the limit after run 2 started: run 2 may have deployed later still, and is read; run 1 can't have, so what it
    // says, though asked for ahead, is not read.
    const beyond = job("staging", "success", at(limit * 2));
    const edge = jobsFrom({ 3: [job("staging", "success", at(limit - 3))], 2: [job("staging", "success", at(-1))], 1: [beyond] });
    expect((await lastDeploys(runs, edge.jobsOf, ["staging"], 99)).get("staging")?.sha).toBe(sha(3));
    // A deploy that ended more than the limit after run 2 started settles it.
    const settled = jobsFrom({ 3: [job("staging", "success", at(limit + 1))], 2: [beyond], 1: [beyond] });
    expect((await lastDeploys(runs, settled.jobsOf, ["staging"], 99)).get("staging")?.sha).toBe(sha(3));
  });

  it("reads past a newer deploy, as an older run that started before it ended may have deployed after it", async () => {
    // Runs overlap: run 1 started first but its deploy waited behind another and ended last, so it is the one live.
    const runs = [run(2, sha(2), at(20)), run(1, sha(1), at(10))];
    const { jobsOf, asked } = jobsFrom({ 2: [job("staging", "success", at(25))], 1: [job("staging", "success", at(30))] });
    expect((await lastDeploys(runs, jobsOf, ["staging"], 99)).get("staging")?.sha).toBe(sha(1));
    expect(asked).toEqual([2, 1]);
  });

  it("reads a bounded number of runs", async () => {
    const runs = Array.from({ length: MAX_RUNS_READ + 10 }, (_, n) => run(n + 1, sha(n + 1), at(n)));
    const { jobsOf, asked } = jobsFrom({});
    expect((await lastDeploys(runs, jobsOf, ["staging"], 0)).size).toBe(0);
    expect(asked).toHaveLength(MAX_RUNS_READ);
  });

  it("asks for the next runs' jobs together, no more than a few at once, and reads them in order", async () => {
    const runs = Array.from({ length: 30 }, (_, n) => run(30 - n, sha(30 - n), at(60 - n)));
    let inFlight = 0;
    let most = 0;
    const order: number[] = [];
    const jobsOf = async (runId: number): Promise<RunJob[]> => {
      order.push(runId);
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight--;
      return runId === 22 ? [job("staging", "success", at(100))] : [];
    };
    const found = await lastDeploys(runs, jobsOf, ["staging"], 99);
    // Run 22's deploy, the ninth newest, is the one found: the runs before it said nothing.
    expect(found.get("staging")?.sha).toBe(sha(22));
    expect(most).toBe(JOBS_AT_ONCE);
    expect(order.slice(0, JOBS_AT_ONCE)).toEqual(runs.slice(0, JOBS_AT_ONCE).map(({ id }) => id));
  });

  it("fails when a lookup of a run it reads fails, and not for one it asked for ahead and never read", async () => {
    const limit = MAX_RUN_MS / 60_000;
    const jobsOf = async (runId: number): Promise<RunJob[]> => {
      if (runId === 1) {
        throw new Error("HTTP 502");
      }
      return runId === 3 ? [job("staging", "success", at(limit * 3))] : [];
    };
    // Run 3's deploy settles run 2 and run 1, whose lookup failed but was never read.
    const settled = [run(3, sha(3), at(0)), run(2, sha(2), at(-1)), run(1, sha(1), at(-2))];
    expect((await lastDeploys(settled, jobsOf, ["staging"], 99)).get("staging")?.sha).toBe(sha(3));
    // Without it, run 1 is read, and the failure is the read's.
    const open = [run(3, sha(3), at(limit * 3)), run(2, sha(2), at(limit * 3 - 1)), run(1, sha(1), at(limit * 3 - 2))];
    await expect(lastDeploys(open, jobsOf, ["staging"], 99)).rejects.toThrow("HTTP 502");
  });
});

describe("GitHub 5xx retries", () => {
  afterEach(() => vi.useRealTimers());

  it("retries a 502 with a growing pause, then reads the answer, and gives up after a bounded number of tries", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const flaky = (async () =>
      ++calls <= 2 ? new Response("bad gateway", { status: 502 }) : new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 })) as typeof fetch;
    const read = listRuns(api(flaky), "deploy.yml", "main");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await read).toEqual([]);
    expect(calls).toBe(3);

    calls = 0;
    const down = (async () => {
      calls++;
      return new Response("", { status: 503 });
    }) as typeof fetch;
    const failed = expect(listRuns(api(down), "deploy.yml", "main")).rejects.toThrow(/HTTP 503/);
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;
    expect(calls).toBe(5);

    calls = 0;
    const denied = (async () => {
      calls++;
      return new Response("", { status: 403 });
    }) as typeof fetch;
    await expect(listRuns(api(denied), "deploy.yml", "main")).rejects.toThrow(/HTTP 403/);
    expect(calls).toBe(1);
  });
});
