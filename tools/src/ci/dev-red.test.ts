import { describe, expect, it } from "vitest";
import type { GitHubApi } from "../deploy/github.ts";
import { DEV_GATE_WORKFLOW, type DevFacts, firstRed, gateBase, lastGreen, planDevRed, redBody } from "./dev-red.ts";

const sha = (n: number): string => n.toString(16).padStart(40, "0");
const commit = (n: number, parents = 1) => ({ sha: sha(n), subject: `lane ${n}`, parents });
const base: DevFacts = { tip: sha(3), before: sha(2), failed: ["static"], runUrl: "https://example.com/run/1", revertExists: false };

describe("dev-red", () => {
  it("opens an issue and a revert when the only commit since a green tip is red", () => {
    const facts: DevFacts = { ...base, green: { sha: sha(2), commits: [commit(3)] } };
    expect(firstRed(facts).clear).toBe(true);
    const actions = planDevRed(facts);
    expect(actions.map((action) => action.kind)).toEqual(["issue", "revert"]);
    expect(actions[1]).toMatchObject({ kind: "revert", sha: sha(3) });
  });

  it("only names the first red commit when several landed since the last green run", () => {
    const facts: DevFacts = { ...base, green: { sha: sha(1), commits: [commit(2), commit(3)] } };
    const actions = planDevRed(facts);
    expect(actions.map((action) => action.kind)).toEqual(["issue"]);
    const body = redBody(facts, commit(2), false);
    expect(body).toContain("First red commit: `000000000` lane 2".replace("000000000", sha(2).slice(0, 9)));
    expect(body).toContain("lane 3");
  });

  it("never reverts when the previous tip was not the green one, the commit is a merge, or a revert exists", () => {
    expect(planDevRed({ ...base, before: sha(9), green: { sha: sha(2), commits: [commit(3)] } }).map((a) => a.kind)).toEqual(["issue"]);
    expect(planDevRed({ ...base, green: { sha: sha(2), commits: [commit(3, 2)] } }).map((a) => a.kind)).toEqual(["issue"]);
    expect(planDevRed({ ...base, revertExists: true, green: { sha: sha(2), commits: [commit(3)] } }).map((a) => a.kind)).toEqual(["issue"]);
  });

  it("opens an issue that says so when no green ancestor is known, and reverts nothing", () => {
    const actions = planDevRed(base);
    expect(actions.map((action) => action.kind)).toEqual(["issue"]);
    expect(actions[0]).toMatchObject({ body: expect.stringContaining("not known") });
  });

  it("updates the one open issue instead of opening another, and closes it when green", () => {
    expect(planDevRed({ ...base, issue: { number: 7 } })[0]).toMatchObject({ kind: "issue", issue: 7 });
    expect(planDevRed({ ...base, failed: [], issue: { number: 7 } })).toEqual([expect.objectContaining({ kind: "close", issue: 7 })]);
    expect(planDevRed({ ...base, failed: [] })).toEqual([]);
  });
});

function fakeApi(routes: Record<string, unknown>): GitHubApi {
  return {
    repository: "o/r",
    token: "t",
    baseUrl: "https://api.example.com",
    fetch: (async (url: string) => {
      const found = routes[url.replace("https://api.example.com/repos/o/r/", "")];
      return found === undefined ? new Response("", { status: 404 }) : new Response(JSON.stringify(found), { status: 200 });
    }) as unknown as typeof fetch,
  };
}

// Where dev-gate's checks start. A run that waited was replaced by a newer push's, and a red run covered its commits once: the run that finishes checks
// everything since the last green one, not only its own push.
describe("the gate's base", () => {
  const runs = `actions/workflows/${DEV_GATE_WORKFLOW}/runs?branch=dev&event=push&status=completed&per_page=30`;
  const listed = (n: number) => ({ sha: sha(n), commit: { message: `lane ${n}` }, parents: [{}] });
  const ahead = (...ns: number[]) => ({ status: "ahead", commits: ns.map(listed) });

  it("starts at the newest green run on an ancestor of the tip, past a red run and a run on another line", async () => {
    const api = fakeApi({
      [runs]: {
        workflow_runs: [
          { head_sha: sha(9), conclusion: "success" },
          { head_sha: sha(5), conclusion: "failure" },
          { head_sha: sha(4), conclusion: "success" },
          { head_sha: sha(2), conclusion: "success" },
        ],
      },
      [`compare/${sha(4)}...${sha(9)}`]: { status: "diverged", commits: [] },
      [`compare/${sha(2)}...${sha(9)}`]: ahead(3, 5, 9),
    });
    const green = await lastGreen(api, sha(9));
    expect(green?.sha).toBe(sha(2));
    // The push brought only sha(9), after sha(8): its own range would leave sha(3) and sha(5) unchecked.
    expect(gateBase(green?.sha, sha(8), sha(8), () => true)).toBe(sha(2));
  });

  it("falls back to the push's own range when no green run is known: the tip before it, or the tip's parent", () => {
    expect(gateBase(undefined, sha(8), sha(7), () => true)).toBe(sha(8));
    expect(gateBase(undefined, sha(8), sha(7), () => false)).toBe(sha(7));
    expect(gateBase(undefined, "0".repeat(40), sha(7), () => true)).toBe(sha(7));
    expect(gateBase(undefined, "", sha(7), () => true)).toBe(sha(7));
    // What the API gave as a green run's commit reaches a shell and a range: anything but a full sha is no green run.
    expect(gateBase("main; rm -rf /", sha(8), sha(7), () => true)).toBe(sha(8));
    expect(gateBase(sha(2).slice(0, 9), sha(8), sha(7), () => true)).toBe(sha(8));
  });
});
