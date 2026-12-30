import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, type TestContext } from "vitest";
import { bashFor } from "./run-bash.ts";

// apps/keys/sign-release.sh in a repository made for the test, with a remote of its own, and stand-ins for what it runs: pnpm and node on
// PATH, and the repository's own tools/ci/module.sh. Each logs how it was called to $STAND_IN_LOG. node writes the build's release.json
// ($BUILT_RELEASE), answers each `verify` in turn as $VERIFY_RESULTS says (exit statuses), and `sign` writes the two signed files. Nothing
// here holds or reads a key: the default key path falls in the test's own HOME, where the only file ever made is the script's own record
// of the image it last signed in.
const SCRIPT = fileURLToPath(new URL("../../apps/keys/sign-release.sh", import.meta.url));
const BASH = bashFor(process.platform, () => execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim());
const NODE = `#!/usr/bin/env bash
printf 'node %s\\n' "$*" >>"\${STAND_IN_LOG}"
case "$1 \${2:-}" in
  "apps/keys/build.mjs "*)
    mkdir -p apps/keys/dist
    printf '%s\\n' "\${BUILT_RELEASE}" >apps/keys/dist/release.json
    ;;
  "apps/keys/src/release/cli.ts verify")
    asked="$(($(cat "\${STAND_IN_LOG}.verifies" 2>/dev/null || echo 0) + 1))"
    echo "\${asked}" >"\${STAND_IN_LOG}.verifies"
    read -r -a results <<<"\${VERIFY_RESULTS}"
    exit "\${results[asked - 1]:-1}"
    ;;
  "apps/keys/src/release/cli.ts sign")
    printf 'new manifest\\n' >apps/keys/dist/manifest.json
    printf 'new signature\\n' >apps/keys/dist/manifest.sig
    exit "\${SIGN_STATUS:-0}"
    ;;
  *) exit 64 ;;
esac
`;
const PNPM = `#!/usr/bin/env bash\nprintf 'pnpm %s\\n' "$*" >>"\${STAND_IN_LOG}"\n`;
const MODULE_SH = `#!/usr/bin/env bash
set -Eeuo pipefail
root="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")/../.." && pwd -P)"
digest="$(sed -n 's/.*"digest": "\\(sha256:[0-9a-f]*\\)".*/\\1/p' "\${root}/tools/ci/module-image.json")"
case $1 in
  reference)
    printf 'module.sh reference\\n' >>"\${STAND_IN_LOG}"
    printf 'registry.example.invalid/sylo-rust@%s\\n' "\${digest}"
    ;;
  build)
    printf 'module.sh build %s\\n' "\${*:2}" >>"\${STAND_IN_LOG}"
    mkdir -p "$2"
    # The key page's module with --key-page, and the Workers' release module without it.
    if [[ \${3:-} == --key-page ]]; then printf 'module' >"$2/sylo_crypto_key_page.wasm"; else printf 'module' >"$2/sylo_crypto.wasm"; fi
    printf 'advisories ok, bans ok, licenses ok, sources ok\\nVetting Succeeded (44 fully audited, 3 partially audited, 76 exempted)\\n'
    printf 'sha256 %s\\ncommit %s, image registry.example.invalid/sylo-rust@%s\\n' "\${MODULE_SHA}" "$(git -C "\${root}" rev-parse HEAD)" "\${digest}"
    ;;
esac
`;
const MODULE_SHA = createHash("sha256").update("module").digest("hex");
const FIRST_IMAGE = `sha256:${"1".repeat(64)}`;
const NEXT_IMAGE = `sha256:${"2".repeat(64)}`;
const FIRST_REFERENCE = `registry.example.invalid/sylo-rust@${FIRST_IMAGE}`;
const file = (path: string, fill: string): { path: string; sha256: string } => ({ path, sha256: fill.repeat(64) });
const SIGNED = JSON.stringify({ files: [file("/", "a"), file("/page.js", "b"), file("/old.wasm", "c")] });
const BUILT = JSON.stringify({ files: [file("/", "a"), file("/page.js", "d"), file("/new.wasm", "e")] });
const RELEASES = "apps/keys/releases/production";
// What a terminal is to the script: python's pty gives it one, and hands on what the test types.
const WITH_TERMINAL = "import os, pty, sys\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))";

interface Run {
  readonly status: number | null;
  readonly output: string;
}

let dir: string;
let repo: string;
let environment: Record<string, string>;

function git(...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: environment }).trim();
}

function put(path: string, text: string, mode = 0o644): void {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), text);
  chmodSync(join(repo, path), mode);
}

function commitAll(message: string): string {
  git("add", "--all");
  git("commit", "--quiet", "-m", message);
  return git("rev-parse", "HEAD");
}

const pinImage = (digest: string): void => put("tools/ci/module-image.json", `${JSON.stringify({ image: { digest: `${digest}` } }, null, 2)}\n`);

/** The signing machine's own record of the image it last signed production in, in the test's HOME. */
const recordFile = (): string => join(dir, "home", ".config", "sylo-app", "keys-release", "production.image");
const recorded = (): string | undefined => (existsSync(recordFile()) ? readFileSync(recordFile(), "utf8") : undefined);
function record(text: string): void {
  mkdirSync(dirname(recordFile()), { recursive: true });
  writeFileSync(recordFile(), text);
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sylo-keys-sign-release-")));
  repo = join(dir, "repo");
  for (const folder of ["bin", "home", "tmp", "repo"]) {
    mkdirSync(join(dir, folder));
  }
  writeFileSync(join(dir, "gitconfig"), "[user]\n\tname = A Signer\n\temail = signer@example.com\n[core]\n\tautocrlf = false\n");
  for (const [name, text] of [
    ["node", NODE],
    ["pnpm", PNPM],
  ] as const) {
    writeFileSync(join(dir, "bin", name), text);
    chmodSync(join(dir, "bin", name), 0o755);
  }
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  // Neither CI's own marks (the test may run there) nor a git setting of the machine's reaches the script.
  const inherited = Object.entries(process.env).filter(([name, value]) => value !== undefined && !/^(?:CI$|GITHUB_|GIT_|HOME$|TMPDIR$)/i.test(name));
  environment = {
    ...(Object.fromEntries(inherited) as Record<string, string>),
    [pathKey]: `${join(dir, "bin")}${delimiter}${process.env[pathKey] ?? ""}`,
    HOME: join(dir, "home"),
    TMPDIR: join(dir, "tmp"),
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    STAND_IN_LOG: join(dir, "calls.log"),
    MODULE_SHA,
    BUILT_RELEASE: BUILT,
    VERIFY_RESULTS: "0",
  };
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", join(dir, "origin.git")], { env: environment });
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", repo], { env: environment });
  put(".gitignore", "dist/\n");
  mkdirSync(join(repo, "apps/keys"), { recursive: true });
  copyFileSync(SCRIPT, join(repo, "apps/keys/sign-release.sh"));
  chmodSync(join(repo, "apps/keys/sign-release.sh"), 0o755);
  put("tools/ci/module.sh", MODULE_SH, 0o755);
  pinImage(FIRST_IMAGE);
  put(`${RELEASES}/manifest.json`, `${SIGNED}\n`);
  put(`${RELEASES}/manifest.sig`, '{"generation":1,"signature":"00"}\n');
  commitAll("The first signed release");
  git("remote", "add", "origin", join(dir, "origin.git"));
  git("push", "--quiet", "origin", "main");
  record(`${FIRST_REFERENCE}\n`);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Runs the script from the test's repository. `typed` gives it a terminal and types that line; without it stdin is no terminal. */
function sign(args: readonly string[], settings: Readonly<Record<string, string>> = {}, typed?: string): Run {
  if (BASH === undefined) {
    throw new Error("no bash to run sign-release.sh with");
  }
  const script = join(repo, "apps/keys/sign-release.sh").replaceAll("\\", "/");
  const command = typed === undefined ? [BASH, script, ...args] : ["python3", "-I", "-c", WITH_TERMINAL, BASH, script, ...args];
  const [program = "", ...rest] = command;
  const result = spawnSync(program, rest, { encoding: "utf8", cwd: dir, env: { ...environment, ...settings }, input: typed ?? "" });
  return { status: result.status, output: `${result.stdout}${result.stderr}`.replaceAll("\r\n", "\n") };
}

function calls(): string[] {
  const log = join(dir, "calls.log");
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
}

/** The checkout is where it started, as it started: on main, clean, with no branch of a release and nothing pushed. */
function expectUntouched(): void {
  expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");
  expect(git("status", "--porcelain")).toBe("");
  expect(git("branch", "--list", "keys-release/*")).toBe("");
  expect(git("ls-remote", "--heads", "origin")).toMatch(/^[0-9a-f]{40}\trefs\/heads\/main$/);
}

// The image's digest is read with python3, as tools/ci/module.sh reads its pin; a Windows machine may have none Git's bash can run.
function needsPython(skip: TestContext["skip"]): void {
  const found = BASH !== undefined && spawnSync(BASH, ["-c", "python3 -I -c ''"], { env: environment }).status === 0;
  skip(process.platform === "win32" && !found, "no python3 that Git for Windows' bash can run");
}

// Python's pty is what stands in for the signer's terminal, and Windows has none.
function needsTerminal(skip: TestContext["skip"]): void {
  skip(process.platform === "win32", "Windows has no pty for python to hand the script as its terminal");
}

describe("apps/keys/sign-release.sh", () => {
  it("refuses in CI, before it looks at the checkout", () => {
    for (const mark of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
      const result = sign(["--env", "production"], mark);
      expect(result.output).toContain("error: signing never runs in CI");
      expect(result.status).toBe(2);
    }
    expect(calls()).toEqual([]);
    expectUntouched();
  });

  it("refuses an environment it doesn't sign, a staging build with no backend and a production build with one", () => {
    for (const [args, message] of [
      [[], "--env production|staging"],
      [["--env", "preview"], "--env production|staging"],
      [["--env", "staging"], "staging takes --api"],
      [["--env", "production", "--api", "https://api.example.com"], "production takes no --api"],
      [["--env", "production", "--push"], "no option named --push"],
      [["--check", "--env", "production", "--key", "release.key"], "--check signs nothing"],
      // A commit is named by its hex id: an option-like value is no value, and a name could be a tag's.
      [["--env", "production", "--commit", "-x"], "--commit takes a value"],
      [["--env", "production", "--commit", "--image-reviewed"], "--commit takes a value"],
      [["--env", "production", "--commit", "origin/main"], "--commit takes a commit's hex id"],
      [["--env", "production", "--commit", "HEAD"], "--commit takes a commit's hex id"],
    ] as const) {
      const result = sign(args);
      expect(result.output).toContain(`error: ${message}`);
      expect(result.status).toBe(2);
    }
    expect(calls()).toEqual([]);
  });

  it("refuses a checkout with changes or untracked files", () => {
    writeFileSync(join(repo, "notes.txt"), "left here\n");
    const untracked = sign(["--env", "production"]);
    expect(untracked.output).toContain("error: the checkout has changes or untracked files");
    expect(untracked.status).toBe(2);
    rmSync(join(repo, "notes.txt"));
    writeFileSync(join(repo, ".gitignore"), "dist/\nmore/\n");
    expect(sign(["--env", "production"]).status).toBe(2);
    expect(calls()).toEqual([]);
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  it("refuses a commit that is on neither origin/main nor origin/production", () => {
    put("README.md", "not merged\n");
    const local = commitAll("A local commit");
    const result = sign(["--env", "production", "--commit", local]);
    expect(result.output).toContain(`error: ${local} is on neither origin/main nor origin/production`);
    expect(result.status).toBe(2);
    expect(calls()).toEqual([]);
  });

  it("takes origin/main as the branch, whatever a tag of that name says", () => {
    const first = git("rev-parse", "HEAD");
    put("README.md", "merged later\n");
    const second = commitAll("A later commit");
    git("push", "--quiet", "origin", "main");
    git("tag", "origin/main", first);
    const result = sign(["--check", "--env", "production"]);
    expect(result.output).toContain(`sign-release: production, commit ${second}\n`);
    expect(result.status).toBe(0);
    // And a commit only that tag reaches is not one of the branch's.
    git("checkout", "--quiet", "--detach", first);
    put("README.md", "never merged\n");
    const aside = commitAll("A commit of no branch");
    git("tag", "--force", "origin/main", aside);
    git("checkout", "--quiet", "main");
    const refused = sign(["--check", "--env", "production", "--commit", aside]);
    expect(refused.output).toContain(`error: ${aside} is on neither origin/main nor origin/production`);
    expect(refused.status).toBe(2);
  });

  it("refuses an image that is not the one this machine last signed in, unless it was reviewed, whatever the repository's history says", ({ skip }) => {
    needsPython(skip);
    // One commit moves the pin and touches the last signature, so the history's own account of the last image is the new one.
    pinImage(NEXT_IMAGE);
    put(`${RELEASES}/manifest.sig`, '{"generation":1,"signature":"00"}\n\n');
    commitAll("Another toolchain image");
    git("push", "--quiet", "origin", "main");
    const refused = sign(["--env", "production"]);
    expect(refused.output).toContain(`this machine last signed a production release in ${FIRST_REFERENCE}, and this commit pins another image.`);
    expect(refused.output).toContain("error: another image is another compiler");
    expect(refused.output).not.toContain("history suggests");
    expect(refused.status).toBe(2);
    // Nothing was built in it: the look comes before the build.
    expect(calls()).toEqual(["pnpm install --frozen-lockfile", "module.sh reference"]);
    expectUntouched();
    rmSync(join(dir, "calls.log"));
    const reviewed = sign(["--env", "production", "--image-reviewed"]);
    expect(reviewed.output).toContain("going on, as --image-reviewed says the image was checked");
    expect(reviewed.status).toBe(0);
    expect(calls()).toContainEqual(expect.stringMatching(/^module\.sh build /));
    // Nothing was signed, so the record still names the image this machine last signed in.
    expect(recorded()).toBe(`${FIRST_REFERENCE}\n`);
  });

  it("refuses on a machine with no record of an image, unless it was reviewed, and gives the history's word as a hint alone", ({ skip }) => {
    needsPython(skip);
    rmSync(recordFile());
    const refused = sign(["--env", "production"]);
    expect(refused.output).toContain("this machine has no record of the image a production release was signed in");
    expect(refused.output).toContain(
      `a hint only: the repository's history suggests the last signed production release was built in ${FIRST_IMAGE}, which is not proof.`,
    );
    expect(refused.output).toContain("error: another image is another compiler");
    expect(refused.status).toBe(2);
    expect(calls()).toEqual(["pnpm install --frozen-lockfile", "module.sh reference"]);
    // Neither a refused run, a reviewed one that signed nothing, nor a check writes the record.
    expect(sign(["--env", "production", "--image-reviewed"]).status).toBe(0);
    rmSync(`${join(dir, "calls.log")}.verifies`);
    const checked = sign(["--check", "--env", "production"]);
    expect(checked.output).toContain("A check signs nothing, so it goes on; signing will ask for --image-reviewed.");
    expect(checked.status).toBe(0);
    expect(readdirSync(dirname(recordFile()))).toEqual([]);
    expectUntouched();
  });

  it("refuses a record that is not one image, reviewed or not, and never prints what it holds", () => {
    for (const text of ["", "\n", "$(touch owned)@sha256:nope\n", `${FIRST_REFERENCE}\n${FIRST_REFERENCE}\n`, `${FIRST_REFERENCE} extra\n`]) {
      record(text);
      const result = sign(["--env", "production", "--image-reviewed"]);
      expect(result.output).toContain("production.image is not a record of an image (one line, <repository>@sha256:<digest>)");
      expect(result.output).not.toMatch(/touch owned|extra/);
      expect(result.status).toBe(2);
      expect(recorded()).toBe(text);
    }
    expect(calls().filter((call) => call.startsWith("module.sh build"))).toEqual([]);
    expectUntouched();
  });

  it("signs nothing and exits 0 when the committed signature already covers the commit's build", ({ skip }) => {
    needsPython(skip);
    const result = sign(["--env", "production"]);
    expect(result.output).toContain(`no new signature is needed: the release committed under ${RELEASES} is this commit's build. Nothing was signed.`);
    expect(result.status).toBe(0);
    const [install, reference, build = "", page, verify, ...more] = calls();
    const [, work = ""] = build.match(/^module\.sh build (.+)\/module --key-page$/) ?? [];
    expect([install, reference]).toEqual(["pnpm install --frozen-lockfile", "module.sh reference"]);
    expect(work).not.toBe("");
    expect(page).toBe(`node apps/keys/build.mjs --env production --wasm ${work}/module/sylo_crypto_key_page.wasm`);
    expect(verify).toMatch(/^node apps\/keys\/src\/release\/cli\.ts verify --env production --dist \S+\/apps\/keys\/dist$/);
    expect(more).toEqual([]);
    expectUntouched();
  });

  it("builds a staging page with the backend it is given", ({ skip }) => {
    needsPython(skip);
    // Staging has no signed release here, so there is no image to compare with and nothing to verify first: a check says one is needed.
    const result = sign(["--check", "--env", "staging", "--api", "https://api.example.com"]);
    expect(result.output).toContain("this machine has no record of the image a staging release was signed in");
    expect(result.output).toContain("the last signed staging release was built in no pinned image, which is not proof.");
    expect(result.status).toBe(1);
    expect(calls()).toContainEqual(expect.stringMatching(/^node apps\/keys\/build\.mjs --env staging --api https:\/\/api\.example\.com --wasm \S+$/));
    expect(calls().filter((call) => /cli\.ts/.test(call))).toEqual([]);
    expectUntouched();
  });

  it("with --check says whether a signature is needed and what differs, with no terminal and no key: 0 when none is, 1 when one is", ({ skip }) => {
    needsPython(skip);
    const covered = sign(["--check", "--env", "production"]);
    expect(covered.output).toContain("no new signature is needed");
    expect(covered.status).toBe(0);
    rmSync(join(dir, "calls.log"));
    rmSync(`${join(dir, "calls.log")}.verifies`);
    const needed = sign(["--check", "--env", "production"], { VERIFY_RESULTS: "2" });
    expect(needed.status).toBe(1);
    expect(needed.output).toContain("a new production signature is needed before this commit's key page can be deployed");
    expect(needed.output).toContain(`  same    /\n          signed ${"a".repeat(64)}\n          built  ${"a".repeat(64)}\n`);
    expect(needed.output).toContain(`  CHANGED /page.js\n          signed ${"b".repeat(64)}\n          built  ${"d".repeat(64)}\n`);
    expect(needed.output).toContain(`  NEW     /new.wasm\n          signed (not in the signed release)\n          built  ${"e".repeat(64)}\n`);
    expect(needed.output).toContain(`  GONE    /old.wasm\n          signed ${"c".repeat(64)}\n          built  (not in this build)\n`);
    expect(needed.output).toContain(
      `  module  sha256 ${MODULE_SHA}\n  commit ${git("rev-parse", "HEAD")}, image registry.example.invalid/sylo-rust@${FIRST_IMAGE}\n`,
    );
    expect(needed.output).not.toMatch(/type the first 9|\.key\b/);
    expect(calls().filter((call) => /cli\.ts sign|\.key\b|keys-release/.test(call))).toEqual([]);
    // It read the record and wrote nothing beside it.
    expect(readdirSync(dirname(recordFile()))).toEqual(["production.image"]);
    expect(recorded()).toBe(`${FIRST_REFERENCE}\n`);
    expectUntouched();
  });

  it("refuses to sign with nobody at a terminal", ({ skip }) => {
    needsPython(skip);
    const result = sign(["--env", "production"], { VERIFY_RESULTS: "2" });
    expect(result.output).toContain("  CHANGED /page.js\n");
    expect(result.output).toContain("error: nobody is at a terminal to confirm: nothing was signed");
    expect(result.status).toBe(2);
    expect(calls().filter((call) => call.includes("cli.ts sign"))).toEqual([]);
    expectUntouched();
  });

  it("refuses to sign unless the person types the commit's first 9 characters", ({ skip }) => {
    needsTerminal(skip);
    for (const typed of ["yes\n", "\n", `${git("rev-parse", "HEAD").slice(0, 8)}\n`]) {
      const result = sign(["--env", "production"], { VERIFY_RESULTS: "2" }, typed);
      expect(result.output).toContain("To sign this build, type the first 9 characters of the commit");
      expect(result.output).toContain("nothing was signed");
      expect(result.status).toBe(2);
    }
    expect(calls().filter((call) => call.includes("cli.ts sign"))).toEqual([]);
    expectUntouched();
  });

  it("signs what the person confirmed, checks it, and leaves the two files as one commit on a new branch, pushing nothing", ({ skip }) => {
    needsTerminal(skip);
    const commit = git("rev-parse", "HEAD");
    const short = commit.slice(0, 9);
    const other = join(dir, "tmp", "ci-artifact");
    mkdirSync(other);
    // The first signature from this machine: no record yet, so the image was reviewed by hand, and the record is made once it is signed.
    rmSync(join(dir, "home", ".config"), { recursive: true });
    const result = sign(["--env", "production", "--same-as", other, "--image-reviewed"], { VERIFY_RESULTS: "2 0" }, `${short}\n`);
    expect(result.output).toContain(`Signed. The release is one commit on the branch keys-release/production-${short}; nothing was pushed.`);
    expect(result.status).toBe(0);
    const [install, reference, build = "", page, before, signing, after, ...more] = calls();
    const [, work = ""] = build.match(/^module\.sh build (.+)\/module --key-page$/) ?? [];
    const dist = `${repo}/apps/keys/dist`;
    const key = `${join(dir, "home")}/.config/sylo-app/keys-release/production-1.key`;
    expect([install, reference]).toEqual(["pnpm install --frozen-lockfile", "module.sh reference"]);
    expect(page).toBe(`node apps/keys/build.mjs --env production --wasm ${work}/module/sylo_crypto_key_page.wasm`);
    expect(before).toBe(`node apps/keys/src/release/cli.ts verify --env production --dist ${dist}`);
    expect(signing).toBe(`node apps/keys/src/release/cli.ts sign --env production --dist ${dist} --key ${key} --same-as ${other}`);
    expect(after).toBe(before);
    expect(more).toEqual([]);
    // The key is a path handed on: its folder holds the script's record of the image, readable by its owner alone, and nothing else.
    expect(readdirSync(dirname(recordFile()))).toEqual(["production.image"]);
    expect(recorded()).toBe(`${FIRST_REFERENCE}\n`);
    expect(statSync(recordFile()).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(recordFile())).mode & 0o077).toBe(0);
    // Its temp folder is gone, and the checkout is back where the person was.
    expect(existsSync(work)).toBe(false);
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git("status", "--porcelain")).toBe("");
    const branch = `keys-release/production-${short}`;
    expect(git("rev-parse", `${branch}^`)).toBe(commit);
    expect(git("diff", "--name-only", commit, branch).split("\n")).toEqual([`${RELEASES}/manifest.json`, `${RELEASES}/manifest.sig`]);
    expect(git("show", `${branch}:${RELEASES}/manifest.json`)).toBe("new manifest");
    expect(git("show", `${branch}:${RELEASES}/manifest.sig`)).toBe("new signature");
    const manifest = createHash("sha256").update("new manifest\n").digest("hex");
    const line = `commit ${commit}, image registry.example.invalid/sylo-rust@${FIRST_IMAGE}`;
    expect(git("log", "-1", "--format=%B", branch)).toBe(
      [
        `Key page: the signed production release of ${short}`,
        "",
        `manifest.json and manifest.sig for production, signed offline from the page built at ${commit}.`,
        `module sha256 ${MODULE_SHA}`,
        line,
        `manifest sha256 ${manifest}`,
      ].join("\n"),
    );
    for (const next of [`  git push origin ${branch}`, `  module sha256 ${MODULE_SHA}`, `  ${line}`, `  manifest sha256 ${manifest}`]) {
      expect(result.output).toContain(`${next}\n`);
    }
    expect(git("ls-remote", "--heads", "origin")).toMatch(/^[0-9a-f]{40}\trefs\/heads\/main$/);
    // The same commit is not signed twice from this machine without a word.
    const again = sign(["--env", "production"], { VERIFY_RESULTS: "2 0" }, `${short}\n`);
    expect(again.output).toContain(`error: the branch ${branch} exists already`);
    expect(again.status).toBe(2);
  });

  it("leaves no branch and no signed file behind when sign refuses, and returns to where the person was", ({ skip }) => {
    needsTerminal(skip);
    const short = git("rev-parse", "HEAD").slice(0, 9);
    rmSync(recordFile());
    const result = sign(["--env", "production", "--image-reviewed"], { VERIFY_RESULTS: "2", SIGN_STATUS: "2" }, `${short}\n`);
    expect(result.output).toContain("error: sign refused; nothing was committed");
    expect(result.status).toBe(2);
    // A run that signed nothing vouches for no image.
    expect(recorded()).toBeUndefined();
    expectUntouched();
  });
});
