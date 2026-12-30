import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../ci/gitleaks.sh", import.meta.url));
// The script needs bash 4.4, and macOS ships 3.2.
const BASH = ["bash", "/opt/homebrew/bin/bash", "/usr/local/bin/bash"].find(
  (bin) => spawnSync(bin, ["-c", "((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404))"]).status === 0,
);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A repo whose base, main and head each carry their own ignore list and config; the scan is replaced by one that prints what it was given. */
function scanned(configRef?: string): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "gitleaks-"));
  dirs.push(dir);
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const commit = (name: string): string => {
    writeFileSync(join(dir, ".gitleaksignore"), `ignore of ${name}\n`);
    writeFileSync(join(dir, ".gitleaks.toml"), `# config of ${name}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", name);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "dev");
  const base = commit("base");
  git("update-ref", "refs/remotes/origin/main", commit("main"));
  git("reset", "-q", "--hard", base);
  const head = commit("head");
  const run = spawnSync(BASH ?? "bash", ["-c", 'source "$1"; install() { :; }; scan() { cat -- "$2" .gitleaksignore; }; main', "test", SCRIPT], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "true", BASE_SHA: base, HEAD_SHA: head, GITLEAKS_CONFIG_REF: configRef ?? "" },
  });
  return { status: run.status, out: run.stdout };
}

describe.skipIf(BASH === undefined)("tools/ci/gitleaks.sh", () => {
  it("judges a range by its base's config and ignore list, never the head's", () => {
    const { status, out } = scanned();
    expect(status).toBe(0);
    expect(out).toContain("# config of base\nignore of base\n");
    expect(out).not.toContain("head");
  });

  it("reads both from the commit GITLEAKS_CONFIG_REF names, so a base that can't move doesn't keep a false finding", () => {
    const { status, out } = scanned("refs/remotes/origin/main");
    expect(status).toBe(0);
    expect(out).toContain("# config of main\nignore of main\n");
    expect(out).not.toMatch(/of (base|head)/);
  });

  it("fails when that commit is missing, rather than scan under other rules", () => {
    const { status, out } = scanned("refs/remotes/origin/nowhere");
    expect(status).toBe(1);
    expect(out).toBe("");
  });
});
