import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { type ChangedFile, changeContext, changeMessage, type GitAnswers, judgeChange } from "./change.ts";
import { blobsAt, changedFiles, gitAnswers, gitEnv, touchedPaths } from "./change-git.ts";
import { MACHINES_FILE, NAMES_FILE } from "./internal.ts";
import type { OtherProduct, Person } from "./scrub.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const file = (path: string, base: string | undefined, head: string | undefined): ChangedFile => ({
  path,
  base: base === undefined ? undefined : bytes(base),
  head: head === undefined ? undefined : bytes(head),
});
// An invented product, so this file names no real one.
const products: OtherProduct[] = [{ name: "Otherapp", notPartOf: [], allowed: [{ prefix: "apps/move/", reason: "moving data from it" }] }];
// An invented team member, so this file names no real one.
const people: Person[] = [{ name: "Wren" }];
// Put together at run time, so this file holds no finding of its own.
const host = (name: string) => [name, "railway", "internal"].join(".");
const home = ["", "Users", "jdoe", ""].join("/");
// A made-up service under our staging zone, standing for a host one of the deployment tables names.
const tableHost = ["svc", "staging", "sylo", "im"].join(".");
const ownHosts: ReadonlySet<string> = new Set([tableHost]);
const grew = (files: readonly ChangedFile[]) =>
  judgeChange(files, products, people, ownHosts)
    .rules.filter((count) => count.after > count.before)
    .map((count) => `${count.rule} ${count.before}->${count.after}`);

describe("judging a change", () => {
  test("a finding added to a file fails, and is listed with its line", () => {
    const verdict = judgeChange([file("apps/x/a.ts", "ok\n", `ok\n// ${host("db")}\n`)], products, people, ownHosts);
    expect(verdict.rules.find((count) => count.rule === "internal-host")).toEqual({ rule: "internal-host", before: 0, after: 1 });
    const message = changeMessage(verdict).join("\n");
    expect(message).toContain("internal-host: 1 more than before (1, was 0)");
    expect(message).toContain(`  apps/x/a.ts:2  internal-host  ${host("db")}`);
    expect(message).toMatch(/example\.com, example\.invalid or 192\.0\.2\.0\/24/);
    expect(message).toContain(NAMES_FILE);
    expect(message).toContain("pnpm oss --dry-run");
  });

  test("only what is new is listed, where the same text was already found in that file", () => {
    const verdict = judgeChange(
      [file("apps/x/a.ts", `// ${host("db")}\n`, `// ${host("db")}\n// ${host("db")}\n// ${host("cache")}\n`)],
      products,
      people,
      ownHosts,
    );
    expect(verdict.added.map((finding) => `${finding.line} ${finding.match}`)).toEqual([`2 ${host("db")}`, `3 ${host("cache")}`]);
  });

  test("a file renamed with one finding more lists that one, not the findings that moved with it", () => {
    const moved = `// ${host("db")}\n// ${host("cache")}\n`;
    const verdict = judgeChange(
      [file("apps/x/old.ts", moved, undefined), file("apps/y/new.ts", undefined, `${moved}// ${host("queue")}\n`)],
      products,
      people,
      ownHosts,
    );
    expect(verdict.added.map((finding) => `${finding.path}:${finding.line} ${finding.match}`)).toEqual([`apps/y/new.ts:3 ${host("queue")}`]);
  });

  test("a rename, a block moved between files, and one finding added while another goes all net to nothing", () => {
    expect(grew([file("apps/x/old.ts", `// ${host("db")}\n`, undefined), file("apps/y/new.ts", undefined, `// ${host("db")}\n`)])).toEqual([]);
    expect(grew([file("apps/x/a.ts", `a\n// ${host("db")}\n`, "a\n"), file("apps/x/b.ts", "b\n", `b\n// ${host("db")}\n`)])).toEqual([]);
    expect(grew([file("apps/x/a.ts", `// ${host("db")}\n`, `// ${host("cache")}\n`)])).toEqual([]);
    expect(changeMessage(judgeChange([file("apps/x/a.ts", `// ${host("db")}\n`, undefined)], products, people, ownHosts))).toEqual([]);
  });

  test("the count is per rule: one rule growing fails even while another shrinks", () => {
    expect(grew([file("apps/x/a.ts", `${home}\n${home}\n`, `// ${host("db")}\n`)])).toEqual(["internal-host 0->1"]);
  });

  test("a path that stays out of the copy is ignored on both sides", () => {
    const verdict = judgeChange([file("docs/plan/x.md", undefined, `// ${host("db")}\n`), file("AGENTS.md", "", "Otherapp\n")], products, people, ownHosts);
    expect(verdict.paths).toBe(0);
    expect(changeMessage(verdict)).toEqual([]);
  });

  test("the name of one of our own machines added to a file fails where it isn't allowed, and the message says what to write instead", () => {
    // An invented box, allowed in the one tool whose table holds it.
    const machines = [{ name: "boxen1", allowed: [{ prefix: "tools/x/table.mjs", reason: "the table that names it" }] }];
    const files = [file("apps/x/a.ts", "x\n", "// runs on boxen1\n"), file("tools/x/table.mjs", "", 'export const HOST = "boxen1";\n')];
    const verdict = judgeChange(files, products, people, ownHosts, undefined, machines);
    expect(verdict.rules.find((count) => count.rule === "machine")).toEqual({ rule: "machine", before: 0, after: 1 });
    const message = changeMessage(verdict).join("\n");
    expect(message).toContain("machine: 1 more than before (1, was 0)");
    expect(message).toContain("  apps/x/a.ts:1  machine  boxen1");
    expect(message).toContain("say what the step needs");
    expect(message).toContain(MACHINES_FILE);
    expect(changeMessage(judgeChange(files, products, people, ownHosts))).toEqual([]);
  });

  test("a team member's name added to a file fails, and the message says to write what the work does instead", () => {
    const verdict = judgeChange([file("apps/x/a.ts", "x\n", "// as Wren asked\n"), file("docs/x.md", "", "Wren's rule.\n")], products, people, ownHosts);
    expect(verdict.rules.find((count) => count.rule === "person")).toEqual({ rule: "person", before: 0, after: 2 });
    const message = changeMessage(verdict).join("\n");
    expect(message).toContain("person: 2 more than before (2, was 0)");
    expect(message).toContain("  apps/x/a.ts:1  person  Wren");
    expect(message).toContain("  docs/x.md:1  person  Wren");
    expect(message).toContain("say what the work does or why, not who asked for it");
    expect(message).toContain("in a fixture, use an invented person");
    expect(grew([file("apps/x/a.ts", "// as Wren asked\n", "// as the reason says\n")])).toEqual([]);
  });

  test("both sides are read with today's lists and names, so unchanged text makes no difference", () => {
    const text = `Otherapp ${host("db")}\n`;
    expect(grew([file("apps/x/a.ts", text, text), file("docs/plan/a.md", text, text)])).toEqual([]);
    expect(grew([file("apps/x/a.ts", "x\n", "Otherapp\n")])).toEqual(["other-product 0->1"]);
    expect(grew([file("apps/move/a.ts", "x\n", "Otherapp\n")])).toEqual([]);
  });

  test("a Markdown link added to what the copy leaves out fails, one already there or moved fails nothing, and other files' links are not read", () => {
    const leavesOut = (path: string) => path === "docs/held/x.md" || path === "docs/held";
    const linked = (...files: ChangedFile[]) =>
      judgeChange(files, products, people, ownHosts, leavesOut)
        .rules.filter((count) => count.after > count.before)
        .map((count) => `${count.rule} ${count.before}->${count.after}`);
    expect(linked(file("docs/a.md", "x\n", "See [the notes](held/x.md) and [the folder](held/).\n"))).toEqual(["dangling-link 0->2"]);
    const verdict = judgeChange([file("docs/a.md", "x\n", "x\n[the notes](held/x.md)\n")], products, people, ownHosts, leavesOut);
    expect(changeMessage(verdict).join("\n")).toContain("  docs/a.md:2  dangling-link  docs/held/x.md");
    expect(changeMessage(verdict).join("\n")).toContain("link what the copy holds or say it in words");
    expect(linked(file("docs/a.md", "[p](held/x.md)\n", "[p](held/x.md)\nmore\n"))).toEqual([]);
    expect(linked(file("docs/a.md", "[p](held/x.md)\n", undefined), file("docs/b.md", undefined, "[p](held/x.md)\n"))).toEqual([]);
    expect(linked(file("docs/a.md", "x\n", "[p](https://example.com/docs/held/x.md) `[q](held/x.md)` [r](other.md)\n"))).toEqual([]);
    expect(linked(file("docs/a.ts", "x\n", "// [p](held/x.md)\n"))).toEqual([]);
    expect(grew([file("docs/a.md", "x\n", "[p](held/x.md)\n")])).toEqual([]);
  });

  test("a table's host is read as the change's own on both sides: added with its table entry it fails nothing, and a longer name holding it does", () => {
    const entry = `export const STAGING_SVC_HOST = "${tableHost}";\n`;
    expect(grew([file("packages/protocol/src/deployments.ts", "", entry), file("apps/x/a.ts", "x\n", `// https://${tableHost}/v1\n`)])).toEqual([]);
    expect(grew([file("apps/x/a.ts", "x\n", `// https://x.${tableHost}/v1\n`)])).toEqual(["internal-host 0->1"]);
    const without = judgeChange([file("apps/x/a.ts", "x\n", `// https://${tableHost}/v1\n`)], products, people, new Set());
    expect(without.rules.find((count) => count.rule === "internal-host")).toEqual({ rule: "internal-host", before: 0, after: 1 });
  });
});

describe("when a change is judged, and against what", () => {
  const git: GitAnswers = { head: "h", mergeBase: "m", firstParent: "p", secondParent: false };
  const merged: GitAnswers = { head: "h", mergeBase: undefined, firstParent: "onto", secondParent: true };
  const actions = (event: string, branch?: string) => ({ GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: event, GITHUB_HEAD_REF: branch });

  test("on a machine: against the merge base, HEAD itself included, else the commit before HEAD, else nothing", () => {
    expect(changeContext({}, git)).toMatchObject({ judge: true, base: "m" });
    expect(changeContext({}, { ...git, mergeBase: "h" })).toMatchObject({ judge: true, base: "h" });
    expect(changeContext({}, { ...git, mergeBase: undefined })).toMatchObject({ judge: true, base: "p" });
    const first: GitAnswers = { head: "h", mergeBase: undefined, firstParent: undefined, secondParent: false };
    expect(changeContext({}, first)).toMatchObject({ judge: true, base: undefined });
  });

  test("in Actions: a lane's pull request against the commit it merges onto", () => {
    expect(changeContext(actions("pull_request", "lane/x"), merged)).toMatchObject({ judge: true, base: "onto" });
    expect(changeContext(actions("pull_request", "lane/x"), git)).toMatchObject({ judge: false, why: expect.stringMatching(/no commit to judge/) });
  });

  test("in Actions: the pipeline's own branches, a push and a schedule are not judged", () => {
    for (const branch of ["batch/2026-11-22-06", "sync/main-0123abc", "revert/0123abcde", "revert-4476-lane/x"]) {
      expect(changeContext(actions("pull_request", branch), merged)).toMatchObject({ judge: false, why: expect.stringContaining(branch) });
    }
    expect(changeContext(actions("push"), merged)).toMatchObject({ judge: false, why: expect.stringContaining("push") });
    expect(changeContext(actions("schedule"), merged)).toMatchObject({ judge: false, why: expect.stringContaining("schedule") });
  });
});

// Real git repositories, a few dozen git runs: seconds on a quiet machine, more on a busy one.
describe("what git says of a change", { timeout: 60_000 }, () => {
  function repository(): { root: string; git: (args: readonly string[]) => string; commit: (files: Record<string, string>) => string } {
    const root = mkdtempSync(join(tmpdir(), "oss-change-"));
    // Without the caller's GIT_DIR: under a git hook these commands would otherwise commit into the checkout the tests run from.
    const git = (args: readonly string[]) =>
      execFileSync("git", ["-C", root, ...args], { env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git(["init", "--quiet", "--initial-branch=main"]);
    const commit = (files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      git(["add", "--all"]);
      git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "--message", "change"]);
      return git(["rev-parse", "HEAD"]);
    };
    return { root, git, commit };
  }

  test("a staged edit, a deletion and a rename are touched, and the base's blobs come from one batch, a missing one included", () => {
    const { root, git, commit } = repository();
    const base = commit({ "apps/a.ts": `// ${host("db")}\n`, "apps/b.ts": "b\n", "apps/c.ts": `c ${host("db")}\n`, "apps/my file.ts": "" });
    writeFileSync(join(root, "apps/a.ts"), "a\n");
    git(["add", "apps/a.ts"]);
    rmSync(join(root, "apps/b.ts"));
    git(["mv", "apps/c.ts", "apps/d.ts"]);
    writeFileSync(join(root, "apps/untracked.ts"), `// ${host("db")}\n`);
    expect(touchedPaths(root, base)).toEqual(["apps/a.ts", "apps/b.ts", "apps/c.ts", "apps/d.ts"]);

    const blobs = blobsAt(root, base, ["apps/a.ts", "apps/d.ts", "apps/my file.ts", "apps/c.ts", "apps/nowhere.ts"]);
    expect([...blobs.keys()]).toEqual(["apps/a.ts", "apps/my file.ts", "apps/c.ts"]);
    expect(new TextDecoder().decode(blobs.get("apps/c.ts"))).toBe(`c ${host("db")}\n`);
    expect(blobs.get("apps/my file.ts")?.length).toBe(0);

    const files = changedFiles(root, base);
    expect(files.map((changed) => [changed.path, changed.base !== undefined, changed.head !== undefined])).toEqual([
      ["apps/a.ts", true, true],
      ["apps/b.ts", true, false],
      ["apps/c.ts", true, false],
      ["apps/d.ts", false, true],
    ]);
    expect(judgeChange(files, [], [], new Set()).rules.find((count) => count.rule === "internal-host")).toEqual({ rule: "internal-host", before: 2, after: 1 });
  });

  test("a path holding a line break is judged on neither side, as its base can't be read", () => {
    const { root, git, commit } = repository();
    commit({ "apps/a.ts": `// ${host("db")}\n` });
    // Windows' git refuses such a name unless told not to; it only has to be in the base commit, and its absence on disk makes it touched.
    const odd = "apps/odd\nname.ts";
    const blob = git(["hash-object", "-w", "apps/a.ts"]);
    // biome-ignore lint/security/noSecrets: the name of a git setting, not a secret.
    git(["-c", "core.protectNTFS=false", "update-index", "--add", "--cacheinfo", `100644,${blob},${odd}`]);
    git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "--message", "odd name"]);
    const base = git(["rev-parse", "HEAD"]);
    expect(touchedPaths(root, base)).toEqual([odd]);
    expect(changedFiles(root, base)).toEqual([]);
  });

  test("a merge commit's first parent is the commit it merges onto, and a first commit has no parent", () => {
    const { root, git, commit } = repository();
    const first = commit({ "apps/a.ts": "a\n" });
    expect(gitAnswers(root)).toEqual({ head: first, mergeBase: undefined, firstParent: undefined, secondParent: false });
    git(["checkout", "--quiet", "-b", "lane/x"]);
    commit({ "apps/b.ts": "b\n" });
    git(["checkout", "--quiet", "main"]);
    const onto = commit({ "apps/c.ts": "c\n" });
    git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "merge", "--quiet", "--no-ff", "--no-edit", "lane/x"]);
    expect(gitAnswers(root)).toMatchObject({ firstParent: onto, secondParent: true });
    expect(touchedPaths(root, onto)).toEqual(["apps/b.ts"]);
  });
});
