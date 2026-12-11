import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type PassGit, type PassRefs, passOutput, pipelinePass, REVERT_LOOKBACK, SYNC_MERGES_AT_MOST, verifyRevert, verifySync } from "./pipeline-pass.ts";
import { stageRevert } from "./revert.ts";

// A real repository, so the verdicts are git's own: dev and main as two branches that share a start, each with commits the other lacks.
let dir = "";
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const run = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
const git: PassGit = (args) => {
  try {
    return run(...args);
  } catch {
    return undefined;
  }
};
const sha = (ref: string): string => run("rev-parse", ref);
/** One commit on the branch checked out that writes `text` to `file`; its id. */
function commit(file: string, text: string, message = `${file}: ${text.trim()}`): string {
  writeFileSync(join(dir, file), text);
  run("add", "--all");
  run("commit", "--quiet", "-m", message);
  return sha("HEAD");
}
/** A branch at `from`, checked out. */
const branch = (name: string, from: string): void => {
  run("checkout", "--quiet", "-B", name, from);
};
const refs = (head: string, dev = sha("dev"), main = sha("main")): PassRefs => ({ head: sha(head), dev, main });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pipeline-pass-"));
  run("init", "--quiet", "-b", "dev");
  run("config", "core.autocrlf", "false");
  commit("shared.txt", "one\ntwo\nthree\nfour\nfive\n");
  branch("main", "dev");
  commit("main.txt", "a hotfix on main\n");
  commit("shared.txt", "one\ntwo\nthree\nfour\nfive by main\n");
  branch("dev", "dev");
  commit("dev.txt", "a lane's change\n");
  commit("shared.txt", "one by dev\ntwo\nthree\nfour\nfive\n");
  commit("other.txt", "a later lane's change\n");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("a sync/ pull request into dev", () => {
  it("is verified when its head is git's own merge of main into dev, with either branch as the first parent", () => {
    branch("sync/plain", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    expect(verifySync(git, refs("sync/plain"))).toMatchObject({ pass: "sync" });
    branch("sync/from-main", "main");
    run("merge", "--quiet", "--no-ff", "--no-edit", "dev");
    expect(verifySync(git, refs("sync/from-main"))).toMatchObject({ pass: "sync" });
    expect(pipelinePass(git, "sync/plain", refs("sync/plain")).pass).toBe("sync");
  });

  it("is verified when it merges an older dev with an older main, and when dev was merged into it again afterwards", () => {
    branch("sync/older", "dev~1");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main~1");
    expect(verifySync(git, refs("sync/older"))).toMatchObject({ pass: "sync" });
    run("merge", "--quiet", "--no-ff", "--no-edit", "dev");
    expect(verifySync(git, refs("sync/older"))).toMatchObject({ pass: "sync", why: expect.stringContaining("2 merge commit(s)") });
  });

  it("is verified when its head is a commit of main that dev lacks, and never when dev already holds it", () => {
    expect(verifySync(git, refs("main"))).toMatchObject({ pass: "sync", why: expect.stringContaining("a commit of main") });
    expect(verifySync(git, refs("dev")).pass).toBeUndefined();
    expect(verifySync(git, refs("dev~2")).pass).toBeUndefined();
  });

  it("is not verified when a change was added to the merge commit", () => {
    branch("sync/amended", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    writeFileSync(join(dir, "extra.txt"), "slipped in\n");
    run("add", "--all");
    run("commit", "--quiet", "--amend", "--no-edit");
    expect(verifySync(git, refs("sync/amended"))).toMatchObject({ pass: undefined, why: expect.stringContaining("is not the tree git writes") });
    // The same for a file the merge would carry, edited in the merge.
    branch("sync/edited", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    writeFileSync(join(dir, "main.txt"), "a hotfix on main, edited\n");
    run("add", "--all");
    run("commit", "--quiet", "--amend", "--no-edit");
    expect(verifySync(git, refs("sync/edited")).pass).toBeUndefined();
  });

  it("is not verified when a conflict was resolved by hand, whichever side it took", () => {
    branch("conflict-main", "main");
    const mainSide = commit("shared.txt", "one by main\ntwo\nthree\nfour\nfive by main\n");
    for (const [name, resolution] of [
      ["theirs", "one by main\ntwo\nthree\nfour\nfive by main\n"],
      ["ours", "one by dev\ntwo\nthree\nfour\nfive by main\n"],
    ] as const) {
      branch(`sync/resolved-${name}`, "dev");
      expect(git(["merge", "--quiet", "--no-ff", "--no-edit", mainSide])).toBeUndefined();
      writeFileSync(join(dir, "shared.txt"), resolution);
      run("add", "--all");
      run("commit", "--quiet", "--no-edit");
      const verdict = verifySync(git, refs(`sync/resolved-${name}`, sha("dev"), mainSide));
      expect(verdict.pass, name).toBeUndefined();
      expect(verdict.why).toContain("a conflict, or a change added to the merge");
    }
  });

  it("is not verified when the merge kept one side's tree (the ours strategy) or has three parents", () => {
    branch("sync/ours", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "-s", "ours", "main");
    expect(verifySync(git, refs("sync/ours")).pass).toBeUndefined();
    branch("third", "dev~2");
    commit("third.txt", "a third line of work\n");
    const third = sha("third");
    branch("sync/octopus", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main", "third");
    expect(verifySync(git, refs("sync/octopus")).pass).toBeUndefined();
    // Three parents that dev and main all hold, on the very tree git writes for dev and main: still not a merge of two.
    const merged = run("merge-tree", "--write-tree", "dev", "main");
    const three = run("commit-tree", merged, "-p", "dev", "-p", "main", "-p", "dev~1", "-m", "three parents");
    expect(verifySync(git, refs(three))).toMatchObject({ pass: undefined, why: expect.stringContaining("not a merge of two parents") });
    const two = run("commit-tree", merged, "-p", "dev", "-p", "main", "-m", "two parents");
    expect(verifySync(git, refs(two)).pass).toBe("sync");
    // A third branch merged cleanly is still a commit neither dev nor main holds.
    branch("sync/foreign", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", third);
    expect(verifySync(git, refs("sync/foreign"))).toMatchObject({ pass: undefined, why: expect.stringContaining("not a merge of two parents") });
  });

  it("is not verified when a commit of its own sits under or on top of a clean merge", () => {
    branch("sync/on-top", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    commit("extra.txt", "one more commit\n");
    expect(verifySync(git, refs("sync/on-top"))).toMatchObject({ pass: undefined, why: expect.stringContaining("not a merge of two parents") });
    branch("sync/under", "dev");
    commit("extra.txt", "a commit first\n");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    expect(verifySync(git, refs("sync/under")).pass).toBeUndefined();
    // A lane's own branch under the name: commits and no merge.
    branch("sync/lane", "dev");
    commit("extra.txt", "a lane's work\n");
    expect(pipelinePass(git, "sync/lane", refs("sync/lane")).pass).toBeUndefined();
  });

  it("is not verified past the number of merges it is read for, nor when git answers nothing", () => {
    const many = Array.from({ length: SYNC_MERGES_AT_MOST + 1 }, (_, at) => `${"c".repeat(39)}${at % 10} ${"a".repeat(40)} ${"b".repeat(40)}`).join("\n");
    const fake: PassGit = (args) => (args[0] === "rev-list" ? many : undefined);
    expect(verifySync(fake, { head: "1".repeat(40), dev: "2".repeat(40), main: "3".repeat(40) })).toMatchObject({
      pass: undefined,
      why: expect.stringContaining("more than"),
    });
    expect(verifySync(() => undefined, { head: "1".repeat(40), dev: "2".repeat(40), main: "3".repeat(40) }).pass).toBeUndefined();
    // A merge-tree that prints anything but one tree id (an older git's usage text, a conflict's listing) is no answer.
    const answers: Record<string, string> = { "rev-list": `${"c".repeat(40)} ${"a".repeat(40)} ${"b".repeat(40)}`, "rev-parse": "d".repeat(40) };
    const odd =
      (merged: string): PassGit =>
      (args) =>
        args[0] === "merge-tree" ? merged : answers[args[0] ?? ""];
    const head = { head: "c".repeat(40), dev: "2".repeat(40), main: "3".repeat(40) };
    expect(verifySync(odd("d".repeat(40)), head).pass).toBe("sync");
    expect(verifySync(odd("usage: git merge-tree"), head).pass).toBeUndefined();
    expect(verifySync(odd(`${"d".repeat(40)}\nCONFLICT (content): shared.txt`), head).pass).toBeUndefined();
  });
});

describe("a revert/ pull request into dev", () => {
  it("is verified when it is git's revert of dev's newest commit, or of an older one, on dev's tip", () => {
    branch("revert/newest", "dev");
    run("revert", "--no-edit", "dev");
    expect(verifyRevert(git, refs("revert/newest"))).toMatchObject({ pass: "revert", why: expect.stringContaining(sha("dev").slice(0, 9)) });
    branch("revert/older", "dev");
    run("revert", "--no-edit", "dev~2");
    expect(verifyRevert(git, refs("revert/older"))).toMatchObject({ pass: "revert", why: expect.stringContaining(sha("dev~2").slice(0, 9)) });
    expect(pipelinePass(git, "revert/older", refs("revert/older")).pass).toBe("revert");
  });

  it("is verified whatever its message says, and when dev moved on after it was made", () => {
    branch("revert/behind", "dev~1");
    run("revert", "--no-commit", "dev~2");
    run("commit", "--quiet", "-m", "Undo the lane's change");
    expect(verifyRevert(git, refs("revert/behind")).pass).toBe("revert");
  });

  it("is not verified when the revert carries one more change, or reverts only part of the commit", () => {
    branch("revert/more", "dev");
    run("revert", "--no-commit", "dev");
    writeFileSync(join(dir, "extra.txt"), "slipped in\n");
    run("add", "--all");
    run("commit", "--quiet", "-m", `Revert "x"\n\nThis reverts commit ${sha("dev")}.`);
    expect(verifyRevert(git, refs("revert/more"))).toMatchObject({
      pass: undefined,
      why: expect.stringContaining("is not git's revert of a single-parent commit"),
    });
    branch("two-files", "dev");
    writeFileSync(join(dir, "dev.txt"), "changed\n");
    const both = commit("other.txt", "changed too\n");
    branch("revert/part", both);
    run("revert", "--no-commit", both);
    run("checkout", "--quiet", "HEAD", "--", "dev.txt");
    run("commit", "--quiet", "-m", "Revert half");
    expect(verifyRevert(git, refs("revert/part", both)).pass).toBeUndefined();
  });

  it("is verified when it keeps, as dev has them, the migrations the reverted commit added, which the automatic revert does", async () => {
    branch("lane-migration", "dev");
    mkdirSync(join(dir, "apps/api/migrations"), { recursive: true });
    writeFileSync(join(dir, "apps/api/migrations/0002_devices.sql"), "CREATE TABLE devices (id int);\n");
    writeFileSync(join(dir, "devices.txt"), "the code that uses it\n");
    const culprit = commit("dev.txt", "a lane's change with a migration\n");
    const tip = sha("lane-migration");
    branch("revert/keeps", tip);
    expect(await stageRevert(async (...args) => run(...args), culprit, "dev")).toEqual(["apps/api/migrations/0002_devices.sql"]);
    run("commit", "--quiet", "-m", "Revert, keeping the migration");
    expect(verifyRevert(git, refs("revert/keeps", tip))).toMatchObject({ pass: "revert", why: expect.stringContaining("keeping the migrations it added") });
    // Anything else put back, or a migration whose bytes are not dev's, is not that.
    branch("revert/keeps-more", tip);
    run("revert", "--no-commit", culprit);
    run("checkout", "--quiet", "HEAD", "--", "apps/api/migrations/0002_devices.sql", "dev.txt");
    run("commit", "--quiet", "-m", "Revert half");
    expect(verifyRevert(git, refs("revert/keeps-more", tip)).pass).toBeUndefined();
    branch("revert/keeps-other", tip);
    run("revert", "--no-commit", culprit);
    mkdirSync(join(dir, "apps/api/migrations"), { recursive: true });
    writeFileSync(join(dir, "apps/api/migrations/0002_devices.sql"), "DROP TABLE users;\n");
    run("add", "--all");
    run("commit", "--quiet", "-m", "Revert with a different migration");
    expect(verifyRevert(git, refs("revert/keeps-other", tip)).pass).toBeUndefined();
    branch("revert/adds-migration", tip);
    run("revert", "--no-commit", culprit);
    mkdirSync(join(dir, "apps/api/migrations"), { recursive: true });
    writeFileSync(join(dir, "apps/api/migrations/0003_new.sql"), "DROP TABLE users;\n");
    run("add", "--all");
    run("commit", "--quiet", "-m", "Revert with a new migration");
    expect(verifyRevert(git, refs("revert/adds-migration", tip)).pass).toBeUndefined();
  });

  it("is not verified when it is two commits, a merge, an ordinary commit, or a revert of a commit that is not dev's", () => {
    branch("revert/two", "dev");
    run("revert", "--no-edit", "dev");
    run("revert", "--no-edit", "dev~1");
    expect(verifyRevert(git, refs("revert/two"))).toMatchObject({
      pass: undefined,
      why: expect.stringContaining("is not one of the last 50 commits on dev's first-parent chain"),
    });
    branch("revert/merge", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    expect(verifyRevert(git, refs("revert/merge"))).toMatchObject({ pass: undefined, why: expect.stringContaining("has 2 parents") });
    branch("revert/lane", "dev");
    commit("extra.txt", "a lane's work\n");
    expect(pipelinePass(git, "revert/lane", refs("revert/lane")).pass).toBeUndefined();
    // A revert of main's hotfix, made on main: its parent is no commit of dev.
    branch("revert/of-main", "main");
    run("revert", "--no-edit", "main");
    expect(verifyRevert(git, refs("revert/of-main")).pass).toBeUndefined();
  });

  it("reads the last 50 commits of dev's own first-parent chain, counted from dev's tip: the 50th is found, the 51st is not", () => {
    expect(REVERT_LOOKBACK).toBe(50);
    branch("long", "dev");
    const old = commit("old.txt", "to be reverted\n");
    for (let at = 0; at < 49; at += 1) {
      run("commit", "--quiet", "--allow-empty", "-m", `later ${at}`);
    }
    // The tip is the first, so the commit 49 before it is the 50th.
    const tip = sha("long");
    expect(sha(`${tip}~49`)).toBe(old);
    branch("revert/the-50th", tip);
    run("revert", "--no-edit", old);
    expect(verifyRevert(git, refs("revert/the-50th", tip))).toMatchObject({ pass: "revert", why: expect.stringContaining(old.slice(0, 9)) });
    // One more commit on dev, and the same commit is the 51st: its revert, made on the new tip, is not looked for.
    branch("long", tip);
    run("commit", "--quiet", "--allow-empty", "-m", "one more");
    const next = sha("long");
    expect(sha(`${next}~50`)).toBe(old);
    branch("revert/the-51st", next);
    run("revert", "--no-edit", old);
    expect(verifyRevert(git, refs("revert/the-51st", next))).toMatchObject({ pass: undefined, why: expect.stringContaining("is not git's revert of") });
    // The revert made earlier, on the old tip, still stands on one of the 50 but reverts the 51st: refused once dev has moved.
    expect(verifyRevert(git, refs("revert/the-50th", next)).pass).toBeUndefined();
  });

  it("is not verified when the branch starts from a commit older than dev's last 50, whatever it reverts", () => {
    branch("far", "dev");
    const target = commit("far.txt", "an old fix\n");
    const base = commit("far-2.txt", "the commit after it\n");
    for (let at = 0; at < 50; at += 1) {
      run("commit", "--quiet", "--allow-empty", "-m", `later ${at}`);
    }
    const tip = sha("far");
    // The base is the 51st from the tip and a commit of dev; the revert on it is git's own and clean.
    expect(sha(`${tip}~50`)).toBe(base);
    branch("revert/from-far-behind", base);
    run("revert", "--no-edit", target);
    expect(verifyRevert(git, refs("revert/from-far-behind", tip))).toMatchObject({
      pass: undefined,
      why: expect.stringContaining("is not one of the last 50 commits on dev's first-parent chain"),
    });
    // Judged when the base was dev's tip, the same revert was verified.
    expect(verifyRevert(git, refs("revert/from-far-behind", base)).pass).toBe("revert");
  });

  it("is not verified for a commit dev holds only through a merge of main, nor for a merge commit", () => {
    branch("merged", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    const merge = sha("merged");
    const hotfix = sha("main~1");
    // Main's hotfix is two commits back by any path but the first parents', and its revert on the merge is git's own and clean.
    branch("revert/main-side", merge);
    run("revert", "--no-edit", hotfix);
    expect(run("rev-list", "-n", "50", merge).split("\n")).toContain(hotfix);
    expect(verifyRevert(git, refs("revert/main-side", merge))).toMatchObject({ pass: undefined, why: expect.stringContaining("is not git's revert of") });
    // The same when the revert stands on main's own commit, which dev holds but not on its first-parent chain.
    branch("revert/on-main-side", "main");
    run("revert", "--no-edit", hotfix);
    expect(verifyRevert(git, refs("revert/on-main-side", merge))).toMatchObject({
      pass: undefined,
      why: expect.stringContaining("is not one of the last 50 commits on dev's first-parent chain"),
    });
    branch("revert/a-merge", merge);
    run("revert", "--no-edit", "-m", "1", merge);
    expect(verifyRevert(git, refs("revert/a-merge", merge)).pass).toBeUndefined();
  });

  // On a commit's own parent, "reverting" that commit writes the parent's tree again: a commit that changes nothing would pass as a revert of the
  // commit after it.
  it("looks only at the branch's base and the commits before it, never at a commit dev got after the base", () => {
    branch("revert/nothing", "dev~1");
    run("commit", "--quiet", "--allow-empty", "-m", "Revert the newest");
    expect(verifyRevert(git, refs("revert/nothing"))).toMatchObject({ pass: undefined, why: expect.stringContaining("or before it") });
  });

  it("is not verified when git answers nothing", () => {
    expect(verifyRevert(() => undefined, { head: "1".repeat(40), dev: "2".repeat(40), main: "3".repeat(40) })).toMatchObject({
      pass: undefined,
      why: expect.stringContaining("could not read"),
    });
  });
});

describe("what a branch's name gives", () => {
  it("nothing: any other branch is never read, and a ref that is not a commit id passes nothing", () => {
    branch("sync/plain-again", "dev");
    run("merge", "--quiet", "--no-ff", "--no-edit", "main");
    const clean = refs("sync/plain-again");
    for (const name of ["lane/x", "lane/sync/x", "batch/2026-01-01-00", "revert-12-lane/x", "Sync/x", ""]) {
      expect(pipelinePass(git, name, clean).pass, name).toBeUndefined();
    }
    // A clean merge of main is no revert, and a revert is no sync.
    expect(pipelinePass(git, "revert/x", clean).pass).toBeUndefined();
    branch("revert/as-sync", "dev");
    run("revert", "--no-edit", "dev");
    expect(pipelinePass(git, "sync/x", refs("revert/as-sync")).pass).toBeUndefined();
    for (const broken of [
      { ...clean, dev: "" },
      { ...clean, main: "" },
      { ...clean, head: "HEAD" },
      { ...clean, main: "--all" },
    ]) {
      expect(pipelinePass(git, "sync/x", broken).pass).toBeUndefined();
    }
    // A name git resolves is not a commit id: the same commits pass by id and not by name, for the head and for either branch.
    const reverted = { head: sha("revert/as-sync"), dev: sha("dev"), main: sha("main") };
    expect(pipelinePass(git, "sync/x", clean).pass).toBe("sync");
    expect(pipelinePass(git, "revert/x", reverted).pass).toBe("revert");
    for (const named of [
      { ...clean, head: "sync/plain-again" },
      { ...clean, dev: "dev" },
      { ...clean, main: "main" },
    ]) {
      expect(pipelinePass(git, "sync/x", named), JSON.stringify(named)).toMatchObject({ pass: undefined, why: expect.stringContaining("is not a commit id") });
    }
    for (const named of [
      { ...reverted, head: "revert/as-sync" },
      { ...reverted, dev: "dev" },
    ]) {
      expect(pipelinePass(git, "revert/x", named), JSON.stringify(named)).toMatchObject({
        pass: undefined,
        why: expect.stringContaining("is not a commit id"),
      });
    }
  });

  it("is written for the workflow as pass=sync, pass=revert or an empty pass=", () => {
    expect(passOutput({ pass: "sync", why: "" })).toBe("pass=sync");
    expect(passOutput({ pass: "revert", why: "" })).toBe("pass=revert");
    expect(passOutput({ pass: undefined, why: "" })).toBe("pass=");
  });
});
