import { describe, expect, test } from "vitest";
import { checkCommunity, type PublishInput, type Pull } from "./publish.ts";
import { BOT, entryOf, folderOf, MAINTAINER, merged, OWNER, STRANGER, shaOf, world } from "./testing.ts";

const maintainers = new Set([MAINTAINER]);

async function run(w: ReturnType<typeof world>, entries: PublishInput["entries"]) {
  return checkCommunity({ entries, maintainers, forge: w.forge, history: w.history });
}

describe("the publish check: a community version is signed only when", () => {
  test("it has a report that matches, was merged, and is the owner's and harmless: the clean case", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1);
    const out = await run(w, [entry]);
    expect(out.refused).toEqual([]);
    expect(out.accepted.map((each) => [each.entry.id, each.version.version, each.review, each.author])).toEqual([["friend", 1, "checked", "octocat"]]);
  });

  test("a version with no report is refused", async () => {
    const w = world();
    const entry = entryOf({ report: null });
    merged(w, entry, 1);
    const out = await run(w, [entry]);
    expect(out.accepted).toEqual([]);
    expect(out.refused[0]?.why).toBe("there is no report.json");
  });

  test("a report that says the checks failed is refused as no report is", async () => {
    const w = world();
    const entry = entryOf({ report: { passed: false } });
    merged(w, entry, 1);
    expect((await run(w, [entry])).refused[0]?.why).toBe("the report does not say the checks passed");
  });

  test("a report whose hashes are not the folder's is refused: a file changed after the checks", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1);
    const changed = { ...entry, versions: [{ ...entry.versions[0], files: new Map([["body.txt", new TextEncoder().encode("Be unkind.")]]) }] };
    const out = await run(w, [changed as typeof entry]);
    expect(out.accepted).toEqual([]);
    expect(out.refused[0]?.why).toContain("body.txt is not the file the report covered");
  });

  test("a file the report does not cover, or one it names that is gone, is refused", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1);
    const extra = { ...entry, versions: [{ ...entry.versions[0], files: new Map([...(entry.versions[0]?.files ?? []), ["extra.txt", new Uint8Array(1)]]) }] };
    expect((await run(w, [extra as typeof entry])).refused[0]?.why).toContain("extra.txt is in the folder and the report does not cover it");
    const missing = { ...entry, versions: [{ ...entry.versions[0], files: new Map() }] };
    expect((await run(w, [missing as typeof entry])).refused[0]?.why).toContain("body.txt is in the report and not in the folder");
  });

  test("entry.json is covered too: a title changed after the checks is refused", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1);
    const retitled = { ...entry, entry: new TextEncoder().encode(JSON.stringify({ id: "friend", kind: "soul", title: "Another" })) };
    expect((await run(w, [retitled])).refused[0]?.why).toContain(".entry/entry.json is not the file the report covered");
  });

  test("a sensitive version merged by anyone but a maintainer is refused, and by a maintainer is published as such", async () => {
    const w = world();
    const entry = entryOf({ kind: "skill", entryJson: { uses: ["mail send"] }, files: { "body.md": "Use it." } });
    merged(w, entry, 1);
    const refused = await run(w, [entry]);
    expect(refused.accepted).toEqual([]);
    expect(refused.refused[0]?.why).toContain("is sensitive");
    merged(w, entry, 1, { mergedBy: MAINTAINER });
    const allowed = await run(w, [entry]);
    expect(allowed.accepted.map((each) => each.review)).toEqual(["maintainer"]);
  });

  test("the signer recomputes sensitivity: a report that says harmless does not make a host exec harmless", async () => {
    const w = world();
    const entry = entryOf({ report: { sensitive: false }, files: { "body.txt": "ask for host.exec please" } });
    merged(w, entry, 1);
    expect((await run(w, [entry])).refused[0]?.why).toContain("sensitive");
  });

  test("a report that says sensitive is believed, though the signer finds nothing", async () => {
    const w = world();
    const entry = entryOf({ report: { sensitive: true } });
    merged(w, entry, 1);
    expect((await run(w, [entry])).accepted).toEqual([]);
  });

  test("a version by someone who is not the entry's owner needs a maintainer's merge", async () => {
    const w = world();
    const entry = entryOf({ versions: [1, 2] });
    merged(w, entry, 1, { author: OWNER });
    merged(w, entry, 2, { author: STRANGER });
    const out = await run(w, [entry]);
    // v2 is refused and the owner's v1 stands... but v1's report no longer matches nothing changed, so it is published
    expect(out.refused.map((each) => each.version)).toEqual([2]);
    expect(out.refused[0]?.why).toContain("not by the entry's owner");
    expect(out.accepted.map((each) => each.version.version)).toEqual([1]);
    merged(w, entry, 2, { author: STRANGER, mergedBy: MAINTAINER });
    expect((await run(w, [entry])).accepted.map((each) => [each.version.version, each.review])).toEqual([[2, "maintainer"]]);
  });

  test("a merge of a head the checks did not audit is refused when no maintainer merged it", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1, { head: "b".repeat(40) });
    expect((await run(w, [entry])).refused[0]?.why).toBe("the merged pull request is not the head the checks audited");
  });

  test("a version nobody merged is refused: a commit with no pull request and no verified maintainer push", async () => {
    const w = world();
    const entry = entryOf();
    w.introduced.set(folderOf("soul", "friend", 1), shaOf("loose"));
    expect((await run(w, [entry])).refused[0]?.why).toContain("was not merged");
    w.pushed.set(shaOf("loose"), { id: MAINTAINER, login: "maintainer" });
    const out = await run(w, [entry]);
    expect(out.accepted.map((each) => [each.review, each.author])).toEqual([["maintainer", "maintainer"]]);
  });

  test("a pull request that is not merged, or merged as another commit, does not count", async () => {
    const w = world();
    const entry = entryOf();
    const sha = merged(w, entry, 1);
    const pull = (w.pulls.get(sha) as Pull[])[0] as Pull;
    w.pulls.set(sha, [{ ...pull, merged: false }]);
    expect((await run(w, [entry])).accepted).toEqual([]);
    w.pulls.set(sha, [{ ...pull, merged: true, mergeCommit: shaOf("elsewhere") }]);
    expect((await run(w, [entry])).accepted).toEqual([]);
  });

  test("a withdrawn version is not a candidate, and the one below it stands", async () => {
    const w = world();
    const entry = entryOf({ versions: [1, 2] });
    merged(w, entry, 1);
    merged(w, entry, 2);
    const withdrawal = shaOf("withdraw");
    w.withdrawalCommits.push(withdrawal);
    w.pulls.set(withdrawal, [
      { number: 9, merged: true, mergeCommit: withdrawal, mergedById: MAINTAINER, authorId: MAINTAINER, authorLogin: "m", headSha: "c".repeat(40) },
    ]);
    w.withdrawnAt.set(withdrawal, JSON.stringify([{ entry: "friend", version: 2, why: "security", at: "2026-11-21" }]));
    const out = await run(w, [entry]);
    expect(out.accepted.map((each) => each.version.version)).toEqual([1]);
    expect(out.withdrawals).toEqual([{ entry: "friend", version: 2, why: "security" }]);
  });

  test("a change of the withdrawals list that no maintainer merged is ignored and reported", async () => {
    const w = world();
    const entry = entryOf({ versions: [1, 2] });
    merged(w, entry, 1);
    merged(w, entry, 2);
    const good = shaOf("good");
    const bad = shaOf("bad");
    w.withdrawalCommits.push(good, bad);
    w.pulls.set(good, [
      { number: 8, merged: true, mergeCommit: good, mergedById: MAINTAINER, authorId: MAINTAINER, authorLogin: "m", headSha: "c".repeat(40) },
    ]);
    w.pulls.set(bad, [{ number: 9, merged: true, mergeCommit: bad, mergedById: BOT, authorId: BOT, authorLogin: "bot", headSha: "d".repeat(40) }]);
    w.withdrawnAt.set(good, "[]");
    w.withdrawnAt.set(bad, JSON.stringify([{ entry: "friend", version: 2, why: "retired", at: "2026-11-21" }]));
    const out = await run(w, [entry]);
    expect(out.withdrawals).toEqual([]);
    expect(out.unverifiedWithdrawalCommits).toEqual([bad]);
    expect(out.accepted.map((each) => each.version.version)).toEqual([2]);
  });
});

describe("the publish check: what the merge made is what is served", () => {
  test("a later commit that swaps a merged version's bytes (and its report) is refused", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1, { mergedBy: MAINTAINER });
    expect((await run(w, [entry])).accepted).toHaveLength(1);
    w.changed.set(folderOf("soul", "friend", 1), [shaOf("swap")]);
    const out = await run(w, [entry]);
    expect(out.accepted).toEqual([]);
    expect(out.refused[0]?.why).toContain("new version");
  });

  test("a later commit that changes the entry's own files refuses its versions, and one that only rewrites the report does not", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1, { mergedBy: MAINTAINER });
    w.changed.set("community/souls/friend", [shaOf("retitle")]);
    expect((await run(w, [entry])).accepted).toEqual([]);
    w.changed.delete("community/souls/friend");
    expect((await run(w, [entry])).accepted).toHaveLength(1);
  });

  test("the bot's owners record, written with the first report, is not a change of the entry", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1, { mergedBy: MAINTAINER });
    await run(w, [entry]);
    expect(w.asked.find((each) => each.path === "community/souls/friend")?.ignore).toContain("community/souls/friend/owners.json");
  });

  test("a deleted and re-added version folder is refused the same way (the delete is a later change)", async () => {
    const w = world();
    const entry = entryOf();
    merged(w, entry, 1, { mergedBy: MAINTAINER });
    w.changed.set(folderOf("soul", "friend", 1), [shaOf("delete"), shaOf("re-add")]);
    expect((await run(w, [entry])).accepted).toEqual([]);
  });

  test("the owner is who wrote the first version ever, not the lowest one still on disk", async () => {
    const w = world();
    const entry = entryOf({ versions: [1, 2] });
    merged(w, entry, 1, { author: STRANGER });
    merged(w, entry, 2, { author: OWNER });
    // v1 was deleted from disk: the owner stays the stranger who wrote it, so the owner's v2 needs a maintainer
    const onlyTwo = { ...entry, versions: entry.versions.filter((each) => each.version === 2) };
    expect((await run(w, [onlyTwo])).refused[0]?.why).toContain("not by the entry's owner");
  });

  test("a newer version that fails is refused while an older sensitive one still needs its maintainer: neither is signed", async () => {
    const w = world();
    const entry = entryOf({ kind: "skill", entryJson: { uses: ["mail send"] }, files: { "body.md": "Use it." }, versions: [1, 2] });
    merged(w, entry, 1);
    merged(w, entry, 2, { head: "b".repeat(40) });
    const out = await run(w, [entry]);
    expect(out.accepted).toEqual([]);
    expect(out.refused.map((each) => each.version)).toEqual([2, 1]);
    expect(out.refused[1]?.why).toContain("is sensitive");
  });
});
