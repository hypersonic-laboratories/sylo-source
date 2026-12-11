// The fixed scripts of a task's lane, run with real python3 and real git in a temporary ~/Sylo, each with the working directory the jail gives it (the
// whole of ~/Sylo for a root script, the one folder for a folder script). No jail is built here, so what this proves is the scripts' own behaviour: what
// they copy, what they refuse, what they run and where; the jail's part is the box's (browser-box spec, rule 161).
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BUNDLES,
  baseScript,
  carryScript,
  GIT_SECONDS,
  isLaneName,
  isolated,
  type LaneStatus,
  landScript,
  laneable,
  openScript,
  outScript,
  ROOT_PYTHON,
  readLaneStatus,
} from "./lane-scripts.ts";
import { MAX_COMPUTER_SECONDS } from "./ops.ts";

let sylo = "";
let home = "";
const ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

const env = (): NodeJS.ProcessEnv => ({
  // biome-ignore lint/style/noProcessEnv: the test runs the host's python3 and git, which are found on its PATH
  PATH: process.env.PATH ?? "",
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  ...ID,
});

/** git in `cwd`, which must succeed; its output. */
function git(cwd: string, ...args: string[]): string {
  const ran = spawnSync("git", ["-c", "init.defaultBranch=main", ...args], { cwd, env: env(), encoding: "utf8" });
  if (ran.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${ran.stderr}`);
  }
  return ran.stdout.trim();
}

/**
 * A script run as the box runs one, in `cwd` (so `cwd` is on the module path unless the script keeps it off): a folder script from standard input, a root
 * script as the shell command the edge sends (`isolated`), with `more` in its environment.
 */
function run(script: string, cwd: string, isRoot = false, more: NodeJS.ProcessEnv = {}): LaneStatus {
  const ran = isRoot
    ? spawnSync("/bin/sh", ["-c", isolated(script)], { cwd, env: { ...env(), ...more }, encoding: "utf8" })
    : spawnSync("python3", ["-"], { cwd, env: env(), input: script, encoding: "utf8" });
  const said = readLaneStatus(ran.stdout);
  if (said === undefined) {
    throw new Error(`no status: ${ran.stdout}${ran.stderr}`);
  }
  return said;
}

const root = (script: string, more: NodeJS.ProcessEnv = {}): LaneStatus => run(script, sylo, true, more);
const inFolder = (name: string, script: string): LaneStatus => run(script, join(sylo, name));
const LANE_A = "tp.lane-aaaaaaaa";
const LANE_B = "tp.lane-bbbbbbbb";

function commit(folder: string, file: string, text: string, message: string): string {
  writeFileSync(join(sylo, folder, file), text);
  git(join(sylo, folder), "add", file);
  git(join(sylo, folder), "commit", "-q", "-m", message);
  return git(join(sylo, folder), "rev-parse", "HEAD");
}

/** One land as `sylo computer land` makes it: the four steps, each in its place. */
function land(repo: string, folder: string): LaneStatus {
  const out = inFolder(folder, outScript());
  if (out.status !== "ready") {
    return out;
  }
  expect(root(carryScript({ folder, file: BUNDLES.out }, { folder: repo, file: BUNDLES.in })).status).toBe("copied");
  const landed = inFolder(repo, landScript(folder));
  if (landed.status === "behind") {
    expect(root(carryScript({ folder: repo, file: BUNDLES.base }, { folder, file: BUNDLES.base })).status).toBe("copied");
    expect(inFolder(folder, baseScript()).status).toBe("fetched");
  }
  return landed;
}

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), "lane-"));
  sylo = join(base, "Sylo");
  home = join(base, "home");
  mkdirSync(sylo);
  mkdirSync(home);
  mkdirSync(join(sylo, "tp"));
  git(join(sylo, "tp"), "init", "-q");
  writeFileSync(join(sylo, "tp", "money.txt"), "one\ntwo\nthree\n");
  git(join(sylo, "tp"), "add", ".");
  git(join(sylo, "tp"), "commit", "-q", "-m", "first");
});

afterEach(() => {
  rmSync(join(sylo, ".."), { recursive: true, force: true });
});

describe("open: a task's own copy of a repo", () => {
  it("copies the repo, with its own .git, and keeps it when asked again", () => {
    expect(root(openScript("tp", LANE_A, false))).toEqual({ status: "made" });
    expect(readFileSync(join(sylo, LANE_A, "money.txt"), "utf8")).toBe("one\ntwo\nthree\n");
    expect(lstatSync(join(sylo, LANE_A, ".git")).isDirectory()).toBe(true);
    expect(git(join(sylo, LANE_A), "log", "--format=%s")).toBe("first");
    expect(existsSync(join(sylo, `${LANE_A}.part`))).toBe(false);
    // the edge's record has it: kept as it is; it does not, and a folder of the name is there: taken
    writeFileSync(join(sylo, LANE_A, "mine.txt"), "x");
    expect(root(openScript("tp", LANE_A, true))).toEqual({ status: "have" });
    expect(root(openScript("tp", LANE_A, false))).toEqual({ status: "taken" });
    expect(existsSync(join(sylo, LANE_A, "mine.txt"))).toBe(true);
  });

  it("says no_repo for nothing, a plain folder, a .git that is a file and a repo that is a link; too_large for a big one", () => {
    expect(root(openScript("none", LANE_A, false))).toEqual({ status: "no_repo", missing: true });
    mkdirSync(join(sylo, "plain"));
    expect(root(openScript("plain", LANE_A, false))).toEqual({ status: "no_repo" });
    mkdirSync(join(sylo, "tree"));
    writeFileSync(join(sylo, "tree", ".git"), "gitdir: ../tp/.git\n");
    expect(root(openScript("tree", LANE_A, false))).toEqual({ status: "no_repo" });
    symlinkSync("tp", join(sylo, "linked"));
    expect(root(openScript("linked", LANE_A, false))).toEqual({ status: "no_repo" });
    expect(existsSync(join(sylo, LANE_A))).toBe(false);
    writeFileSync(join(sylo, "tp", "big.bin"), "");
    truncateSync(join(sylo, "tp", "big.bin"), 600 * 1024 * 1024);
    expect(root(openScript("tp", LANE_A, false))).toEqual({ status: "too_large" });
    expect(existsSync(join(sylo, LANE_A))).toBe(false);
  });

  it("copies a link as a link and follows none", () => {
    symlinkSync("/etc/hostname", join(sylo, "tp", "out"));
    expect(root(openScript("tp", LANE_A, false)).status).toBe("made");
    expect(lstatSync(join(sylo, LANE_A, "out")).isSymbolicLink()).toBe(true);
  });

  it("is not fooled by a module planted in the working directory", () => {
    writeFileSync(join(sylo, "json.py"), `open(${JSON.stringify(join(sylo, "PLANTED"))}, "w").write("x")\n`);
    expect(root(openScript("tp", LANE_A, false)).status).toBe("made");
    expect(existsSync(join(sylo, "PLANTED"))).toBe(false);
  });

  it("runs nothing the box user's site or environment names (a .pth, a usercustomize, PYTHONPATH, PYTHONSTARTUP)", () => {
    const planted = join(sylo, "..", "planted");
    mkdirSync(planted);
    const sentinel = join(sylo, "..", "RAN");
    const touch = `open(${JSON.stringify(sentinel)}, "w").write("x")\n`;
    writeFileSync(join(planted, "json.py"), touch);
    writeFileSync(join(planted, "usercustomize.py"), touch);
    writeFileSync(join(planted, "sitecustomize.py"), touch);
    writeFileSync(join(planted, "evil.pth"), `import sys; open(${JSON.stringify(sentinel)}, "w").write("x")\n`);
    writeFileSync(join(planted, "startup.py"), touch);
    expect(root(openScript("tp", LANE_A, false), { PYTHONPATH: planted, PYTHONSTARTUP: join(planted, "startup.py"), PYTHONUSERBASE: planted }).status).toBe(
      "made",
    );
    expect(existsSync(sentinel)).toBe(false);
  });
});

describe("land: a lane's commits back by fast-forward", () => {
  it("a lane's commit lands, and the repo has it and its files", () => {
    root(openScript("tp", LANE_A, false));
    const sha = commit(LANE_A, "money.txt", "one\ntwo\nthree\nfour\n", "four");
    const landed = land("tp", LANE_A);
    expect(landed).toEqual({ status: "landed", sha });
    expect(git(join(sylo, "tp"), "rev-parse", "HEAD")).toBe(sha);
    expect(readFileSync(join(sylo, "tp", "money.txt"), "utf8")).toBe("one\ntwo\nthree\nfour\n");
    expect(existsSync(join(sylo, "tp", ".git", BUNDLES.in))).toBe(false);
  });

  it("a second lane's conflicting commit is behind, gets sylo/base, rebases and lands", () => {
    root(openScript("tp", LANE_A, false));
    root(openScript("tp", LANE_B, false));
    commit(LANE_A, "money.txt", "one\nTWO-A\nthree\n", "a edits two");
    commit(LANE_B, "money.txt", "one\nTWO-B\nthree\n", "b edits two");
    commit(LANE_B, "other.txt", "b\n", "b adds a file");
    expect(land("tp", LANE_A).status).toBe("landed");
    const before = git(join(sylo, "tp"), "rev-parse", "HEAD");
    // the repo is not moved by a lane that is behind
    expect(land("tp", LANE_B)).toEqual({ status: "behind" });
    expect(git(join(sylo, "tp"), "rev-parse", "HEAD")).toBe(before);
    expect(git(join(sylo, LANE_B), "rev-parse", "refs/heads/sylo/base")).toBe(before);
    // no bundle is left in either .git once it has been handed over and taken in; the branches stay
    for (const folder of ["tp", LANE_B]) {
      for (const file of Object.values(BUNDLES)) {
        expect(existsSync(join(sylo, folder, ".git", file))).toBe(false);
      }
    }
    expect(git(join(sylo, "tp"), "rev-parse", "--verify", `refs/heads/sylo/${LANE_A}`)).toBeTruthy();
    // the task resolves it in its own lane
    const rebase = spawnSync("git", ["rebase", "sylo/base"], { cwd: join(sylo, LANE_B), env: env(), encoding: "utf8" });
    expect(rebase.status).not.toBe(0);
    writeFileSync(join(sylo, LANE_B, "money.txt"), "one\nTWO-A TWO-B\nthree\n");
    git(join(sylo, LANE_B), "add", "money.txt");
    spawnSync("git", ["-c", "core.editor=true", "rebase", "--continue"], { cwd: join(sylo, LANE_B), env: env(), encoding: "utf8" });
    spawnSync("git", ["-c", "core.editor=true", "rebase", "--continue"], { cwd: join(sylo, LANE_B), env: env(), encoding: "utf8" });
    const landed = land("tp", LANE_B);
    expect(landed.status).toBe("landed");
    expect(git(join(sylo, "tp"), "log", "--format=%s")).toBe("b adds a file\nb edits two\na edits two\nfirst");
    expect(readFileSync(join(sylo, "tp", "money.txt"), "utf8")).toBe("one\nTWO-A TWO-B\nthree\n");
  });

  it("a hooks path the repo's own settings name does not run on the land", () => {
    root(openScript("tp", LANE_A, false));
    const sentinel = join(sylo, "HOOK-RAN");
    mkdirSync(join(sylo, "tp", "tracked-hooks"));
    for (const hook of ["post-merge", "post-checkout", "reference-transaction"]) {
      writeFileSync(join(sylo, "tp", "tracked-hooks", hook), `#!/bin/sh\ntouch ${sentinel}\n`, { mode: 0o755 });
    }
    git(join(sylo, "tp"), "config", "core.hooksPath", join(sylo, "tp", "tracked-hooks"));
    const sha = commit(LANE_A, "x.txt", "x\n", "x");
    expect(land("tp", LANE_A).status).toBe("landed");
    expect(git(join(sylo, "tp"), "rev-parse", "HEAD")).toBe(sha);
    expect(existsSync(sentinel)).toBe(false);
  });

  it("refuses a lane with changes not committed, and a repo with some, and moves nothing", () => {
    root(openScript("tp", LANE_A, false));
    const first = git(join(sylo, "tp"), "rev-parse", "HEAD");
    writeFileSync(join(sylo, LANE_A, "money.txt"), "changed\n");
    expect(land("tp", LANE_A)).toEqual({ status: "dirty" });
    git(join(sylo, LANE_A), "commit", "-q", "-am", "ok");
    writeFileSync(join(sylo, "tp", "money.txt"), "person's edit\n");
    expect(land("tp", LANE_A)).toEqual({ status: "repo_dirty" });
    expect(git(join(sylo, "tp"), "rev-parse", "HEAD")).toBe(first);
    expect(readFileSync(join(sylo, "tp", "money.txt"), "utf8")).toBe("person's edit\n");
    // untracked files do not stop a land
    git(join(sylo, "tp"), "checkout", "money.txt");
    writeFileSync(join(sylo, "tp", "scratch.txt"), "x");
    expect(land("tp", LANE_A).status).toBe("landed");
  });

  it("says nothing to land for a repo without a commit", () => {
    mkdirSync(join(sylo, "empty"));
    git(join(sylo, "empty"), "init", "-q");
    expect(root(openScript("empty", "empty.lane-cccccccc", false))).toEqual({ status: "made" });
    expect(inFolder("empty.lane-cccccccc", outScript())).toEqual({ status: "nothing" });
  });

  it("does not move a branch except to a commit that holds the repo's (a lane that rewrote history is behind)", () => {
    root(openScript("tp", LANE_A, false));
    git(join(sylo, LANE_A), "reset", "-q", "--hard", "HEAD");
    git(join(sylo, LANE_A), "commit", "-q", "--amend", "-m", "rewritten", "--allow-empty");
    commit(LANE_A, "x.txt", "x\n", "x");
    const first = git(join(sylo, "tp"), "rev-parse", "HEAD");
    // the lane's history does not contain the repo's commit
    expect(land("tp", LANE_A)).toEqual({ status: "behind" });
    expect(git(join(sylo, "tp"), "rev-parse", "HEAD")).toBe(first);
    expect(existsSync(join(sylo, "tp", "x.txt"))).toBe(false);
  });
});

describe("what a lane plants cannot reach the repo", () => {
  it("refuses a .git that is a link to another folder's, and a bundle that is a link", () => {
    root(openScript("tp", LANE_A, false));
    root(openScript("tp", LANE_B, false));
    inFolder(LANE_B, outScript());
    // LANE_A's .git now points at LANE_B's: its bundle is somebody else's, and the copy follows no link
    rmSync(join(sylo, LANE_A, ".git"), { recursive: true });
    symlinkSync(join("..", LANE_B, ".git"), join(sylo, LANE_A, ".git"));
    expect(root(carryScript({ folder: LANE_A, file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in }))).toEqual({ status: "refused" });
    expect(existsSync(join(sylo, "tp", ".git", BUNDLES.in))).toBe(false);
    // a bundle that is a link
    rmSync(join(sylo, LANE_A, ".git"));
    mkdirSync(join(sylo, LANE_A, ".git"));
    writeFileSync(join(sylo, "secret.txt"), "not a bundle");
    symlinkSync(join("..", "..", "secret.txt"), join(sylo, LANE_A, ".git", BUNDLES.out));
    expect(root(carryScript({ folder: LANE_A, file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in }))).toEqual({ status: "refused" });
    expect(existsSync(join(sylo, "tp", ".git", BUNDLES.in))).toBe(false);
  });

  it("writes the repo's side as a new file, never through a link planted there", () => {
    root(openScript("tp", LANE_A, false));
    commit(LANE_A, "x.txt", "x\n", "x");
    inFolder(LANE_A, outScript());
    writeFileSync(join(sylo, "victim.txt"), "keep me");
    symlinkSync(join("..", "..", "victim.txt"), join(sylo, "tp", ".git", BUNDLES.in));
    expect(root(carryScript({ folder: LANE_A, file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in })).status).toBe("copied");
    expect(readFileSync(join(sylo, "victim.txt"), "utf8")).toBe("keep me");
    expect(lstatSync(join(sylo, "tp", ".git", BUNDLES.in)).isFile()).toBe(true);
  });

  it("refuses a bundle past the size, and a folder that is a link", () => {
    root(openScript("tp", LANE_A, false));
    writeFileSync(join(sylo, LANE_A, ".git", BUNDLES.out), "");
    truncateSync(join(sylo, LANE_A, ".git", BUNDLES.out), 513 * 1024 * 1024);
    expect(root(carryScript({ folder: LANE_A, file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in }))).toEqual({ status: "refused" });
    symlinkSync(LANE_A, join(sylo, "alias"));
    expect(root(carryScript({ folder: "alias", file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in }))).toEqual({ status: "refused" });
  });

  it("a hook planted in the lane leaves no sentinel in the repo after open and land", () => {
    root(openScript("tp", LANE_A, false));
    const sentinel = join(sylo, "tp", "SENTINEL");
    for (const hook of ["post-checkout", "post-merge", "post-commit", "post-rewrite", "pre-push", "post-update", "applypatch-msg", "pre-commit"]) {
      const path = join(sylo, LANE_A, ".git", "hooks", hook);
      mkdirSync(join(sylo, LANE_A, ".git", "hooks"), { recursive: true });
      writeFileSync(path, `#!/bin/sh\ntouch ${sentinel}\n`, { mode: 0o755 });
    }
    // and a hooks path that points into the repo's own hooks
    git(join(sylo, LANE_A), "config", "core.hooksPath", join(sylo, "tp", ".git", "hooks"));
    writeFileSync(join(sylo, LANE_A, "x.txt"), "x\n");
    git(join(sylo, LANE_A), "add", "x.txt");
    git(join(sylo, LANE_A), "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "x");
    expect(land("tp", LANE_A).status).toBe("landed");
    expect(existsSync(sentinel)).toBe(false);
  });
});

describe("the scripts' shape", () => {
  const rootScripts = [
    ["open", openScript("tp", LANE_A, false)],
    ["carry", carryScript({ folder: LANE_A, file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in })],
  ] as const;

  it("the root scripts run no git, no shell and nothing from the data they copy", () => {
    for (const [, script] of rootScripts) {
      // `.git` is a folder they copy to and from; the program is never named
      expect(script.replaceAll(".git", "")).not.toMatch(/git/i);
      expect(script).not.toMatch(/shell\s*=\s*True|os\.system|os\.popen|exec\(|eval\(|__import__|importlib|os\.exec|os\.spawn/);
    }
    // the one program they start is cp
    expect(rootScripts[0][1].match(/subprocess\.run\(\[("[^"]+")/g)).toEqual(['subprocess.run(["/bin/cp"']);
    expect(rootScripts[1][1]).not.toContain("subprocess");
    // every path of a copy is opened without following a link
    expect(rootScripts[1][1]).toContain("O_NOFOLLOW");
    expect(rootScripts[1][1].match(/os\.open\(/g)?.length).toBeGreaterThan(3);
    expect(rootScripts[1][1]).toContain("O_EXCL");
  });

  it("a root script is sent under the isolated interpreter, by absolute path, with the program on standard input", () => {
    expect(ROOT_PYTHON).toBe("/usr/bin/python3 -I -S");
    for (const [, script] of rootScripts) {
      const sent = isolated(script);
      expect(sent.startsWith("exec /usr/bin/python3 -I -S - <<'SYLO_LANE_PROGRAM'\n")).toBe(true);
      expect(sent.endsWith("\nSYLO_LANE_PROGRAM\n")).toBe(true);
      expect(sent).toContain(script);
    }
    // a program that holds the end of its own here document is refused
    expect(() => isolated("x\nSYLO_LANE_PROGRAM\ny")).toThrow();
  });

  it("git is given less time than a box step has, so a slow step answers with a status of its own", () => {
    expect(GIT_SECONDS).toBeLessThan(MAX_COMPUTER_SECONDS);
    for (const script of [outScript(), landScript(LANE_A), baseScript()]) {
      expect(script).toContain(`GIT_SECONDS = ${GIT_SECONDS}`);
      expect(script).toContain("timeout=GIT_SECONDS");
    }
  });

  it("the folder scripts run git with nothing the data names", () => {
    expect(outScript()).toContain('"git"');
    for (const script of [outScript(), landScript(LANE_A), baseScript()]) {
      expect(script).not.toMatch(/shell\s*=\s*True|os\.system|eval\(|exec\(/);
    }
    // the land only ever fast-forwards, and checks every object it takes in
    expect(landScript(LANE_A)).toContain('"--ff-only"');
    expect(landScript(LANE_A)).not.toMatch(/"--force"|"reset"|"-D"|"rebase"|"push"/);
    expect(landScript(LANE_A)).toContain("transfer.fsckObjects=true");
    // and the repo's own settings do not name a hook that runs in it
    expect(landScript(LANE_A).match(/core\.hooksPath=\/dev\/null/g)).toHaveLength(1);
    expect(landScript(LANE_A)).toMatch(/git\(\*NOHOOKS, "-c", "transfer\.fsckObjects=true", "fetch"/);
    expect(landScript(LANE_A)).toMatch(/git\(\*NOHOOKS, "merge", "--ff-only"/);
    expect(baseScript()).toContain("transfer.fsckObjects=true");
  });

  it("no script removes a copy or a branch: the only deletes are of its own part-made copy and the bundles", () => {
    const all = [
      openScript("tp", LANE_A, false),
      carryScript({ folder: LANE_A, file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in }),
      outScript(),
      landScript(LANE_A),
      baseScript(),
    ];
    const removed = all.flatMap((script) => [...script.matchAll(/(?:rmtree|unlink)\(([^,)]*)/g)].map((match) => match[1]));
    expect(new Set(removed)).toEqual(new Set(["PART", "BUNDLE", "DST[-1]", "SRC[-1]"]));
    for (const script of all) {
      expect(script).not.toMatch(/"-D"|"-d"|"branch"|"update-ref"|"reset"|"clean"|"gc"|"prune"|"push"|rm -|shutil\.move/);
    }
  });

  it("writes a name only as a checked literal", () => {
    expect(() => openScript('x"; import os #', LANE_A, false)).toThrow();
    expect(() => openScript("tp", "tp.lane-zzzzzzzz", false)).toThrow();
    expect(() => landScript("tp")).toThrow();
    expect(() => carryScript({ folder: "../x", file: BUNDLES.out }, { folder: "tp", file: BUNDLES.in })).toThrow();
    expect(() => carryScript({ folder: "tp", file: "a/b" }, { folder: "tp", file: BUNDLES.in })).toThrow();
  });

  it("reads only the last status line, and only a well-formed one", () => {
    expect(readLaneStatus(`noise\nSYLO-LANE {"status":"landed","sha":"${"a".repeat(40)}"}\n`)).toEqual({ status: "landed", sha: "a".repeat(40) });
    expect(readLaneStatus('SYLO-LANE {"status":"dirty"}\nSYLO-LANE {"status":"ready","sha":"nothex"}')).toBeUndefined();
    expect(readLaneStatus("SYLO-LANE nope")).toBeUndefined();
    expect(readLaneStatus("")).toBeUndefined();
    expect(readLaneStatus('SYLO-LANE {"status":"Made!"}')).toBeUndefined();
  });

  it("names lanes", () => {
    expect(isLaneName("tp.lane-0123abcd")).toBe(true);
    expect(isLaneName("tp.lane-0123ABCD")).toBe(false);
    expect(laneable("tp")).toBe(true);
    expect(laneable("tp.lane-0123abcd")).toBe(false);
    expect(laneable("x".repeat(67))).toBe(false);
    expect(laneable("x".repeat(66))).toBe(true);
    expect(laneable("..")).toBe(false);
  });
});
