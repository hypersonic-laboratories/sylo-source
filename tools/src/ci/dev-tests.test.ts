import { describe, expect, it } from "vitest";
import type { GitHubApi } from "../deploy/github.ts";
import { attribute, commentFor, failedIds, lastPassedTip, marker, parseObservations, reportDevTests, testedRange } from "./dev-tests.ts";

const sha = (n: number): string => n.toString(16).padStart(40, "0");
const A = "apps/a/a.test.ts::a works";
const A2 = "apps/a/a.test.ts::a also works";
const B = "packages/b/b.test.ts::b works";
const C = "tools/c.test.ts::c works";
const D = "tools/d.test.ts::d works";

function fakeApi(routes: Record<string, unknown>, posted: { path: string; body: unknown }[] = []): GitHubApi {
  return {
    repository: "o/r",
    token: "t",
    baseUrl: "https://api.example.com",
    fetch: (async (url: string, init?: { method?: string; body?: string }) => {
      const path = url.replace("https://api.example.com/repos/o/r/", "");
      if (init?.method === "POST") {
        posted.push({ path, body: JSON.parse(init.body ?? "null") });
        return new Response("{}", { status: 201 });
      }
      const found = routes[path];
      return found === undefined ? new Response("", { status: 404 }) : new Response(JSON.stringify(found), { status: 200 });
    }) as unknown as typeof fetch,
  };
}

describe("attribute", () => {
  const range = [sha(1), sha(2), sha(3), sha(4)];

  it("blames each failing test on the first merge where it fails, so a red with several causes names every culprit", () => {
    const seen = parseObservations([`${sha(2)}\t${A}`, `${sha(2)}\t${A2}`, `${sha(3)}\t${B}`, `${sha(4)}\t${B}`, `${sha(4)}\t${C}`].join("\n"), range);
    const result = attribute([A, A2, B, C], seen);
    expect(result.culprits).toEqual([
      { sha: sha(2), ids: [A, A2] },
      { sha: sha(3), ids: [B] },
      { sha: sha(4), ids: [C] },
    ]);
    expect(result.earlier).toEqual([]);
    expect(result.unexplained).toEqual([]);
  });

  it("leaves a test that already failed before the range to the earlier merge, and one that fails at no merge alone unexplained", () => {
    const seen = parseObservations([`base\t${D}`, `${sha(1)}\t${D}`, `${sha(3)}\t${A}`].join("\n"), range);
    const result = attribute([D, A, C], seen);
    expect(result.earlier).toEqual([D]);
    expect(result.culprits).toEqual([{ sha: sha(3), ids: [A] }]);
    expect(result.unexplained).toEqual([C]);
  });

  it("ignores an observation naming a commit outside the range", () => {
    expect(attribute([A], parseObservations(`${sha(9)}\t${A}`, range)).unexplained).toEqual([A]);
  });
});

describe("commentFor", () => {
  it("names the failing files first and carries the marker", () => {
    const text = commentFor(sha(2), [A, A2, B], "https://example.com/run/1");
    expect(text.startsWith(marker(sha(2)))).toBe(true);
    expect(text).toContain("- `apps/a/a.test.ts`");
    expect(text).toContain("- `apps/a/a.test.ts::a works`");
    expect(text).toContain("- `packages/b/b.test.ts`");
    expect(text).toContain("Nothing is reverted");
  });
});

describe("failedIds", () => {
  it("collects the tests-failed ids of the failed jobs, less the known-red ones", async () => {
    const api = fakeApi({
      "actions/runs/5/jobs?filter=latest&per_page=100": {
        jobs: [
          { id: 11, conclusion: "failure" },
          { id: 12, conclusion: "success" },
        ],
      },
      "check-runs/11/annotations?per_page=100&page=1": [
        { title: "tests-failed", message: `${A}\n${B}\n${C}\n${B}\ntools/e.test.ts::100% sure\n../x.test.ts::bad\nsrc/not-a-test.ts::x` },
        { title: "known-red", message: "x" },
        {
          title: "test failed twice",
          message: `They failed the retry too, so they are broken, not flaky:\n${A.split("::")[0]}\n${B.split("::")[0]}\nThese passed the retry (flaky, not broken):\ntools/e.test.ts`,
        },
      ],
    });
    // tools/e.test.ts passed its retry in the job: a flake is not chased.
    expect(await failedIds(api, 5, new Set([C]))).toEqual([A, B]);
  });
});

describe("testedRange", () => {
  it("lists the merges after the base oldest first, and the newest forty of the tip's history when there is no base", () => {
    const calls: string[][] = [];
    const git = (args: string[]): string => {
      calls.push(args);
      return [sha(1), sha(2), "not a sha"].join("\n");
    };
    expect(testedRange(sha(0), sha(2), git)).toEqual([sha(1), sha(2)]);
    expect(calls[0]).toEqual(["rev-list", "--first-parent", "--reverse", `${sha(0)}..${sha(2)}`]);
    expect(testedRange("", sha(2), git)).toEqual([sha(1), sha(2)]);
    expect(calls[1]).toEqual(["rev-list", "--first-parent", "--reverse", "-n", "40", sha(2)]);
  });
});

describe("lastPassedTip", () => {
  it("takes the newest passed run that is an ancestor of the tip, never the tip itself", async () => {
    const api = fakeApi({
      "actions/workflows/dev-tests.yml/runs?branch=dev&event=push&status=success&per_page=30": {
        workflow_runs: [{ head_sha: sha(9) }, { head_sha: sha(5) }, { head_sha: sha(3) }],
      },
    });
    expect(await lastPassedTip(api, sha(9), (one) => one === sha(3))).toBe(sha(3));
    expect(await lastPassedTip(api, sha(9), () => false)).toBeUndefined();
  });
});

describe("reportDevTests", () => {
  const pulls = (n: number, merge: string) => [{ number: n, merge_commit_sha: merge, merged_at: "2026-12-02T00:00:00Z" }];

  it("comments once on each culprit's pull request and never on one told already", async () => {
    const posted: { path: string; body: unknown }[] = [];
    const api = fakeApi(
      {
        [`commits/${sha(2)}/pulls?per_page=30`]: pulls(11, sha(2)),
        [`commits/${sha(3)}/pulls?per_page=30`]: pulls(12, sha(3)),
        "issues/11/comments?per_page=100&page=1": [],
        "issues/12/comments?per_page=100&page=1": [{ body: `${marker(sha(3))}\nearlier` }],
      },
      posted,
    );
    const attribution = {
      culprits: [
        { sha: sha(2), ids: [A, A2] },
        { sha: sha(3), ids: [B] },
        { sha: sha(8), ids: [C] },
      ],
      earlier: [],
      unexplained: [D],
    };
    const said = await reportDevTests(api, { runUrl: "https://example.com/run/1", attribution, range: [sha(2), sha(3)] });
    expect(posted.map((one) => one.path)).toEqual(["issues/11/comments"]);
    expect(said).toContain("#11: told");
    expect(said).toContain("#12: told already");
    expect(said).toContain("tools/d.test.ts");
  });
});
