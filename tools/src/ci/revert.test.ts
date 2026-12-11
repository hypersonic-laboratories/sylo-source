import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GitHubApi } from "../deploy/github.ts";
import { pushRevert } from "./dev-red.ts";
import { revertBranch } from "./main-red.ts";
import { keptParagraph, stageRevert } from "./revert.ts";

const env = {
  PATH: process.env.PATH ?? "",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A repository on dev with a base commit holding the backend's first migration and some code. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), "revert-test-"));
  roots.push(root);
  const work = join(root, "work");
  const git = (...args: string[]): string => execFileSync("git", ["-C", work, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (files: Record<string, string>): void => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), text);
    }
  };
  const commit = (message: string, files: Record<string, string>): string => {
    write(files);
    git("add", "--all");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  };
  mkdirSync(work);
  git("init", "--quiet", "-b", "dev");
  git("config", "core.autocrlf", "false");
  commit("Base", { "apps/api/migrations/0001_start.sql": "CREATE TABLE a (id int);\n", "apps/api/src/a.ts": "export const a = 1;\n" });
  const run = async (...args: string[]): Promise<string> => git(...args);
  return { root, work, git, commit, run };
}

const treeFiles = (git: (...args: string[]) => string, ref: string): string[] => git("ls-tree", "-r", "--name-only", ref).split("\n");

describe("the staged change of an automatic revert", () => {
  it("keeps a migration the reverted commit added, as the branch has it, and reverts the rest", async () => {
    const repo = repository();
    const culprit = repo.commit("Add devices (#41)", {
      "apps/api/migrations/0002_devices.sql": "CREATE TABLE devices (id int);\n",
      "apps/api/src/devices.ts": "export const devices = 1;\n",
      "apps/api/src/a.ts": "export const a = 2;\n",
    });
    repo.commit("Later", { "c.txt": "c\n" });
    expect(await stageRevert(repo.run, culprit, "dev")).toEqual(["apps/api/migrations/0002_devices.sql"]);
    repo.git("commit", "--quiet", "-m", "Revert");
    expect(treeFiles(repo.git, "HEAD")).toEqual(["apps/api/migrations/0001_start.sql", "apps/api/migrations/0002_devices.sql", "apps/api/src/a.ts", "c.txt"]);
    expect(repo.git("rev-parse", "HEAD:apps/api/migrations/0002_devices.sql")).toBe(repo.git("rev-parse", "HEAD~1:apps/api/migrations/0002_devices.sql"));
    expect(repo.git("show", "HEAD:apps/api/src/a.ts")).toBe("export const a = 1;");
  });

  it("changes nothing for a commit that adds no migration: the tree is git's own revert", async () => {
    const repo = repository();
    const culprit = repo.commit("Add code (#42)", { "apps/api/src/b.ts": "export const b = 1;\n", "apps/api/src/a.ts": "export const a = 2;\n" });
    repo.commit("Later", { "c.txt": "c\n" });
    expect(await stageRevert(repo.run, culprit, "dev")).toEqual([]);
    repo.git("commit", "--quiet", "-m", "Revert");
    const ours = repo.git("rev-parse", "HEAD^{tree}");
    repo.git("checkout", "--quiet", "-B", "plain", "HEAD~1");
    repo.git("revert", "--no-edit", culprit);
    expect(ours).toBe(repo.git("rev-parse", "HEAD^{tree}"));
  });

  it("reverts a change to a migration that was already there, as the database checked its earlier text", async () => {
    const repo = repository();
    const culprit = repo.commit("Edit the first migration", {
      "apps/api/migrations/0001_start.sql": "CREATE TABLE a (id bigint);\n",
      "apps/api/src/a.ts": "export const a = 2;\n",
    });
    expect(await stageRevert(repo.run, culprit, "dev")).toEqual([]);
    repo.git("commit", "--quiet", "-m", "Revert");
    expect(repo.git("show", "HEAD:apps/api/migrations/0001_start.sql")).toBe("CREATE TABLE a (id int);");
  });

  it("says so, and stages nothing, when the reverted commit only added migrations", async () => {
    const repo = repository();
    const culprit = repo.commit("Add a table", { "apps/api/migrations/0002_devices.sql": "CREATE TABLE devices (id int);\n" });
    await expect(stageRevert(repo.run, culprit, "dev")).rejects.toThrow(/nothing is left to revert/);
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it("fails loudly when the revert does not apply cleanly", async () => {
    const repo = repository();
    const culprit = repo.commit("Change a", { "apps/api/src/a.ts": "export const a = 2;\n" });
    repo.commit("Change a again", { "apps/api/src/a.ts": "export const a = 3;\n" });
    await expect(stageRevert(repo.run, culprit, "dev")).rejects.toThrow(/does not apply cleanly to dev/);
  });

  it("names the kept files and why in the pull request, and says nothing when none was kept", () => {
    expect(keptParagraph([], "dev")).toEqual([]);
    const said = keptParagraph(["apps/api/migrations/0002_devices.sql"], "dev").join("\n");
    expect(said).toContain("Kept as dev has them: `apps/api/migrations/0002_devices.sql`");
    expect(said).toContain("migrate.unknown_version");
  });
});

describe("dev-gate's revert, against a repository", { timeout: 60_000 }, () => {
  it("pushes a revert branch that keeps the migration the culprit added and says so in its message", async () => {
    const repo = repository();
    const bare = join(repo.root, "origin.git");
    execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=dev", bare], { env });
    const culprit = repo.commit("Add devices (#41)", {
      "apps/api/migrations/0002_devices.sql": "CREATE TABLE devices (id int);\n",
      "apps/api/src/devices.ts": "export const devices = 1;\n",
    });
    repo.git("push", "--quiet", bare, "dev");
    const api = { repository: "o/r", token: "t", baseUrl: "https://api.github.com", fetch } as GitHubApi;
    const kept = await pushRevert(api, bare, culprit, "Add devices (#41)", "https://github.com/o/r/actions/runs/1");
    expect(kept).toEqual(["apps/api/migrations/0002_devices.sql"]);
    const branch = revertBranch(culprit);
    const read = (...args: string[]): string => execFileSync("git", ["-C", bare, ...args], { encoding: "utf8", env }).trim();
    expect(read("ls-tree", "-r", "--name-only", branch).split("\n")).toEqual([
      "apps/api/migrations/0001_start.sql",
      "apps/api/migrations/0002_devices.sql",
      "apps/api/src/a.ts",
    ]);
    expect(read("rev-parse", `${branch}~1`)).toBe(culprit);
    expect(read("log", "-1", "--format=%B", branch)).toContain(
      "Kept as they are, as migrations the deploy already applied: apps/api/migrations/0002_devices.sql",
    );
  });
});
