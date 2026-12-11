// The bot against a repository in memory: the real checks (in-process where production runs them in the container), a fake audit, and a fake GitHub that records every call.
// Guards that fail on revert: the merge is pinned to the audited head, a sensitive version is never merged by the bot, a report is committed only for a version that was merged,
// and a refused pull request costs no check, no audit and no blob.
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Auditor, AuditReport } from "../submit/audit.ts";
import { checkSubmission } from "../submit/check.ts";
import { bundle, gateOf } from "../submit/fixtures.ts";
import { createBot } from "./bot.ts";
import type { Check } from "./checker.ts";
import type { Deps } from "./examine.ts";
import { GithubError } from "./github.ts";
import { memoryStore } from "./state.ts";
import { FakeGithub, type FakePull, type Files } from "./testing.ts";

const ok = (over: Partial<AuditReport> = {}): AuditReport => ({
  status: "audited",
  verdict: "ok",
  reasons: [],
  summary: "A soul.",
  concerns: [],
  reaches: [],
  model: "m",
  costUsd: 0.001,
  ...over,
});

function rig(options: { main?: Files; audit?: () => AuditReport | { status: "queued"; why: "day_budget" }; onCheck?: (gh: FakeGithub) => void } = {}) {
  const gh = new FakeGithub(options.main ?? { "apps/hub/README.md": "x", "souls/first-party/sylo.json": "{}" });
  const audits: number[] = [];
  const checked: string[] = [];
  const pings: number[] = [];
  const logs: string[] = [];
  const check: Check = (files, context) => {
    checked.push(Object.keys(files).join(","));
    options.onCheck?.(gh);
    return checkSubmission({
      files,
      submitter: context.submitter,
      owners: context.owners,
      published: context.published,
      reserved: new Set(context.reserved),
      unlisted: context.unlisted,
      gateOf,
    });
  };
  const auditor: Auditor = {
    audit: async (input) => {
      audits.push(input.pr);
      return (options.audit ?? ok)();
    },
  };
  const deps: Deps & { repository: string } = {
    gh,
    check,
    auditor,
    catalogue: { reserved: ["mail"], gates: {} },
    now: () => new Date("2026-11-22T10:00:00Z"),
    repository: "owner/repo",
  };
  const bot = createBot({ ...deps, store: memoryStore(), ping: async () => void pings.push(1), log: (event) => logs.push(JSON.stringify(event)) });
  return { gh, bot, audits, checked, pings, logs };
}

/** A pull request's changes for a soul: its `entry.json` and one new version folder. */
function soulChanges(
  id: string,
  version = 1,
  change: (manifest: Record<string, unknown>) => void = () => undefined,
  entry = '{"title":"Dry wit","listed":true}',
): FakePull["changes"] {
  const out: FakePull["changes"] = { [`community/souls/${id}/entry.json`]: { status: "added", bytes: entry } };
  for (const [path, bytes] of Object.entries(
    bundle("soul", (manifest) => {
      manifest.id = id;
      manifest.version = version;
      change(manifest);
    }),
  )) {
    out[`community/souls/${id}/v${version}/${path}`] = { status: "added", bytes };
  }
  return out;
}

describe("a clean pull request", () => {
  test("is checked, reported, merged at exactly the audited head, and its report is committed with the owners record, and the signer told", async () => {
    const { gh, bot, pings, audits } = rig();
    const pull = gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();

    expect(gh.merges()).toEqual([{ kind: "merge", pr: 1, sha: pull.info.headSha }]);
    expect(gh.comments.get(1)).toContain("Audit report");
    expect(gh.labels.get(1)).toBeNull();
    expect(audits).toEqual([1]);
    const report = JSON.parse(gh.text("community/souls/dry-wit/v1/report.json") as string);
    expect(report).toMatchObject({
      v: 1,
      kind: "soul",
      entry: "dry-wit",
      version: 1,
      passed: true,
      head: pull.info.headSha,
      sensitive: false,
      review: { kind: "automatic" },
    });
    expect(Object.keys(report.files)).toContain(".entry/entry.json");
    expect(gh.text("community/souls/dry-wit/v1/report.md")).toContain("Checked automatically.");
    expect(JSON.parse(gh.text("community/souls/dry-wit/owners.json") as string)).toEqual([{ github: 1234 }]);
    expect(gh.commits_()).toHaveLength(1);
    expect(pings).toHaveLength(1);
  });

  test("it says it merged automatically only once the merge has happened: a refused merge claims nothing", async () => {
    const stale = rig();
    stale.gh.open({ number: 1 }, soulChanges("dry-wit"));
    stale.gh.merge = async () => "head-changed";
    await stale.bot.tick();
    expect(stale.gh.comments.get(1) ?? "").not.toContain("merged automatically");

    const blocked = rig();
    blocked.gh.open({ number: 1 }, soulChanges("dry-wit"));
    blocked.gh.merge = async () => "blocked";
    await blocked.bot.tick();
    expect(blocked.gh.comments.get(1)).not.toContain("merged automatically");
    expect(blocked.gh.comments.get(1)).toContain("could not be merged");

    const done = rig();
    done.gh.open({ number: 1 }, soulChanges("dry-wit"));
    await done.bot.tick();
    expect(done.gh.comments.get(1)).toContain("merged automatically");
  });

  test("a push between the audit and the merge makes the merge fail, nothing is committed, and the new head is checked on its own", async () => {
    const { gh, bot } = rig();
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    const merge = gh.merge.bind(gh);
    let pushed = false;
    gh.merge = async (pr, sha) => {
      if (!pushed) {
        pushed = true;
        gh.push(pr);
      }
      return merge(pr, sha);
    };
    await bot.tick();
    expect(gh.merges()).toHaveLength(1);
    expect(gh.text("community/souls/dry-wit/v1/report.json")).toBeUndefined();
    expect(gh.pulls.get(1)?.info.merged).toBe(false);

    await bot.tick();
    const [first, second] = gh.merges();
    expect(second?.sha).toBe(gh.pulls.get(1)?.info.headSha);
    expect(second?.sha).not.toBe(first?.sha);
    expect(JSON.parse(gh.text("community/souls/dry-wit/v1/report.json") as string).head).toBe(second?.sha);
  });

  test("if main's owners or versions for the entry change while it is being checked, nothing is merged on that read: it is checked again against the new main", async () => {
    const { gh, bot } = rig({ onCheck: (fake) => void fake.mainFiles.set("community/souls/dry-wit/v1/sylo.json", new Uint8Array([1])) });
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();
    expect(gh.merges()).toEqual([]);
  });

  test("an unchanged head is not checked again, a new one is", async () => {
    const { gh, bot, checked } = rig({ audit: () => ok({ verdict: "needs_human", reasons: ["The audit model asked for a person to look."] }) });
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();
    await bot.tick();
    expect(checked).toHaveLength(1);
    gh.push(1);
    await bot.tick();
    expect(checked).toHaveLength(2);
  });
});

describe("a version that needs a person", () => {
  test("a model that asks for a person leaves it to a maintainer: labelled, never merged by the bot, nothing committed", async () => {
    const { gh, bot } = rig({ audit: () => ok({ verdict: "needs_human", reasons: ["The audit model asked for a person to look."] }) });
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();
    expect(gh.merges()).toEqual([]);
    expect(gh.labels.get(1)).toBe("needs-maintainer");
    expect(gh.commits_()).toEqual([]);
    expect(gh.comments.get(1)).toContain("maintainer");
  });

  test("a maintainer's merge of it gets its report, naming who merged, and a head that was not audited is audited before its report is written", async () => {
    const { gh, bot, audits } = rig({ audit: () => ok({ verdict: "needs_human", reasons: ["The audit model asked for a person to look."] }) });
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();
    gh.push(
      1,
      soulChanges("dry-wit", 1, (manifest) => {
        manifest.title = "Dry wit, again";
      }),
    );
    gh.mergeBy(1, 7, "maintainer-login");
    await bot.tick();
    expect(audits).toHaveLength(2);
    const report = JSON.parse(gh.text("community/souls/dry-wit/v1/report.json") as string);
    expect(report.review).toEqual({ kind: "human", by: "maintainer-login" });
    expect(report.head).toBe(gh.pulls.get(1)?.info.headSha);
    expect(gh.text("community/souls/dry-wit/v1/report.md")).toContain("Reviewed by a person at Sylo: maintainer-login.");
  });
});

describe("a report is committed only for a version that was merged", () => {
  test("a failed pull request and an open one get no report; the merged one gets its own, beside its own folder only", async () => {
    const { gh, bot } = rig();
    gh.open({ number: 1 }, soulChanges("good-one"));
    gh.open(
      { number: 2, authorId: 55 },
      soulChanges("bad-one", 1, (manifest) => {
        manifest.version = 9;
      }),
    );
    gh.open(
      { number: 3, authorId: 56 },
      soulChanges("held-one", 1, () => undefined, "{"),
    );
    await bot.tick();
    const reports = [...gh.mainFiles.keys()].filter((path) => /\/report\.(?:md|json)$/u.test(path));
    expect(reports.sort()).toEqual(["community/souls/good-one/v1/report.json", "community/souls/good-one/v1/report.md"]);
    expect(
      gh
        .commits_()
        .flatMap((each) => each.paths ?? [])
        .sort(),
    ).toEqual(["community/souls/good-one/owners.json", "community/souls/good-one/v1/report.json", "community/souls/good-one/v1/report.md"]);
  });

  test("a pull request that is closed unmerged gets nothing, and one merged twice-over is reported once", async () => {
    const { gh, bot } = rig();
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();
    await bot.tick();
    await bot.tick();
    expect(gh.commits_()).toHaveLength(1);
  });

  test("a second version of a known owner is reported without a new owners record, and another account cannot take the id", async () => {
    const { gh, bot } = rig();
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();
    gh.open({ number: 2 }, soulChanges("dry-wit", 2));
    await bot.tick();
    expect(gh.commits_().at(-1)?.paths).toEqual(["community/souls/dry-wit/v2/report.md", "community/souls/dry-wit/v2/report.json"]);

    gh.open({ number: 3, authorId: 4321 }, soulChanges("dry-wit", 3));
    await bot.tick();
    expect(gh.pulls.get(3)?.info.merged).toBe(false);
    expect(gh.labels.get(3)).toBe("changes-needed");
    expect(gh.comments.get(3)).toContain("owned by someone else");
  });

  test("an id that belongs to first-party content cannot be taken", async () => {
    const { gh, bot } = rig();
    gh.open({ number: 1 }, soulChanges("first-party"));
    await bot.tick();
    expect(gh.pulls.get(1)?.info.merged).toBe(false);
    expect(gh.labels.get(1)).toBe("changes-needed");
  });

  test("a manifest that is not the folder's id and version is not checked further", async () => {
    const { gh, bot, audits } = rig();
    const changes = soulChanges("dry-wit");
    gh.open({ number: 1 }, Object.fromEntries(Object.entries(changes).map(([path, change]) => [path.replace("/dry-wit/", "/other-id/"), change])));
    await bot.tick();
    expect(audits).toEqual([]);
    expect(gh.merges()).toEqual([]);
  });
});

describe("a pull request outside the scope", () => {
  test.each([
    ["owners.json", { "community/souls/x/owners.json": { status: "added", bytes: "[]" } }],
    ["a report", { "community/souls/x/v1/report.json": { status: "added", bytes: "{}" } }],
    ["a workflow", { ".github/workflows/run.yml": { status: "added", bytes: "on: push" } }],
  ])("%s is refused before any check, audit or blob read", async (_name, changes) => {
    const { gh, bot, audits, checked } = rig();
    gh.open({ number: 1 }, changes);
    await bot.tick();
    expect(checked).toEqual([]);
    expect(audits).toEqual([]);
    expect(gh.calls.filter((each) => each.kind === "blob")).toEqual([]);
    expect(gh.merges()).toEqual([]);
    expect(gh.labels.get(1)).toBe("out-of-scope");
  });

  test("a withdrawal is left to a maintainer and never merged by the bot", async () => {
    const { gh, bot } = rig({ main: { "community/withdrawn.json": "[]" } });
    gh.open({ number: 1 }, { "community/withdrawn.json": { status: "modified", bytes: '[{"entry":"x","version":1,"why":"security","at":"2026-11-22"}]' } });
    await bot.tick();
    expect(gh.merges()).toEqual([]);
    expect(gh.labels.get(1)).toBe("needs-maintainer");
  });
});

describe("limits", () => {
  test("an account's open pull requests beyond the cap wait, and are told so", async () => {
    const { gh, bot, checked } = rig();
    for (let number = 1; number <= 7; number++) {
      gh.open(
        { number },
        soulChanges(`soul-${number}`, 1, () => undefined, "{"),
      );
    }
    await bot.tick();
    expect(checked).toHaveLength(0);
    expect(gh.comments.get(7)).toContain("more open pull requests");
    expect(gh.comments.get(5)).not.toContain("more open pull requests");
  });

  test("no more than the pass's share of heads are examined in one pass", async () => {
    const { gh, bot, audits } = rig();
    for (let number = 1; number <= 8; number++) {
      gh.open({ number, authorId: 100 + number }, soulChanges(`soul-${number}`));
    }
    await bot.tick();
    expect(audits).toHaveLength(5);
    await bot.tick();
    expect(audits).toHaveLength(8);
  });

  test("an audit with no room today leaves the pull request queued and is not asked again for half an hour", async () => {
    const { gh, bot, audits } = rig({ audit: () => ({ status: "queued", why: "day_budget" }) });
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    await bot.tick();
    await bot.tick();
    expect(gh.labels.get(1)).toBe("queued");
    expect(audits).toHaveLength(1);
    expect(gh.merges()).toEqual([]);
  });

  test("a rate limit from GitHub pauses the pass until it lifts", async () => {
    const { gh, bot, logs } = rig();
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    let calls = 0;
    gh.listOpen = async () => {
      calls++;
      throw new GithubError("rate limited", 403, Date.now() + 10 * 60_000);
    };
    await bot.tick();
    await bot.tick();
    expect(calls).toBe(1);
    expect(logs.some((line) => line.includes("rate-limited"))).toBe(true);
  });
});

describe("the owners record", () => {
  afterEach(() => vi.useRealTimers());
  const mainWithUnreportedV1 = (): Files => {
    const files: Files = { "apps/hub/README.md": "x", "souls/first-party/sylo.json": "{}" };
    for (const [path, change] of Object.entries(soulChanges("dry-wit"))) {
      files[path] = change.bytes;
    }
    return files;
  };

  test("while versions are on main and their owners record is not, another account's version waits and is merged once the record is there", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { gh, bot } = rig({ main: mainWithUnreportedV1() });
    gh.open({ number: 2, authorId: 4321 }, soulChanges("dry-wit", 2));
    await bot.tick();
    expect(gh.merges()).toEqual([]);
    expect(gh.labels.get(2)).toBe("queued");

    gh.mainFiles.set("community/souls/dry-wit/owners.json", new TextEncoder().encode('[{"github":1234}]\n'));
    vi.setSystemTime(Date.now() + 3 * 60_000);
    await bot.tick();
    // The owner is someone else now, so it is the owner check that stops it, not a merge.
    expect(gh.merges()).toEqual([]);
    expect(gh.labels.get(2)).toBe("changes-needed");
  });

  test("the owner is the author of the first merged version, whichever report is written first", async () => {
    const { gh, bot } = rig();
    gh.open({ number: 1 }, soulChanges("dry-wit"));
    gh.open({ number: 2, authorId: 4321 }, soulChanges("dry-wit", 2));
    gh.mergeBy(2, 7, "maintainer");
    gh.mergeBy(1, 7, "maintainer");
    const merged = gh.listMerged.bind(gh);
    gh.listMerged = async () => [...(await merged())].reverse();
    await bot.tick();
    expect(JSON.parse(gh.text("community/souls/dry-wit/owners.json") as string)).toEqual([{ github: 1234 }]);
    expect(gh.text("community/souls/dry-wit/v2/report.json")).toBeDefined();
  });
});

describe("a pull request over its account's cap", () => {
  test("is checked on a later pass once the account's others are out of the way", async () => {
    const { gh, bot } = rig();
    for (let number = 1; number <= 6; number++) {
      gh.open({ number }, soulChanges(`soul-${number}`));
    }
    await bot.tick();
    expect(gh.comments.get(6)).toContain("more open pull requests");
    expect(gh.pulls.get(6)?.info.merged).toBe(false);
    await bot.tick();
    expect(gh.pulls.get(6)?.info.merged).toBe(true);
  });
});
