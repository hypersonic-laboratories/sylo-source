import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLA_VERSION, formatSigners, readSigners, SIGNERS_FILE, type Signer } from "./agreement.ts";
import { main as importMain } from "./import.ts";
import { addressesFor, main, parseOptions, USAGE } from "./signer.ts";
import { copyGitEnv } from "./source-git.ts";

// An agreement recorded from a pull request of the copy's repository (signer.ts), against repositories this test makes as the import's test makes
// its own: a local "public" repository with a `refs/pull/<n>/head` for each case, so nothing here reaches a network.
const ESC = String.fromCharCode(0x1b);
const BACKSLASH = String.fromCharCode(0x5c);
// U+212A, the Kelvin sign: no K, though a full case fold makes a k of it.
const KELVIN = String.fromCharCode(0x212a);
const GIT_ENV = copyGitEnv(process.env);

function git(cwd: string, args: readonly string[], env: Record<string, string> = {}, input?: string): string {
  // biome-ignore lint/security/noSecrets: a git setting, which only looks random to the check.
  const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.protectNTFS=false"];
  return execFileSync("git", [...config, ...args], { cwd, env: { ...GIT_ENV, ...env }, encoding: "utf8", input, stdio: "pipe" }).trim();
}

interface Who {
  readonly name: string;
  readonly email: string;
}

const ONE: Who = { name: "Contributor One", email: "one@example.com" };
const TWO: Who = { name: "Contributor Two", email: "Two@Example.com" };
const HERE: Who = { name: "Someone Here", email: "someone@example.com" };

function commit(cwd: string, files: Readonly<Record<string, string>>, message: string, who: Who): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  }
  git(cwd, ["add", "--all"]);
  const author = { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email };
  git(cwd, ["commit", "--quiet", "--allow-empty", "--no-verify", "--cleanup=verbatim", "--file=-"], author, message);
  return git(cwd, ["rev-parse", "HEAD"]);
}

/** A pull request on the public repository: a commit for each author from `from`, its head at `refs/pull/<n>/head`. */
function pullRequest(cwd: string, pr: number, from: string | undefined, authors: readonly Who[]): void {
  git(cwd, from === undefined ? ["switch", "--quiet", "--orphan", `pr-${pr}`] : ["switch", "--quiet", "--force", "-C", `pr-${pr}`, from]);
  authors.forEach((who, at) => {
    commit(cwd, { [`packages/x/pr-${pr}.txt`]: `step ${at + 1}\n` }, `Step ${at + 1} of ${pr}\n`, who);
  });
  git(cwd, ["update-ref", `refs/pull/${pr}/head`, "HEAD"]);
  git(cwd, ["switch", "--quiet", "--force", "main"]);
}

let root: string;
let template: string;
let url: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "sylo-signer-"));
  // This repository: one commit the copy was written from, dev at it, and a record nobody is in yet.
  template = join(root, "private");
  mkdirSync(template);
  git(template, ["init", "--quiet", "--initial-branch=work"]);
  const origin = commit(template, { "packages/x/a.txt": "here\n", [SIGNERS_FILE]: formatSigners([]) }, "A subject of this repository", HERE);
  git(template, ["update-ref", "refs/remotes/origin/dev", origin]);
  const pub = join(root, "public");
  mkdirSync(pub);
  git(pub, ["init", "--quiet", "--initial-branch=main"]);
  const copy = commit(pub, { "packages/x/a.txt": "here\n" }, `Sylo, as of 2026-11-02\n\nGitOrigin-RevId: ${origin}\n`, {
    name: "Sylo",
    email: "noreply@sylo.im",
  });
  pullRequest(pub, 1, copy, [ONE]);
  pullRequest(pub, 2, copy, [ONE, TWO, { name: "One Again", email: "ONE@example.com" }]);
  pullRequest(pub, 3, copy, [{ name: "Contributor One", email: "one@elsewhere.example.com" }]);
  pullRequest(pub, 4, copy, []);
  pullRequest(pub, 5, undefined, [ONE]);
  pullRequest(pub, 6, copy, [{ name: "Contributor One", email: "not-an-address" }]);
  pullRequest(pub, 7, copy, [{ name: "Kim", email: `${KELVIN}im@example.com` }]);
  url = pathToFileURL(pub).href;
}, 60_000);

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

describe("the options and the addresses", () => {
  it("takes a pull request, a remote and a login once each and any number of addresses, and answers anything else with the usage", () => {
    expect(parseOptions(["--pr", "7", "--remote", "file:///r", "--login", "one"])).toEqual({ pr: "7", remote: "file:///r", login: "one", addresses: [] });
    expect(parseOptions(["--login=one", "--address", "a@example.com", "--pr=7", "--remote=r", "--address=b@example.com"])).toEqual({
      pr: "7",
      remote: "r",
      login: "one",
      addresses: ["a@example.com", "b@example.com"],
    });
    for (const argv of [
      [],
      ["--pr", "7", "--remote", "r"],
      ["--pr", "7", "--login", "one"],
      ["--remote", "r", "--login", "one"],
      ["--pr", "7", "--remote", "r", "--login", ""],
      ["--pr", "7", "--remote", "r", "--login", "one", "--login", "two"],
      ["--pr", "7", "--remote", "r", "--login", "one", "--address", ""],
      ["--pr", "7", "--remote", "r", "--login", "one", "--address"],
      ["--pr", "7", "--remote", "r", "--login", "one", "--force"],
      ["--pr", "7", "--remote", "r", "--login", "one", "--version", "2"],
      ["7", "r", "one"],
    ]) {
      expect(parseOptions(argv), JSON.stringify(argv)).toBe(USAGE);
    }
  });

  it("records a pull request's one author address, in lowercase, and only the named ones of several", () => {
    const commits = [{ email: "one@example.com" }, { email: "Two@Example.com" }, { email: "ONE@example.com" }];
    expect(addressesFor([{ email: "One@Example.com" }], [])).toEqual(["one@example.com"]);
    expect(addressesFor([{ email: "one@example.com" }, { email: "ONE@example.com" }], [])).toEqual(["one@example.com"]);
    expect(addressesFor(commits, ["TWO@example.com"])).toEqual(["two@example.com"]);
    expect(addressesFor(commits, ["two@example.com", "one@example.com", "Two@Example.com"])).toEqual(["two@example.com", "one@example.com"]);
    expect(addressesFor([{ email: "one@example.com" }], ["one@example.com"])).toEqual(["one@example.com"]);
  });

  it("takes an address that only looks like another for a different one: a look-alike wrote none of the other's commits, nor the other its own", () => {
    const lookalike = `${KELVIN}im@example.com`;
    expect(addressesFor([{ email: lookalike }], [])).toEqual([lookalike]);
    expect(addressesFor([{ email: `${KELVIN}IM@Example.com` }], [`${KELVIN}im@EXAMPLE.com`])).toEqual([lookalike]);
    expect(addressesFor([{ email: lookalike }], ["kim@example.com"])).toBe(
      `--address: "kim@example.com" wrote none of the pull request's commits, whose authors are "${lookalike}"`,
    );
    expect(addressesFor([{ email: "kim@example.com" }], [lookalike])).toMatch(/^--address: .* wrote none of the pull request's commits/);
    expect(addressesFor([{ email: "kim@example.com" }], ["kim@example.com."])).toMatch(/^--address: "kim@example\.com\." wrote none/);
    // Two addresses, not one written twice: the command asks which is this login's.
    expect(addressesFor([{ email: "kim@example.com" }, { email: lookalike }], [])).toMatch(/have 2 author addresses/);
  });

  it("refuses to guess among several author addresses, an address that wrote none of the commits, and one the record can't hold", () => {
    const commits = [{ email: "one@example.com" }, { email: "Two@Example.com" }];
    expect((addressesFor(commits, []) as string).split("\n")).toEqual([
      "the pull request's commits have 2 author addresses, so say which are this login's with --address, once for each:",
      '"one@example.com"',
      '"two@example.com"',
      "another author agrees for themselves, in a comment on the pull request, and is recorded under their own login",
    ]);
    expect(addressesFor(commits, ["three@example.com", "one@example.com"])).toBe(
      '--address: "three@example.com" wrote none of the pull request\'s commits, whose authors are "one@example.com", "two@example.com"',
    );
    expect(addressesFor([], [])).toMatch(/has no commit of its own on top of the public main/);
    expect(addressesFor([{ email: "not-an-address" }], [])).toBe('"not-an-address" is no address shaped name@domain on one line, so the record can\'t hold it');
    expect(addressesFor([{ email: `eve@example.com${ESC}` }], [])).toBe(
      `"eve@example.com${BACKSLASH}u001b" is no address shaped name@domain on one line, so the record can't hold it`,
    );
  });
});

describe("recording an agreement from a local copy's repository", () => {
  let dir: string;
  let out: string[];
  let errors: string[];
  let made = 0;

  // The gate's GITHUB_ACTIONS would refuse every run here: a test names what it runs under. The machine's git config is not this test's either.
  const cleared = { GITHUB_ACTIONS: undefined, GITHUB_REF: undefined, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const day = new Date("2026-12-17T23:59:59Z");
  const record = (args: readonly string[], env: Record<string, string | undefined> = {}, now: Date = day): number =>
    main(["--remote", url, ...args], { ...process.env, ...cleared, ...env }, dir, now);
  const file = (): string => readFileSync(join(dir, SIGNERS_FILE), "utf8");
  const entry = (login: string, addresses: readonly string[], from: number, on = "2026-12-17"): Signer => ({
    login,
    addresses,
    version: CLA_VERSION,
    pullRequest: from,
    day: on,
  });
  // What a run may leave behind: the record's file changed in the work tree, and nothing else of the checkout or the repository.
  const left = () => ({
    head: git(dir, ["rev-parse", "HEAD"]),
    branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    status: git(dir, ["status", "--porcelain", "--untracked-files=all"]),
    refs: git(dir, ["for-each-ref", "--format=%(refname)"]),
  });

  beforeEach(() => {
    made += 1;
    dir = join(root, `case-${made}`);
    cpSync(template, dir, { recursive: true });
    out = [];
    errors = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      out.push(String(line));
    });
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(String(line));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes the login's entry with the pull request's one author address, changes nothing else, commits nothing and says what is next", () => {
    const before = left();
    // None of the caller's repository or author variables steer its git.
    expect(record(["--pr", "1", "--login", "contributor-one"], { GIT_DIR: join(root, "public", ".git"), GIT_AUTHOR_NAME: "Runner Person" })).toBe(0);
    expect(errors).toEqual([]);
    const one = entry("contributor-one", ["one@example.com"], 1);
    expect(file()).toBe(formatSigners([one]));
    expect(left()).toEqual({ ...before, status: `M ${SIGNERS_FILE}` });
    expect(out.join("\n").split("\n")).toEqual([
      `oss-signer: contributor-one's agreement to version ${CLA_VERSION} of the contributor agreement is recorded from public#1; ${SIGNERS_FILE} now holds:`,
      ...formatSigners([one])
        .trimEnd()
        .split("\n")
        .map((line) => `  ${line}`),
      "oss-signer: nothing else was changed and nothing is committed",
      "oss-signer: next: commit it on a branch and open the usual pull request into dev; an import run from a checkout holding that commit takes their commits",
    ]);
  });

  it("changes nothing when run again, on another day", () => {
    expect(record(["--pr", "1", "--login", "contributor-one"])).toBe(0);
    const written = file();
    const after = left();
    out.length = 0;
    expect(record(["--pr", "1", "--login", "Contributor-One"], {}, new Date("2027-01-05T10:00:00Z"))).toBe(0);
    expect(file()).toBe(written);
    expect(left()).toEqual(after);
    expect(out[0]).toMatch(/^oss-signer: tools\/src\/oss\/internal\/signers\.json already holds this agreement, so nothing was written:\n {2}\[\n/);
    expect(out).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("refuses a pull request of several author addresses until --address says which are this login's, then records each author under their own", () => {
    expect(record(["--pr", "2", "--login", "contributor-one"])).toBe(1);
    expect(errors.join("\n").split("\n")).toEqual([
      "oss-signer refused: the pull request's commits have 2 author addresses, so say which are this login's with --address, once for each:",
      '  "one@example.com"',
      '  "two@example.com"',
      "  another author agrees for themselves, in a comment on the pull request, and is recorded under their own login",
    ]);
    expect(file()).toBe(formatSigners([]));
    errors.length = 0;
    expect(record(["--pr", "2", "--login", "contributor-two", "--address", "two@example.com"])).toBe(0);
    expect(record(["--pr", "2", "--login", "contributor-one", "--address", "One@example.com"])).toBe(0);
    expect(errors).toEqual([]);
    expect(readSigners(dir)).toEqual([entry("contributor-one", ["one@example.com"], 2), entry("contributor-two", ["two@example.com"], 2)]);
    // An address stays under one login, and one that wrote none of the commits is nobody's here.
    expect(record(["--pr", "2", "--login", "someone-else", "--address", "two@example.com"])).toBe(1);
    expect(record(["--pr", "2", "--login", "contributor-one", "--address", "three@example.com"])).toBe(1);
    expect(errors).toEqual([
      "oss-signer refused: two@example.com is already recorded under the login contributor-two",
      'oss-signer refused: --address: "three@example.com" wrote none of the pull request\'s commits, whose authors are "one@example.com", "two@example.com"',
    ]);
  });

  it("adds a later pull request's address to the person's entry, which keeps where and when they first agreed", () => {
    expect(record(["--pr", "1", "--login", "contributor-one"], {}, new Date("2026-12-01T00:00:00Z"))).toBe(0);
    expect(record(["--pr", "3", "--login", "Contributor-One"])).toBe(0);
    expect(file()).toBe(formatSigners([entry("contributor-one", ["one@elsewhere.example.com", "one@example.com"], 1, "2026-12-01")]));
    expect(errors).toEqual([]);
  });

  it("refuses a login, an address, a pull request or a remote it can't take, a CI runner and a record it can't read, all at once and before fetching", () => {
    writeFileSync(join(dir, SIGNERS_FILE), "{}\n");
    const args = ["--pr", "07", "--login", `eve${ESC}[2J`, "--address", "eve@example.com>", "--address", `x@example.com${ESC}`];
    expect(record(args, { GITHUB_ACTIONS: "true" })).toBe(1);
    const said = errors.join("\n");
    expect(said).toContain(
      "oss-signer refused: GITHUB_ACTIONS is set: an agreement is recorded by hand, by a maintainer who has seen it given, never on a CI runner",
    );
    expect(said).toContain(`--pr: "07" is not a pull request's number`);
    expect(said).toContain("a local repository, which a run on a CI runner never reads");
    expect(said).toContain(`--login: "eve${BACKSLASH}u001b[2J" is no GitHub login (letters, digits and single hyphens, at most 39 characters)`);
    expect(said).toContain('--address: "eve@example.com>" is no address shaped name@domain on one line');
    expect(said).toContain(`--address: "x@example.com${BACKSLASH}u001b" is no address shaped name@domain on one line`);
    expect(said).toContain(`${SIGNERS_FILE}: expected [{ "login": `);
    expect(said).not.toContain(ESC);
    expect(errors.every((line) => line.startsWith("oss-signer refused: "))).toBe(true);
    expect(file()).toBe("{}\n");
    expect(() => git(dir, ["cat-file", "-e", git(join(root, "public"), ["rev-parse", "refs/pull/1/head"])])).toThrow();
    writeFileSync(join(dir, SIGNERS_FILE), formatSigners([]));
    for (const login of ["-one", "one--two", "one_two", "x".repeat(40)]) {
      errors.length = 0;
      // Given with `=`, as a value starting with a hyphen is otherwise read as an option and answered with the usage.
      expect(record(["--pr", "1", `--login=${login}`]), login).toBe(1);
      expect(errors, login).toEqual([`oss-signer refused: --login: "${login}" is no GitHub login (letters, digits and single hyphens, at most 39 characters)`]);
    }
    errors.length = 0;
    expect(main(["--pr", "1", "--login", "contributor-one"], { ...process.env, ...cleared }, dir)).toBe(2);
    expect(errors).toEqual([USAGE]);
  });

  it("refuses a pull request it can't read the commits of or take an address from, leaving the record and the repository as they were", () => {
    const before = left();
    const cases: readonly [string, RegExp][] = [
      ["4", /^oss-signer refused: the pull request has no commit of its own on top of the public main, so no author address to record$/],
      ["5", /^oss-signer refused: the pull request's head [0-9a-f]{40} shares no history with the public repository's main/],
      ["6", /^oss-signer refused: "not-an-address" is no address shaped name@domain on one line, so the record can't hold it$/],
      ["99", /^oss-signer: git .* fetch .* failed \(exit \d+\)/],
    ];
    for (const [pr, refusal] of cases) {
      errors.length = 0;
      expect(record(["--pr", pr, "--login", "contributor-one"]), pr).toBe(1);
      expect(errors.join("\n"), pr).toMatch(refusal);
      expect(left(), pr).toEqual(before);
      expect(file(), pr).toBe(formatSigners([]));
    }
  });

  it("records an address that only looks like one on record as itself, written as its escape, and never under the ASCII spelling", () => {
    writeFileSync(join(dir, SIGNERS_FILE), formatSigners([entry("kim", ["kim@example.com"], 3)]));
    expect(record(["--pr", "7", "--login", "kim", "--address", "kim@example.com"])).toBe(1);
    expect(errors).toEqual([
      `oss-signer refused: --address: "kim@example.com" wrote none of the pull request's commits, whose authors are "${KELVIN}im@example.com"`,
    ]);
    errors.length = 0;
    expect(record(["--pr", "7", "--login", "someone-else"])).toBe(0);
    expect(errors).toEqual([]);
    expect(file()).toContain(`    "addresses": ["${BACKSLASH}u212aim@example.com"],`);
    expect(file()).not.toContain(KELVIN);
    expect(readSigners(dir)).toEqual([entry("kim", ["kim@example.com"], 3), entry("someone-else", [`${KELVIN}im@example.com`], 7)]);
  });

  it("makes the record's file where a checkout has none, and writes one an import then takes the person's pull request by", () => {
    rmSync(join(dir, SIGNERS_FILE));
    git(dir, ["commit", "--quiet", "--all", "--no-verify", "--message", "No record yet"]);
    const importIt = (): number =>
      importMain(["--remote", url, "--pr", "1"], { ...process.env, ...cleared, GIT_COMMITTER_NAME: "A Maintainer", GIT_COMMITTER_EMAIL: "m@example.com" }, dir);
    expect(importIt()).toBe(1);
    expect(errors.join("\n")).toContain('"Contributor One" <"one@example.com">: no record of an agreement');
    expect(errors.join("\n")).toContain("pnpm oss:signer --pr 1 --remote <the same> --login <their GitHub login>");
    expect(existsSync(join(dir, SIGNERS_FILE))).toBe(false);
    errors.length = 0;
    expect(record(["--pr", "1", "--login", "contributor-one"])).toBe(0);
    expect(file()).toBe(formatSigners([entry("contributor-one", ["one@example.com"], 1)]));
    git(dir, ["add", SIGNERS_FILE]);
    git(dir, ["commit", "--quiet", "--no-verify", "--message", "Record an agreement"]);
    expect(importIt()).toBe(0);
    expect(errors).toEqual([]);
    expect(git(dir, ["log", "-1", "--format=%an <%ae>"])).toBe("Contributor One <one@example.com>");
  });
});
