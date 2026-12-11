import { describe, expect, it } from "vitest";
import type { RunJob, SuccessfulRun } from "../deploy/deploys.ts";
import { certified, certifiedForProduction, lastGreen, MAIN_REF, PRODUCTION_REF, passedOnMain } from "./last-green.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const run = (id: number, headSha: string, event: string, minute = id): SuccessfulRun => ({ id, headSha, event, startedAt: Date.UTC(2026, 0, 1, 0, minute) });
const checks = (conclusion: string | undefined, labels: string[] | undefined, attempt?: number): RunJob => ({
  name: "checks",
  conclusion,
  completedAt: 1,
  ...(labels === undefined ? {} : { labels }),
  ...(attempt === undefined ? {} : { attempt }),
});
const MAIN = ["self-hosted", "sylo-main"];
const PR = ["self-hosted", "sylo-pr"];
const ELSEWHERE = ["self-hosted", "ubuntu-latest"];

/** A clone where `ancestors` are the commits that are ancestors of the head. */
const gitWith =
  (ancestors: readonly string[]) =>
  (args: readonly string[]): string => {
    if (args[0] === "merge-base" && args[1] === "--is-ancestor" && ancestors.includes(args[2] ?? "")) {
      return "";
    }
    throw new Error("not an ancestor");
  };

function sources(runs: SuccessfulRun[], jobs: Record<number, RunJob[]>, ancestors: readonly string[] = []) {
  return { runs: async () => runs, jobsOf: async (id: number) => jobs[id] ?? [], git: gitWith(ancestors) };
}

describe("passedOnMain", () => {
  it("needs the checks job to have succeeded on a trusted pool, by its latest attempt", () => {
    expect(passedOnMain([checks("success", MAIN)])).toBe(true);
    // The full run's checks runs on the fast pool now (gate.yml): it certifies too, as it reads no secret.
    expect(passedOnMain([checks("success", PR)])).toBe(true);
    expect(passedOnMain([checks("success", ELSEWHERE)])).toBe(false);
    expect(passedOnMain([checks("success", undefined)])).toBe(false);
    expect(passedOnMain([checks("failure", MAIN)])).toBe(false);
    expect(passedOnMain([checks("failure", MAIN, 1), checks("success", PR, 2)])).toBe(true);
    expect(passedOnMain([checks("success", MAIN, 1), checks("failure", PR, 2)])).toBe(false);
    expect(passedOnMain([{ name: "gitleaks", conclusion: "success", completedAt: 1, labels: MAIN }])).toBe(false);
    expect(passedOnMain([])).toBe(false);
  });
});

describe("lastGreen", () => {
  it("is the newest full run that passed on a trusted pool at an ancestor of the head", async () => {
    const found = await lastGreen(
      sha(9),
      sources([run(1, sha(1), "schedule"), run(2, sha(2), "workflow_dispatch")], { 1: [checks("success", MAIN)], 2: [checks("success", PR)] }, [
        sha(1),
        sha(2),
      ]),
    );
    expect(found.sha).toBe(sha(2));
  });

  it("ignores a pull request's run, a run on another pool, and a commit that isn't an ancestor", async () => {
    const found = await lastGreen(
      sha(9),
      sources(
        [run(5, sha(5), "pull_request"), run(4, sha(4), "schedule"), run(3, sha(3), "schedule"), run(2, sha(2), "schedule"), run(1, sha(1), "schedule")],
        {
          5: [checks("success", MAIN)],
          4: [checks("success", ELSEWHERE)],
          3: [checks("success", MAIN)],
          2: [checks("failure", MAIN)],
          1: [checks("success", PR)],
        },
        [sha(1), sha(4), sha(5)],
      ),
    );
    // 5 is a pull request's, 4 ran on a pool that isn't trusted, 3 is not an ancestor, 2 failed: 1 is the one.
    expect(found.sha).toBe(sha(1));
  });

  it("is undefined when none qualifies, and when GitHub can't be read", async () => {
    expect((await lastGreen(sha(9), sources([run(1, sha(1), "pull_request")], { 1: [checks("success", MAIN)] }, [sha(1)]))).sha).toBeUndefined();
    const broken = { runs: async (): Promise<SuccessfulRun[]> => Promise.reject(new Error("HTTP 502")), jobsOf: async () => [], git: gitWith([]) };
    const found = await lastGreen(sha(9), broken);
    expect(found.sha).toBeUndefined();
    expect(found.log).toContain("HTTP 502");
  });
});

/** A clone where each ref has the commits listed for it as its ancestors, and nothing else is an ancestor of anything. */
const gitOf =
  (branches: Readonly<Record<string, readonly string[]>>) =>
  (args: readonly string[]): string => {
    if (args[0] === "merge-base" && args[1] === "--is-ancestor" && (branches[args[3] ?? ""] ?? []).includes(args[2] ?? "")) {
      return "";
    }
    throw new Error("not an ancestor");
  };

describe("certified", () => {
  const onMain = (runs: SuccessfulRun[], jobs: Record<number, RunJob[]>, commits: readonly string[] = [sha(1), sha(2)]) => ({
    runs: async () => runs,
    jobsOf: async (id: number) => jobs[id] ?? [],
    git: gitOf({ [MAIN_REF]: commits }),
  });

  it("takes a full run at exactly the commit, passed on either trusted pool, and nothing nearer", async () => {
    const jobs = { 1: [checks("success", PR)], 2: [checks("success", MAIN)], 3: [checks("success", ELSEWHERE)] };
    expect((await certified(sha(1), onMain([run(1, sha(1), "schedule")], jobs))).ok).toBe(true);
    expect((await certified(sha(1), onMain([run(1, sha(1), "workflow_dispatch")], jobs))).ok).toBe(true);
    expect((await certified(sha(1), onMain([run(2, sha(1), "schedule")], jobs))).ok).toBe(true);
    expect((await certified(sha(1), onMain([run(3, sha(1), "schedule")], jobs))).ok).toBe(false);
    expect((await certified(sha(2), onMain([run(1, sha(1), "schedule")], jobs))).ok).toBe(false);
    expect((await certified(sha(1), onMain([run(1, sha(1), "pull_request")], jobs))).ok).toBe(false);
    expect((await certified(sha(1), onMain([run(1, sha(1), "push")], jobs))).ok).toBe(false);
  });

  // GitHub lists runs by the name `main`, which a run started from a tag named `main` answers to, at that tag's commit.
  it("refuses a commit that is not main's in the clone, though a run named for main passed at it, and reads no run for it", async () => {
    const jobs = { 1: [checks("success", PR)] };
    const notOnMain = onMain([run(1, sha(9), "workflow_dispatch")], jobs);
    const answer = await certified(sha(9), notOnMain);
    expect(answer.ok).toBe(false);
    expect(answer.log).toContain("is not a commit of main");
    let read = 0;
    const counted = {
      ...notOnMain,
      runs: async () => {
        read += 1;
        return [];
      },
    };
    await certified(sha(9), counted);
    expect(read).toBe(0);
    // A commit of the production branch alone is not main's either.
    const onProduction = { ...notOnMain, git: gitOf({ [PRODUCTION_REF]: [sha(9)] }) };
    expect((await certified(sha(9), onProduction)).ok).toBe(false);
  });

  it("is not certified when the runs can't be read", async () => {
    const broken = { ...onMain([], {}), runs: async (): Promise<SuccessfulRun[]> => Promise.reject(new Error("HTTP 502")) };
    expect((await certified(sha(1), broken)).ok).toBe(false);
  });
});

describe("certifiedForProduction", () => {
  const jobs = { 1: [checks("success", PR)], 2: [checks("success", MAIN)], 3: [checks("success", ELSEWHERE)], 4: [checks("failure", PR)] };
  const Hotfix = sha(7);
  const from = (main: SuccessfulRun[], production: SuccessfulRun[], branches: Readonly<Record<string, readonly string[]>>) => ({
    runs: async () => main,
    productionRuns: async () => production,
    jobsOf: async (id: number) => (jobs as Record<number, RunJob[]>)[id] ?? [],
    git: gitOf(branches),
  });
  const Both = { [MAIN_REF]: [sha(1)], [PRODUCTION_REF]: [sha(1), Hotfix] };

  it("does not take a full run of main: a commit of both branches is certified only once the push to the production branch passed at it", async () => {
    const nightly = await certifiedForProduction(sha(1), from([run(1, sha(1), "schedule")], [], Both));
    expect(nightly.ok).toBe(false);
    expect(nightly.log).toContain("has no passed run of gate.yml for a push to the production branch");
    expect((await certifiedForProduction(sha(1), from([run(1, sha(1), "schedule")], [run(4, sha(1), "push")], Both))).ok, "its push run failed").toBe(false);
    expect((await certifiedForProduction(sha(1), from([], [run(1, sha(1), "push")], Both))).ok).toBe(true);
  });

  it("takes a hotfix that is on the production branch alone, once the gate's run for the push to that branch passed at exactly it", async () => {
    const answer = await certifiedForProduction(Hotfix, from([], [run(1, Hotfix, "push")], Both));
    expect(answer.ok).toBe(true);
    expect(answer.log).toContain("production branch's full run");
    expect((await certifiedForProduction(Hotfix, from([], [run(2, Hotfix, "push")], Both))).ok).toBe(true);
  });

  it("refuses a commit no push run passed at", async () => {
    const answer = await certifiedForProduction(Hotfix, from([run(1, sha(1), "schedule")], [run(2, sha(1), "push")], Both));
    expect(answer.ok).toBe(false);
    expect(answer.log).toContain("for a push to the production branch");
    expect((await certifiedForProduction(sha(1), from([], [], Both))).ok).toBe(false);
  });

  it("counts the production branch's run only for a push, at exactly the commit, with checks passed on a trusted pool", async () => {
    for (const event of ["workflow_dispatch", "schedule", "pull_request", "workflow_run"]) {
      expect((await certifiedForProduction(Hotfix, from([], [run(1, Hotfix, event)], Both))).ok, event).toBe(false);
    }
    expect((await certifiedForProduction(Hotfix, from([], [run(1, sha(1), "push")], Both))).ok, "another commit").toBe(false);
    expect((await certifiedForProduction(Hotfix, from([], [run(3, Hotfix, "push")], Both))).ok, "another pool").toBe(false);
    expect((await certifiedForProduction(Hotfix, from([], [run(4, Hotfix, "push")], Both))).ok, "checks failed").toBe(false);
    expect((await certifiedForProduction(Hotfix, from([], [run(5, Hotfix, "push")], Both))).ok, "no checks job").toBe(false);
  });

  it("never lets one branch's run stand for the other's: a push run named for main, or a full run named for production, certifies nothing", async () => {
    expect((await certifiedForProduction(Hotfix, from([run(1, Hotfix, "push")], [], Both))).ok).toBe(false);
    expect((await certifiedForProduction(Hotfix, from([run(1, Hotfix, "schedule")], [], Both))).ok, "a run named for main, off main").toBe(false);
  });

  // The run list is asked by name: a tag named `production`, pushed at a commit whose workflow file starts on it, answers as the branch does.
  it("refuses a commit that is not on the production branch in the clone, though a push run named for production passed at it", async () => {
    const stray = sha(9);
    const answer = await certifiedForProduction(stray, from([], [run(1, stray, "push")], Both));
    expect(answer.ok).toBe(false);
    expect(answer.log).toContain("is not a commit of the production branch");
    // And one on main alone, which the tag job's own ancestry check refuses before this, is not taken by the production path.
    expect((await certifiedForProduction(stray, from([], [run(1, stray, "push")], { [MAIN_REF]: [stray] }))).ok).toBe(false);
  });

  it("is not certified when the production branch's runs can't be read", async () => {
    const broken = { ...from([], [], Both), productionRuns: async (): Promise<SuccessfulRun[]> => Promise.reject(new Error("HTTP 502")) };
    const answer = await certifiedForProduction(Hotfix, broken);
    expect(answer.ok).toBe(false);
    expect(answer.log).toContain("couldn't be read");
  });
});
