import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROJECTS } from "../ci/tests.ts";
import { MODULE_MISSING } from "../crypto-module.ts";
import { copyGitEnv } from "./source-git.ts";
import {
  BUILD,
  COMMIT,
  childEnv,
  failureLines,
  INSTALL,
  lockfileChange,
  main,
  makeHome,
  NO_PLACES,
  NO_PNPM,
  PASSED,
  parseOptions,
  pnpmPlace,
  pnpmStart,
  refusals,
  STEPS,
  TYPECHECK_HEAP,
  testCommand,
  USAGE,
  withHeap,
} from "./standalone.ts";

// The run of the public copy (standalone.ts) without its install, build and tests, which take minutes and run nightly: what it parses, the
// commands it would run in the copy, what it hands them, and what it refuses before writing anything.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the options", () => {
  it("tests the tools project in a fresh temporary folder unless told otherwise", () => {
    expect(parseOptions([])).toEqual({ tests: "tools", keep: undefined });
    expect(parseOptions(["--tests", "all"])).toEqual({ tests: "all", keep: undefined });
    expect(parseOptions(["--keep", "copy", "--tests", "tools"])).toEqual({ tests: "tools", keep: "copy" });
    expect(parseOptions(["--keep=copy"])).toEqual({ tests: "tools", keep: "copy" });
  });

  it("answers anything else with the usage", () => {
    for (const argv of [
      ["--tests", "some"],
      ["--tests"],
      ["--keep"],
      ["--keep", ""],
      ["--keep", "--tests", "all"],
      ["--keep", "a", "--keep", "b"],
      ["--tests", "all", "--tests", "tools"],
      ["--to", "copy"],
      ["copy"],
    ]) {
      expect(parseOptions(argv), JSON.stringify(argv)).toBe(USAGE);
    }
  });
});

describe("the commands it runs in the copy", () => {
  it("installs the frozen lockfile from the store alone, never from the network", () => {
    expect(INSTALL).toEqual({ args: ["install", "--frozen-lockfile", "--offline"], heap: false });
    expect(INSTALL.args.join(" ")).not.toMatch(/prefer-offline|no-frozen|fix-lockfile|--force/);
  });

  // pnpm check's typecheck and lint, as the repository's own scripts write them: a change there is a change here, or the copy is held to less.
  it("typechecks and lints as the repository's own typecheck and lint scripts do, and in that order", () => {
    const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { scripts: { typecheck: string; lint: string } };
    const asRun = BUILD.map((command) => command.args.slice(1).join(" "));
    expect([...scripts.typecheck.split(" && "), scripts.lint]).toEqual(asRun);
    expect(BUILD.map((command) => command.args[0])).toEqual(["exec", "exec", "exec"]);
    // Only the typecheck takes the gate's heap.
    expect(BUILD.map((command) => command.heap)).toEqual([true, true, false]);
  });

  it("tests the tools project and the backend's by the names the test selection gives them, or every project the copy lists", () => {
    expect(testCommand("tools").args).toEqual(["exec", "vitest", "run", "--project", "tools (node)", "--project", "api (node)"]);
    expect([PROJECTS.tools, PROJECTS["apps/api"]]).toEqual(["tools (node)", "api (node)"]);
    expect(testCommand("all").args).toEqual(["exec", "vitest", "run"]);
    expect(() => testCommand("tools", ["tools", "nowhere"])).toThrow("nowhere is no Vitest project");
  });

  it("numbers six steps, from the plan to the folder", () => {
    expect(STEPS).toHaveLength(6);
    expect(STEPS[0]).toBe("the plan");
    expect(STEPS.at(-1)).toBe("the folder");
  });

  it("commits every file it wrote once, as an author it names, with no hook and no signing", () => {
    expect(COMMIT.map((args) => args.filter((arg) => !arg.startsWith("user.") && arg !== "-c")[0])).toEqual(["init", "add", "commit"]);
    expect(COMMIT[0]).toContain("--initial-branch=main");
    expect(COMMIT[1]).toEqual(["add", "--all", "--force"]);
    const commit = COMMIT[2] ?? [];
    expect(commit.slice(0, 4)).toEqual(["-c", "user.name=copy-out", "-c", "user.email=copy-out@example.invalid"]);
    expect(commit).toEqual(expect.arrayContaining(["--no-verify", "--no-gpg-sign"]));
  });
});

describe("what the commands are given", () => {
  const places = { home: "/run/home", store: "/run/store/v11", cache: "/run/cache" };

  it("hands them the names it passes and the run's own home, store and cache, and nothing else of the caller's", () => {
    const caller = {
      PATH: "/bin",
      TMPDIR: "/tmp/run",
      CI: "true",
      VITEST_MAX_WORKERS: "2",
      HOME: "/root",
      NODE_OPTIONS: "--require ./elsewhere.js",
      npm_config_store_dir: "/elsewhere",
      PNPM_HOME: "/pnpm",
      GIT_DIR: "/elsewhere/.git",
      GIT_WORK_TREE: "/elsewhere",
      GITHUB_TOKEN: "x",
      GITHUB_ACTIONS: "true",
      ACTIONS_RUNTIME_TOKEN: "x",
      RUNNER_TEMP: "/runner/tmp",
      DATABASE_URL: "postgres://db.example.invalid/db",
      APIKEY: "x",
      SLACK_WEBHOOK: "https://hooks.example.invalid/x",
    };
    expect(childEnv(caller, places, "linux")).toEqual({
      PATH: "/bin",
      TMPDIR: "/tmp/run",
      CI: "true",
      VITEST_MAX_WORKERS: "2",
      HOME: "/run/home",
      pnpm_config_store_dir: "/run/store/v11",
      pnpm_config_cache_dir: "/run/cache",
    });
  });

  it("takes Windows' names whatever their case, and points the home and its roaming settings into the run's home", () => {
    // As Windows writes them, mixed case and all.
    const caller = Object.fromEntries([
      ["Path", "C:/bin"],
      ["SystemRoot", "C:/Windows"],
      ["ComSpec", "C:/Windows/cmd.exe"],
      ["PATHEXT", ".COM;.EXE"],
      ["TEMP", "C:/t"],
      ["TMP", "C:/t"],
      ["HOME", "C:/profile"],
      ["USERPROFILE", "C:/profile"],
      ["APPDATA", "C:/profile/AppData/Roaming"],
      ["LOCALAPPDATA", "C:/profile/AppData/Local"],
      ["USERNAME", "someone"],
    ]);
    const env = childEnv(caller, places, "win32");
    // SystemRoot, ComSpec and PATHEXT too stay behind: the install, the typecheck, Biome and the tests run the same without them.
    expect(Object.keys(env).sort()).toEqual([
      "APPDATA",
      "HOME",
      "LOCALAPPDATA",
      "Path",
      "TEMP",
      "TMP",
      "USERPROFILE",
      "pnpm_config_cache_dir",
      "pnpm_config_store_dir",
    ]);
    expect([env.HOME, env.USERPROFILE]).toEqual([places.home, places.home]);
    expect(env.APPDATA).toBe(join(places.home, "AppData", "Roaming"));
    expect(env.LOCALAPPDATA).toBe("C:/profile/AppData/Local");
  });

  it("says why it passes each name, and passes none of CI's, git's, pnpm's or the home's", () => {
    for (const [name, reason] of Object.entries(PASSED)) {
      expect(name, name).toBe(name.toUpperCase());
      expect(reason.length, name).toBeGreaterThan(20);
    }
    expect(Object.keys(PASSED).filter((name) => /^(?:GITHUB|ACTIONS|RUNNER|GIT|NPM|PNPM|NODE)_|^(?:HOME|USERPROFILE|APPDATA)$/.test(name))).toEqual([]);
  });

  it("makes the run's home with the folders Windows tools read, and asks pnpm where its store and cache are", () => {
    const home = join(mkdtempSync(join(tmpdir(), "standalone-run-")), "home");
    try {
      makeHome(home);
      expect(existsSync(join(home, "AppData", "Roaming"))).toBe(true);
    } finally {
      rmSync(join(home, ".."), { recursive: true, force: true });
    }
    const answering = (text: string): string[] => [process.execPath, "-e", `process.stdout.write(${JSON.stringify(text)})`, "--"];
    expect(pnpmPlace(REPO_ROOT, answering("a notice\n/run/store/v11\n"), "store")).toBe("/run/store/v11");
    expect(pnpmPlace(REPO_ROOT, answering(""), "cache")).toBeUndefined();
    expect(pnpmPlace(REPO_ROOT, [join(REPO_ROOT, "no-such-pnpm")], "store")).toBeUndefined();
  });

  it("runs the copy's own git with none of this machine's git variables or config", () => {
    expect(copyGitEnv({ PATH: "/bin", GIT_DIR: "/elsewhere/.git", GIT_AUTHOR_NAME: "someone", GIT_COMMITTER_EMAIL: "x", GIT_EDITOR: "true" })).toEqual({
      PATH: "/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    });
  });

  it("gives the typecheck the gate's heap as its only NODE_OPTIONS", () => {
    expect(withHeap({ PATH: "/bin" })).toEqual({ PATH: "/bin", NODE_OPTIONS: TYPECHECK_HEAP });
    expect(withHeap({ NODE_OPTIONS: "--require ./elsewhere.js" }).NODE_OPTIONS).toBe(TYPECHECK_HEAP);
  });

  it("starts pnpm as this run was started, and never through a shell", () => {
    const node = "/usr/bin/node";
    expect(pnpmStart("win32", "C:/pnpm/bin/pnpm.cjs", node)).toEqual([node, "C:/pnpm/bin/pnpm.cjs"]);
    expect(pnpmStart("win32", "C:\\pnpm\\exe\\pnpm.exe", node)).toEqual(["C:\\pnpm\\exe\\pnpm.exe"]);
    expect(pnpmStart("linux", "/pnpm/dist/pnpm.mjs", node)).toEqual([node, "/pnpm/dist/pnpm.mjs"]);
    expect(pnpmStart("linux", "/pnpm/bin/pnpm", node)).toEqual(["/pnpm/bin/pnpm"]);
    // Not through pnpm: the PATH's pnpm, which Windows starts only through a shell.
    expect(pnpmStart("linux", undefined, node)).toEqual(["pnpm"]);
    expect(pnpmStart("win32", undefined, node)).toBeUndefined();
    expect(pnpmStart("win32", "C:/pnpm/pnpm.cmd", node)).toBeUndefined();
    // npm started it: the copy is still pnpm's.
    expect(pnpmStart("linux", "/npm/bin/npm-cli.js", node)).toEqual(["pnpm"]);
  });
});

describe("what it refuses, and how it says so", () => {
  it("says every reason not to start at once, before writing anything", () => {
    expect(refusals({ changes: [], keep: undefined, module: undefined, pnpm: true, places: true })).toEqual([]);
    expect(refusals({ changes: [], keep: undefined, module: undefined, pnpm: true, places: false })).toEqual([NO_PLACES]);
    expect(
      refusals({ changes: [" M tools/src/oss/scrub.ts"], keep: "the target folder isn't empty", module: MODULE_MISSING, pnpm: false, places: false }),
    ).toEqual([
      "commit or drop these first, so the copy is what was reviewed:\n M tools/src/oss/scrub.ts",
      "--keep: the target folder isn't empty",
      MODULE_MISSING,
      NO_PNPM,
    ]);
    expect(MODULE_MISSING).toContain("pnpm build:wasm");
  });

  it("refuses a --keep folder inside this repository, and writes nothing there", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const inside = join(REPO_ROOT, "tools", "src", "oss", "standalone-run-never-written");
    expect(main(["--keep", inside], REPO_ROOT)).toBe(1);
    expect(existsSync(inside)).toBe(false);
    expect(errors.mock.calls.flat().join("\n")).toContain("--keep: the target is inside this repository");
  });

  it("answers a wrong option with the usage, and exit code 2", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(main(["--tests", "some"], REPO_ROOT)).toBe(2);
    expect(errors).toHaveBeenCalledWith(USAGE);
  });

  it("names the line where an install rewrote the lockfile, and nothing when it left every byte", () => {
    const written = new TextEncoder().encode("lockfileVersion: '9.0'\n\nimporters:\n");
    expect(lockfileChange(written, written)).toBeUndefined();
    expect(lockfileChange(written, new TextEncoder().encode("lockfileVersion: '9.0'\n\nimporters: {}\n"))).toContain("from line 3");
    expect(lockfileChange(written, new TextEncoder().encode("lockfileVersion: '9.0'\n\nimporters:\n\n"))).toContain("from line 4");
  });

  // The nightly job's continue-on-error leaves its run green, so a red copy is said on the run's page as an annotation too.
  it("says a failure as its message, and in CI as an error annotation of its first line too", () => {
    expect(failureLines("step 3 failed\npnpm said more", false)).toEqual(["step 3 failed\npnpm said more"]);
    expect(failureLines("step 3 failed\npnpm said more", true)).toEqual(["step 3 failed\npnpm said more", "::error title=The public copy::step 3 failed"]);
  });
});
