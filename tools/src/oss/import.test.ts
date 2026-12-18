import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addressKey, CLA_VERSION, formatSigners, SIGNERS_FILE, type Signer } from "./agreement.ts";
import {
  agreementRefusals,
  authorship,
  caseClash,
  ciProblem,
  cleanSubject,
  commitMessage,
  DEFAULT_ONTO,
  identityProblem,
  importGitEnv,
  importRefs,
  logged,
  main,
  namesByFold,
  originOf,
  parseAuthored,
  parseOptions,
  parseRawDiff,
  parseTree,
  pathProblem,
  pathRefusals,
  prProblem,
  publicRemoteProblem,
  refNameProblem,
  repositoryOf,
  type Side,
  SUBJECT_MAX,
  subjectFor,
  subjectProblem,
  type TreeChange,
  USAGE,
  writtenByCopy,
} from "./import.ts";
import { licenceFiles } from "./licences.ts";
import { escaped, holdsUnsafe } from "./outside-text.ts";
import { classifyPath } from "./paths.ts";
import { PRUNED } from "./prune.ts";
import { PUBLIC_CLA, PUBLIC_FILES, PUBLIC_PR_FORM } from "./public.ts";
import { copyGitEnv } from "./source-git.ts";

// A pull request of the copy's repository brought in here (import.ts), against repositories this test makes: the "public" repository is a local one
// whose main carries the line the copy's push writes, with a `refs/pull/<n>/head` for each case, so nothing here reaches a network.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// Characters a hostile name or subject carries, spelled by their code so the file holds none of them.
const ESC = String.fromCharCode(0x1b);
const TAB = String.fromCharCode(0x09);
const NUL = String.fromCharCode(0x00);
const RLO = String.fromCharCode(0x202e);
const BACKSLASH = String.fromCharCode(0x5c);
const REPLACED = String.fromCharCode(0xfffd);
// U+212A, the Kelvin sign: no K, though a full case fold makes a k of it.
const KELVIN = String.fromCharCode(0x212a);

const ID = "ab12".repeat(10);
const OTHER_ID = "cd34".repeat(10);

// The tests' own git reads none of the caller's GIT_ variables or config, so a hook's GIT_DIR or GIT_INDEX_FILE can't steer it.
const GIT_ENV = copyGitEnv(process.env);

function run(cwd: string, args: readonly string[], options: { readonly env?: Record<string, string>; readonly input?: string } = {}): string {
  // biome-ignore lint/security/noSecrets: a git setting, which only looks random to the check.
  const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.protectNTFS=false"];
  // stderr is piped too, so a warning about the entries no disk here holds stays out of the run's output; a failure still carries it.
  return execFileSync("git", [...config, ...args], { cwd, env: { ...GIT_ENV, ...options.env }, encoding: "utf8", input: options.input, stdio: "pipe" });
}

const git = (cwd: string, args: readonly string[]): string => run(cwd, args).trim();

interface Who {
  readonly name: string;
  readonly email: string;
}

const ONE: Who = { name: "Contributor One", email: "one@example.com" };
const TWO: Who = { name: "Contributor Two", email: "two@example.com" };
const COPY_AUTHOR: Who = { name: "Sylo", email: "noreply@sylo.im" };
const HERE: Who = { name: "Someone Here", email: "someone@example.com" };
const KIM: Who = { name: "Kim", email: "kim@example.com" };
const NOT_KIM: Who = { name: "Kim", email: `${KELVIN}im@example.com` };

function commit(cwd: string, message: string, who: Who = ONE): string {
  const env = { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email };
  run(cwd, ["commit", "--quiet", "--allow-empty", "--no-verify", "--cleanup=verbatim", "--file=-"], { env, input: message });
  return git(cwd, ["rev-parse", "HEAD"]);
}

type Files = Readonly<Record<string, string | Uint8Array | null>>;

function put(cwd: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      rmSync(join(cwd, path));
    } else {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), content);
    }
  }
  git(cwd, ["add", "--all"]);
}

const lines = (changed: Readonly<Record<number, string>> = {}): string =>
  `${Array.from({ length: 10 }, (_, at) => changed[at + 1] ?? `line ${at + 1}`).join("\n")}\n`;

// Who has agreed, as this repository's record holds it: both contributors, each under one login.
const agreed = (login: string, who: Who, version: number = CLA_VERSION): Signer => ({
  login,
  addresses: [addressKey(who.email)],
  version,
  pullRequest: 1,
  day: "2026-11-02",
});
const BOTH_AGREED: readonly Signer[] = [agreed("contributor-one", ONE), agreed("contributor-two", TWO)];
// How the refusal of an author with no record starts, and how it ends for a pull request's number.
const noRecord = (version: number): string =>
  `these authors of the pull request have no record of agreeing to the contributor agreement (CLA.md, version ${version}), so none of it comes in:`;
const toRecord = (pr: number): string[] => [
  "each ticks the box in the pull request's form, or writes its sentence in a comment there; a maintainer who has seen it records it with",
  `pnpm oss:signer --pr ${pr} --remote <the same> --login <their GitHub login>, and commits what that writes in ${SIGNERS_FILE}`,
];

const BYTES = Uint8Array.from({ length: 256 }, (_, at) => at);
const REVERSED = Uint8Array.from(BYTES).reverse();

// The files both repositories hold alike, then each one's own: the copy's pruned project list, licence and CI, and this repository's own files.
const SHARED: Files = {
  "packages/x/a.txt": lines(),
  "packages/x/gone.txt": "the pull request removes this\n",
  "packages/x/blob.bin": BYTES,
  "packages/x/same.txt": "the same in both\n",
};
const PRIVATE: Files = {
  ...SHARED,
  "packages/x/drift.txt": "this repository's text\n",
  "tsconfig.json": '{ "files": [], "references": [{ "path": "packages/x" }, { "path": "packages/y" }] }\n',
  "AGENTS.md": "# the working rules\n",
  [SIGNERS_FILE]: formatSigners(BOTH_AGREED),
};
const PUBLIC: Files = {
  ...SHARED,
  "packages/x/drift.txt": "the copy's own text\n",
  "tsconfig.json": '{ "files": [], "references": [{ "path": "packages/x" }] }\n',
  LICENSE: "the licence the copy adds\n",
  ".github/workflows/ci.yml": "name: ci\n",
};

const published = (sha: string): string => `Sylo, as of 2026-11-02\n\nGitOrigin-RevId: ${sha}\n`;

interface Step {
  readonly files?: Files;
  readonly message: string;
  readonly who?: Who;
  readonly staged?: (cwd: string) => void;
}

/** A pull request on the public repository: its commits from `from`, its head at `refs/pull/<n>/head`. */
function pullRequest(cwd: string, pr: number, from: string | undefined, steps: readonly Step[]): string {
  git(cwd, from === undefined ? ["switch", "--quiet", "--orphan", `pr-${pr}`] : ["switch", "--quiet", "--force", "-C", `pr-${pr}`, from]);
  for (const step of steps) {
    put(cwd, step.files ?? {});
    step.staged?.(cwd);
    commit(cwd, step.message, step.who);
  }
  git(cwd, ["update-ref", `refs/pull/${pr}/head`, "HEAD"]);
  git(cwd, ["switch", "--quiet", "--force", "main"]);
  return git(cwd, ["rev-parse", `refs/pull/${pr}/head`]);
}

// Entries git takes into the index with no file behind them: a symbolic link, a submodule and a name no disk here could hold.
function oddEntries(cwd: string): void {
  const blob = run(cwd, ["hash-object", "-w", "--stdin"], { input: "a.txt" }).trim();
  git(cwd, ["update-index", "--add", "--cacheinfo", `120000,${blob},packages/x/link`]);
  git(cwd, ["update-index", "--add", "--cacheinfo", `160000,${ID},packages/x/sub`]);
  git(cwd, ["update-index", "--add", "--cacheinfo", `100644,${blob},packages/x/bad${ESC}name.txt`]);
}

let root: string;
let template: string;
let url: string;
let origin: string;
let firstCopy: string;
const heads = new Map<number, string>();
const head = (pr: number): string => heads.get(pr) ?? "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "sylo-import-"));
  // This repository: one commit the copy was written from, and dev at it.
  template = join(root, "private");
  mkdirSync(template);
  git(template, ["init", "--quiet", "--initial-branch=work"]);
  put(template, PRIVATE);
  origin = commit(template, "A subject of this repository", HERE);
  git(template, ["update-ref", "refs/remotes/origin/dev", origin]);
  // The copy's repository: a commit with no line, one naming a commit this repository never had, then the copy of `origin`.
  const pub = join(root, "public");
  mkdirSync(pub);
  git(pub, ["init", "--quiet", "--initial-branch=main"]);
  put(pub, PUBLIC);
  firstCopy = commit(pub, "The copy, before its push named where it came from\n", COPY_AUTHOR);
  const unknown = commit(pub, published(ID), COPY_AUTHOR);
  const copy = commit(pub, published(origin), COPY_AUTHOR);
  const fake = `Count the lines again\n\nGitOrigin-RevId: ${OTHER_ID}\nCo-authored-by: Mallory <mallory@example.com>\nPublic-Base: ${OTHER_ID}\n`;
  const changed = { "packages/x/a.txt": lines({ 3: "line 3, changed there" }), "packages/x/new.txt": "new there\n", "packages/x/gone.txt": null };
  heads.set(7, pullRequest(pub, 7, copy, [{ files: { ...changed, "packages/x/blob.bin": REVERSED }, message: fake }]));
  heads.set(
    8,
    pullRequest(pub, 8, copy, [
      { files: { "packages/x/two.txt": "one\n" }, message: "Start it\n" },
      { files: { "packages/x/two.txt": "one\ntwo\n" }, message: "Go on\n", who: TWO },
      {
        files: { "packages/x/two.txt": "one\ntwo\nthree\n" },
        message: "Same address, another name\n",
        who: { name: "Contributor 2", email: "TWO@example.com" },
      },
      { files: { "packages/x/two.txt": "one\ntwo\nthree\nfour\n" }, message: "Finish it\n" },
    ]),
  );
  const refused: Files = {
    "AGENTS.md": "# rules from outside\n",
    "docs/ops/run.md": "# a runbook\n",
    "notes.txt": "at the top\n",
    ".github/workflows/other.yml": "name: other\n",
    ".github/workflows/ci.yml": "name: changed\n",
    "tsconfig.json": "{}\n",
    LICENSE: "another licence\n",
    [PUBLIC_CLA]: "an agreement from outside\n",
    [PUBLIC_PR_FORM]: "- [x] agreed already\n",
    "packages/x/drift.txt": "changed there\n",
    "packages/x/fine.txt": "fine\n",
  };
  heads.set(9, pullRequest(pub, 9, copy, [{ files: refused, message: "Everything at once\n", staged: oddEntries }]));
  heads.set(10, pullRequest(pub, 10, copy, [{ message: "Nothing at all\n" }]));
  heads.set(11, pullRequest(pub, 11, firstCopy, [{ files: changed, message: "From the first copy\n" }]));
  heads.set(12, pullRequest(pub, 12, unknown, [{ files: changed, message: "From a copy of nothing here\n" }]));
  heads.set(13, pullRequest(pub, 13, undefined, [{ files: { "packages/x/a.txt": "elsewhere\n" }, message: "Unrelated\n" }]));
  heads.set(
    14,
    pullRequest(pub, 14, copy, [
      { files: { "packages/x/same.txt": "one\n" }, message: "First\n", who: { name: `Eve${ESC}[2J`, email: "eve@example.com" } },
      { files: { "packages/x/same.txt": "two\n" }, message: "Second\n", who: { name: "Contributor One", email: "not-an-email" } },
    ]),
  );
  const hostile = `Fix${ESC}[31m the${TAB}count${RLO} now\n\nGitOrigin-RevId: ${OTHER_ID}\n`;
  heads.set(15, pullRequest(pub, 15, copy, [{ files: { "packages/x/same.txt": "fixed\n" }, message: hostile }]));
  // A main whose newest copy names one of the public repository's own commits as where it came from.
  const own = commit(pub, published(firstCopy), COPY_AUTHOR);
  heads.set(16, pullRequest(pub, 16, own, [{ files: changed, message: "From a copy of a copy\n" }]));
  const shouting: Who = { name: "Contributor One", email: "One@Example.COM" };
  heads.set(17, pullRequest(pub, 17, copy, [{ files: { "packages/x/same.txt": "louder\n" }, message: "In capitals\n", who: shouting }]));
  heads.set(
    18,
    pullRequest(pub, 18, copy, [
      { files: { "packages/x/same.txt": "by one who only looks like Kim\n" }, message: "A look-alike\n", who: NOT_KIM },
      { files: { "packages/x/same.txt": "and by Kim\n" }, message: "The address itself\n", who: { name: "Kim", email: "KIM@example.com" } },
    ]),
  );
  url = pathToFileURL(pub).href;
}, 60_000);

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

describe("the options and the values given", () => {
  it("takes a pull request and a remote once each, onto dev unless told otherwise, and answers anything else with the usage", () => {
    expect(parseOptions(["--pr", "7", "--remote", "file:///r"])).toEqual({
      pr: "7",
      remote: "file:///r",
      onto: DEFAULT_ONTO,
      branch: undefined,
      title: undefined,
    });
    expect(parseOptions(["--remote=r", "--pr=7", "--onto", "dev", "--branch", "lane/x", "--title", "A title"])).toEqual({
      pr: "7",
      remote: "r",
      onto: "dev",
      branch: "lane/x",
      title: "A title",
    });
    expect(DEFAULT_ONTO).toBe("origin/dev");
    for (const argv of [
      [],
      ["--pr", "7"],
      ["--remote", "r"],
      ["--pr", "", "--remote", "r"],
      ["--pr", "7", "--remote", "r", "--pr", "8"],
      ["--pr", "7", "--remote", "r", "--title", ""],
      ["--pr", "7", "--remote", "r", "--branch"],
      ["--pr", "7", "--remote", "r", "--force"],
      ["7", "r"],
    ]) {
      expect(parseOptions(argv), JSON.stringify(argv)).toBe(USAGE);
    }
  });

  it("takes a pull request's number alone", () => {
    for (const pr of ["1", "7", "4242", "1234567890"]) {
      expect(prProblem(pr), pr).toBeUndefined();
    }
    for (const pr of ["0", "07", "-7", "7a", "1/head", "7 ", "12345678901", "refs/pull/7/head"]) {
      expect(prProblem(pr), pr).toMatch(/is not a pull request's number/);
    }
  });

  it("reads the copy's repository on GitHub over SSH or HTTPS, or a local repository off a CI runner, and nothing else", () => {
    const local = { GITHUB_ACTIONS: undefined };
    const ci = { GITHUB_ACTIONS: "true" };
    for (const remote of ["git@github.com:example/copy.git", "https://github.com/example/copy.git", "git@github.com:a/b_c.d-e.git"]) {
      expect(publicRemoteProblem(remote, local), remote).toBeUndefined();
      expect(publicRemoteProblem(remote, ci), remote).toBeUndefined();
    }
    expect(publicRemoteProblem("file:///srv/public.git", local)).toBeUndefined();
    expect(publicRemoteProblem("file:///srv/public.git", ci)).toMatch(/a local repository, which a run on a CI runner never reads/);
    expect(publicRemoteProblem("file:///", local)).toMatch(/names no repository/);
    expect(publicRemoteProblem(`file:///srv/public.git${ESC}`, local)).toMatch(/holds a control character/);
    for (const remote of [
      "ext::sh -c touch% /tmp/owned",
      "http://github.com/example/copy.git",
      "https://github.com/example/copy",
      "https://github.com.example.com/example/copy.git",
      "https://example.com/example/copy.git",
      "ssh://git@github.com/example/copy.git",
      "git@github.com:example/sub/copy.git",
      "git@github.com:-oProxyCommand=x/copy.git",
      "https://github.com/example/-copy.git",
      "https://github.com/example/../copy.git",
      "git@github.com:example/copy..git",
      "git@github.com:example/copy.git ",
      "/srv/public.git",
      "public.git",
    ]) {
      expect(publicRemoteProblem(remote, local), JSON.stringify(remote)).toMatch(/is not git@github\.com:<owner>\/<repo>\.git, https:/);
    }
    expect(publicRemoteProblem("git@github.com:example/copy.git\n", local)).toMatch(/holds a control character/);
  });

  it("names the pull request's repository as GitHub does, and a local one by its folder", () => {
    expect(repositoryOf("git@github.com:example/copy.git")).toBe("example/copy");
    expect(repositoryOf("https://github.com/example/copy.git")).toBe("example/copy");
    expect(repositoryOf("file:///srv/repos/public.git")).toBe("public.git");
    expect(repositoryOf("file:///C:/repos/public/")).toBe("public");
  });

  it("refuses a branch or a base git would read as an option, a range or a line of its own", () => {
    expect(refNameProblem("--branch", "lane/import-7")).toBeUndefined();
    expect(refNameProblem("--onto", "origin/dev")).toBeUndefined();
    for (const name of ["-b", "--force", "a..b", "origin/dev..main", `lane/x${ESC}`, "lane/x\n", `lane/${RLO}x`]) {
      expect(refNameProblem("--onto", name), JSON.stringify(name)).toMatch(/^--onto: .* is no plain ref name/);
    }
  });

  it("refuses on a CI runner, whatever the runner sets the variable to", () => {
    expect(ciProblem({})).toBeUndefined();
    expect(ciProblem({ GITHUB_ACTIONS: "" })).toBeUndefined();
    for (const value of ["true", "false", "1"]) {
      expect(ciProblem({ GITHUB_ACTIONS: value }), value).toMatch(/run by hand, by a maintainer who has read the pull request/);
    }
  });
});

describe("the subject, the authors and the message", () => {
  it("makes a subject one line with no control character, and refuses one empty or over the limit rather than cut it", () => {
    expect(cleanSubject(`  Fix${ESC}[2J the${TAB}${TAB}count\nnow${RLO} `)).toBe("Fix [2J the count now");
    expect(subjectProblem("A subject")).toBeUndefined();
    expect(subjectProblem("")).toBe("is empty");
    expect(subjectProblem("x".repeat(SUBJECT_MAX))).toBeUndefined();
    expect(subjectProblem("x".repeat(SUBJECT_MAX + 1))).toBe(`is ${SUBJECT_MAX + 1} characters, over ${SUBJECT_MAX}`);
    // Counted in characters, so a subject in another script isn't refused for its bytes.
    expect(subjectProblem("é".repeat(SUBJECT_MAX))).toBeUndefined();
  });

  it("takes an author or co-author of one line each, with no < or > in the name and an address shaped name@domain", () => {
    expect(identityProblem(ONE)).toBeUndefined();
    expect(identityProblem({ name: "Ana", email: "12345+ana@users.noreply.github.com" })).toBeUndefined();
    expect(identityProblem({ name: `Eve${ESC}[2J`, email: "eve@example.com" })).toBe("holds a control character");
    expect(identityProblem({ name: "Eve", email: `eve@example.com${RLO}` })).toBe("holds a control character");
    expect(identityProblem({ name: "Eve\nCo-authored-by: Mallory", email: "eve@example.com" })).toBe("holds a control character");
    expect(identityProblem({ name: "  ", email: "eve@example.com" })).toBe("has no name");
    expect(identityProblem({ name: "Eve <eve@example.com>", email: "x@example.com" })).toBe("has < or > in its name");
    for (const email of ["", "eve", "eve@", "@example.com", "eve@example.com>", "e ve@example.com", "eve@@example.com"]) {
      expect(identityProblem({ name: "Eve", email }), email).toBe("has an email address not shaped name@domain");
    }
  });

  it("writes the subject and the trailers alone, co-authors last", () => {
    const trailers = { pullRequest: "example/copy#7", head: ID, base: OTHER_ID, coAuthors: [TWO] };
    expect(commitMessage("A subject", trailers)).toBe(
      `A subject\n\nPublic-Pull-Request: example/copy#7\nPublic-Head: ${ID}\nPublic-Base: ${OTHER_ID}\nCo-authored-by: Contributor Two <two@example.com>\n`,
    );
    expect(commitMessage("A subject", { ...trailers, coAuthors: [] })).toBe(
      `A subject\n\nPublic-Pull-Request: example/copy#7\nPublic-Head: ${ID}\nPublic-Base: ${OTHER_ID}\n`,
    );
  });

  it("refuses to write a message from anything a check would have stopped", () => {
    const trailers = { pullRequest: "example/copy#7", head: ID, base: OTHER_ID, coAuthors: [] };
    for (const subject of ["", " padded ", "two\nlines", "x".repeat(SUBJECT_MAX + 1)]) {
      expect(() => commitMessage(subject, trailers), JSON.stringify(subject)).toThrow(/the subject is not one a commit takes/);
    }
    expect(() => commitMessage("A subject", { ...trailers, head: "main" })).toThrow(/no full object ids/);
    expect(() => commitMessage("A subject", { ...trailers, pullRequest: "example/copy#7\nGitOrigin-RevId: x" })).toThrow(/control character/);
    expect(() => commitMessage("A subject", { ...trailers, coAuthors: [{ name: "Eve", email: "eve" }] })).toThrow(/a co-author has an email address/);
  });

  it("reads the commits of the pull request one a line, and refuses one whose fields it can't tell apart", () => {
    const listed = `${ID}${NUL}Contributor One${NUL}one@example.com${NUL}Start it\n${OTHER_ID}${NUL}Contributor Two${NUL}two@example.com${NUL}\n`;
    expect(parseAuthored(listed)).toEqual([
      { commit: ID, ...ONE, subject: "Start it" },
      { commit: OTHER_ID, ...TWO, subject: "" },
    ]);
    expect(parseAuthored("")).toEqual([]);
    expect(parseAuthored(`${ID}${NUL}Eve${NUL}x${NUL}eve@example.com${NUL}subject`)).toMatch(/an author or subject this can't read/);
    expect(parseAuthored(`main${NUL}Eve${NUL}eve@example.com${NUL}subject`)).toMatch(/an author or subject this can't read/);
  });

  it("makes the head commit's author the author and every other address a co-author once, oldest first", () => {
    const commits = [
      { commit: "1".repeat(40), ...ONE, subject: "a" },
      { commit: "2".repeat(40), ...TWO, subject: "b" },
      { commit: "3".repeat(40), name: "Contributor 2", email: "TWO@example.com", subject: "c" },
      { commit: "4".repeat(40), name: "Contributor Three", email: "three@example.com", subject: "d" },
      { commit: "5".repeat(40), name: "One Again", email: "ONE@example.com", subject: "e" },
    ];
    expect(authorship(commits, "5".repeat(40))).toEqual({
      author: { name: "One Again", email: "ONE@example.com" },
      coAuthors: [TWO, { name: "Contributor Three", email: "three@example.com" }],
    });
    expect(authorship(commits.slice(0, 1), "1".repeat(40))).toEqual({ author: ONE, coAuthors: [] });
    expect(authorship(commits, ID)).toEqual([`the pull request's head ${ID} is none of its own commits`]);
  });

  it("keeps an address that only looks like another as a co-author of its own, so each address the commit names is one the record is asked about", () => {
    const commits = [
      { commit: "1".repeat(40), ...NOT_KIM, subject: "a" },
      { commit: "2".repeat(40), name: "Kim", email: "kim@example.com.", subject: "b" },
      { commit: "3".repeat(40), name: "Kim", email: "KIM@example.com", subject: "c" },
      { commit: "4".repeat(40), ...KIM, subject: "d" },
    ];
    expect(authorship(commits, "4".repeat(40))).toEqual({ author: KIM, coAuthors: [NOT_KIM, { name: "Kim", email: "kim@example.com." }] });
  });

  it("refuses every author it can't take, and the head's too, all at once", () => {
    const bad = [
      { commit: "1".repeat(40), name: `Eve${ESC}`, email: "eve@example.com", subject: "a" },
      { commit: "2".repeat(40), ...TWO, subject: "b" },
      { commit: "3".repeat(40), name: "Contributor One", email: "one", subject: "c" },
    ];
    const refused = authorship(bad, "3".repeat(40));
    expect(refused).toEqual([
      `the author of ${"1".repeat(40)}, "Eve${BACKSLASH}u001b" <"eve@example.com">, holds a control character`,
      `the author of ${"3".repeat(40)}, "Contributor One" <"one">, has an email address not shaped name@domain`,
    ]);
  });

  it("holds every author to a record for the text as it is now, whatever the letter case of an address, and names each who has none", () => {
    const three: Who = { name: 'Three "the third"', email: "Three@Example.com" };
    expect(agreementRefusals([ONE, TWO], BOTH_AGREED, "8")).toEqual([]);
    expect(
      agreementRefusals(
        [
          { name: "ONE", email: "ONE@EXAMPLE.COM" },
          { name: "Two", email: "Two@example.com" },
        ],
        BOTH_AGREED,
        "8",
      ),
    ).toEqual([]);
    expect(agreementRefusals([], [], "8")).toEqual([]);
    const refused = agreementRefusals([ONE, TWO, three, { name: "Three again", email: "three@example.com" }], [agreed("contributor-one", ONE)], "8");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.split("\n")).toEqual([
      noRecord(CLA_VERSION),
      '"Contributor Two" <"two@example.com">: no record of an agreement',
      `"Three ${BACKSLASH}"the third${BACKSLASH}"" <"Three@Example.com">: no record of an agreement`,
      ...toRecord(8),
    ]);
  });

  it("takes no record of an address for one of an address that only looks like it: only the case of A to Z is set aside", () => {
    const record = [agreed("kim", KIM)];
    expect(agreementRefusals([KIM, { name: "Kim", email: "KIM@Example.COM" }], record, "18")).toEqual([]);
    const dotted = { name: "Kim", email: "kim@example.com." };
    expect(agreementRefusals([KIM, NOT_KIM, dotted], record, "18")[0]?.split("\n")).toEqual([
      noRecord(CLA_VERSION),
      `"Kim" <"${KELVIN}im@example.com">: no record of an agreement`,
      '"Kim" <"kim@example.com.">: no record of an agreement',
      ...toRecord(18),
    ]);
    // The other way round too: a record of the look-alike is none of the address.
    expect(agreementRefusals([KIM], [{ ...agreed("someone-else", KIM), addresses: [NOT_KIM.email] }], "18")).toHaveLength(1);
  });

  it("takes no agreement to another version of the text for one to this", () => {
    const next = CLA_VERSION + 1;
    const mixed = [agreed("contributor-one", ONE, next), agreed("contributor-two", TWO)];
    expect(agreementRefusals([ONE, TWO], mixed, "8", next)[0]?.split("\n")).toEqual([
      noRecord(next),
      `"Contributor Two" <"two@example.com">: the record is for version ${CLA_VERSION} of its text`,
      ...toRecord(8),
    ]);
    expect(agreementRefusals([ONE], mixed, "8", next)).toEqual([]);
    // An agreement to a later text than the one in force is no agreement to this one either.
    expect(agreementRefusals([ONE], mixed, "8", CLA_VERSION)).toHaveLength(1);
  });

  it("takes the subject from --title, else from the pull request's one commit, and asks for --title otherwise", () => {
    const one = [{ commit: ID, ...ONE, subject: `Count${ESC} them` }];
    const two = [...one, { commit: OTHER_ID, ...TWO, subject: "More" }];
    expect(subjectFor(undefined, one)).toEqual({ subject: "Count them" });
    expect(subjectFor(" Mine ", two)).toEqual({ subject: "Mine" });
    expect(subjectFor(undefined, two)).toBe("the pull request has 2 commits: give the commit's subject with --title");
    expect(subjectFor(undefined, [])).toBe("the pull request has 0 commits: give the commit's subject with --title");
    expect(subjectFor(undefined, [{ commit: ID, ...ONE, subject: "x".repeat(SUBJECT_MAX + 1) }])).toBe(
      `the subject of the pull request's commit is ${SUBJECT_MAX + 1} characters, over ${SUBJECT_MAX}: give one with --title`,
    );
    expect(subjectFor(ESC, one)).toBe("--title is empty");
  });
});

describe("what git says, read", () => {
  it("finds the commit a public commit names as where its copy came from: the last such line, whole", () => {
    expect(originOf(`Sylo, as of 2026-11-02\n\nGitOrigin-RevId: ${ID}\n`)).toBe(ID);
    expect(originOf(`s\n\nGitOrigin-RevId: ${ID}\nGitOrigin-RevId: ${OTHER_ID}\n`)).toBe(OTHER_ID);
    for (const message of [
      "",
      "s",
      `xGitOrigin-RevId: ${ID}`,
      `GitOrigin-RevId: ${ID} and more`,
      `GitOrigin-RevId: ${ID.toUpperCase()}`,
      `GitOrigin-RevId: ${ID.slice(1)}`,
    ]) {
      expect(originOf(message), message).toBeUndefined();
    }
  });

  it("reads diff-tree's raw changes, a path that is no UTF-8 kept as such, and refuses a line it can't read", () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const raw = Buffer.concat([
      encode(`:000000 100644 ${"0".repeat(40)} ${ID} A${NUL}packages/x/new file.txt${NUL}`),
      encode(`:100644 000000 ${ID} ${"0".repeat(40)} D${NUL}`),
      Buffer.from([0x70, 0xff, 0x00]),
      encode(`:100644 120000 ${ID} ${OTHER_ID} T${NUL}packages/x/link${NUL}`),
    ]);
    expect(parseRawDiff(raw)).toEqual([
      { status: "A", path: "packages/x/new file.txt", utf8: true, before: undefined, after: { mode: "100644", blob: ID } },
      { status: "D", path: `p${REPLACED}`, utf8: false, before: { mode: "100644", blob: ID }, after: undefined },
      { status: "T", path: "packages/x/link", utf8: true, before: { mode: "100644", blob: ID }, after: { mode: "120000", blob: OTHER_ID } },
    ]);
    expect(parseRawDiff(new Uint8Array())).toEqual([]);
    expect(() => parseRawDiff(encode(`:100644 100644 ${ID} ${OTHER_ID} R100${NUL}a${NUL}b${NUL}`))).toThrow(/can't read/);
    expect(() => parseRawDiff(encode(`:100644 100644 ${ID} ${OTHER_ID} M${NUL}`))).toThrow(/can't read/);
  });

  it("reads ls-tree's listing by path, a tab in a name kept", () => {
    const listing = new TextEncoder().encode(`100644 blob ${ID}\ta${TAB}b.txt${NUL}160000 commit ${OTHER_ID}\tsub${NUL}`);
    expect(parseTree(listing)).toEqual(
      new Map([
        [`a${TAB}b.txt`, { mode: "100644", blob: ID }],
        ["sub", { mode: "160000", blob: OTHER_ID }],
      ]),
    );
  });

  it("prints anything that could steer a terminal as an escape, and indents every line after the first", () => {
    expect(escaped(`a${ESC}[2Jb${RLO}c`)).toBe(`a${BACKSLASH}u001b[2Jb${BACKSLASH}u202ec`);
    expect(holdsUnsafe("plain, é and 漢字")).toBe(false);
    for (const character of [
      NUL,
      TAB,
      ESC,
      "\n",
      "\r",
      String.fromCharCode(0x7f),
      String.fromCharCode(0x85),
      String.fromCharCode(0x2028),
      RLO,
      String.fromCharCode(0x200f),
      String.fromCharCode(0x061c),
    ]) {
      expect(holdsUnsafe(`a${character}b`), String(character.codePointAt(0))).toBe(true);
    }
    expect(logged(`first\nsecond${ESC}\r\nthird`)).toBe(`first\n  second${BACKSLASH}u001b\n  third`);
  });

  it("runs git with the caller's config and committer, but no variable tying it to another repository and no author", () => {
    const env = importGitEnv(
      {
        PATH: "/bin",
        GIT_DIR: "/elsewhere",
        GIT_INDEX_FILE: "/elsewhere/index",
        GIT_AUTHOR_NAME: "Someone",
        GIT_AUTHOR_DATE: "1",
        GIT_COMMITTER_NAME: "Maintainer",
      },
      ["GIT_DIR", "GIT_INDEX_FILE"],
    );
    expect(env).toEqual({ PATH: "/bin", GIT_COMMITTER_NAME: "Maintainer" });
  });
});

describe("what a pull request may change", () => {
  const written = writtenByCopy(REPO_ROOT);
  const change = (path: string, before: Side | undefined, after: Side | undefined = { mode: "100644", blob: OTHER_ID }): TreeChange => ({
    status: before === undefined ? "A" : "M",
    path,
    utf8: true,
    before,
    after,
  });
  const file = { mode: "100644", blob: ID };

  it("brings in a file both repositories hold alike, a new one and a removed one", () => {
    expect(pathProblem(change("packages/x/a.ts", file), file, written)).toBeUndefined();
    expect(pathProblem(change("packages/x/new.ts", undefined), undefined, written)).toBeUndefined();
    expect(pathProblem(change("packages/x/gone.ts", file, undefined), file, written)).toBeUndefined();
    // The mode isn't the file: an executable bit that differs leaves the same text to change.
    expect(pathProblem(change("scripts/a.sh", file), { mode: "100755", blob: ID }, written)).toBeUndefined();
  });

  it("refuses every file the copy writes itself, its licences and CI added and its pruned files, with where to make the change", () => {
    const added = [...licenceFiles(REPO_ROOT, 2026).keys(), ...Object.keys(PUBLIC_FILES)];
    for (const path of [...added, ...Object.keys(PRUNED)]) {
      expect(pathProblem(change(path, file), file, written), path).toMatch(/^the copy writes it/);
    }
    expect(pathProblem(change("LICENSE", file), undefined, written)).toBe("the copy writes it from tools/src/oss/licences.ts: make the change there");
    expect(pathProblem(change(".github/workflows/ci.yml", file), undefined, written)).toBe(
      "the copy writes it from tools/src/oss/public/ci.yml: make the change there",
    );
    expect(pathProblem(change("tsconfig.json", file), file, written)).toMatch(/pruned of the lines naming what stays here/);
  });

  it("refuses a change to the contributor agreement or to the form whose box agrees to it, as an author could then rewrite what they agree to", () => {
    expect(pathProblem(change("CLA.md", file), undefined, written)).toBe("the copy writes it from tools/src/oss/public/CLA.md: make the change there");
    expect(pathProblem(change(".github/pull_request_template.md", file), undefined, written)).toBe(
      "the copy writes it from tools/src/oss/public/pull_request_template.md: make the change there",
    );
  });

  it("refuses a path the copy doesn't take, with the copy's own reason", () => {
    for (const path of ["AGENTS.md", ".github/workflows/other.yml", ".gitmodules", "docs/ops/run.md", "notes.txt"]) {
      const verdict = classifyPath(path);
      expect(verdict.included, path).toBe(false);
      expect(pathProblem(change(path, undefined), undefined, written), path).toBe(`the copy doesn't take it: ${verdict.reason}`);
    }
  });

  it("refuses a symbolic link or a submodule on either side, or here", () => {
    const link = { mode: "120000", blob: ID };
    const sub = { mode: "160000", blob: ID };
    expect(pathProblem(change("packages/x/l", undefined, link), undefined, written)).toBe(
      "a symbolic link on one side (mode 120000), which an import never brings in",
    );
    expect(pathProblem(change("packages/x/l", link, file), link, written)).toMatch(/a symbolic link/);
    expect(pathProblem(change("packages/x/s", undefined, sub), undefined, written)).toBe(
      "a submodule on one side (mode 160000), which an import never brings in",
    );
    expect(pathProblem(change("packages/x/s", file), sub, written)).toMatch(/a submodule/);
  });

  it("refuses a file the two repositories don't hold alike at the baseline, on either side", () => {
    const differs = "the file differs between the two repositories at the baseline";
    expect(pathProblem(change("packages/x/a.ts", file), { mode: "100644", blob: OTHER_ID }, written)).toBe(differs);
    expect(pathProblem(change("packages/x/a.ts", file), undefined, written)).toBe(differs);
    expect(pathProblem(change("packages/x/a.ts", undefined), file, written)).toBe(differs);
  });

  it("refuses a name with a control character or bytes that are no UTF-8", () => {
    expect(pathProblem(change(`packages/x/a${ESC}.ts`, undefined), undefined, written)).toMatch(/control character/);
    expect(pathProblem({ ...change(`packages/x/p${REPLACED}`, undefined), utf8: false }, undefined, written)).toMatch(/no UTF-8/);
  });

  it("refuses a name that differs in letter case alone from a file or folder here, kept out of the copy or not", () => {
    const names = namesByFold(["docs/plan/launch.md", "packages/x/a.ts", "README.md"]);
    expect(caseClash("docs/PLAN/new.md", names)).toBe(
      "docs/PLAN differs in letter case alone from docs/plan here, which a disk that ignores case would write into",
    );
    expect(caseClash("Docs/guide.md", names)).toMatch(/^Docs differs in letter case alone from docs here/);
    expect(caseClash("packages/x/A.ts", names)).toMatch(/^packages\/x\/A.ts differs in letter case alone from packages\/x\/a.ts here/);
    expect(caseClash("readme.md", names)).toMatch(/from README.md here/);
    expect(caseClash("packages/x/a.ts", names)).toBeUndefined();
    expect(caseClash("packages/y/new.ts", names)).toBeUndefined();
    expect(classifyPath("docs/PLAN/new.md").included).toBe(true);
    const here = new Map([["docs/plan/launch.md", file]]);
    expect(pathRefusals([change("docs/PLAN/new.md", undefined)], here, written)[0]).toMatch(/docs\/PLAN\/new.md: docs\/PLAN differs in letter case alone/);
  });

  it("names every path it refuses at once, its name escaped, and refuses a pull request that changes nothing", () => {
    expect(pathRefusals([], new Map(), written)).toEqual(["the pull request changes nothing against its base: there is nothing to bring in"]);
    expect(pathRefusals([change("packages/x/a.ts", file)], new Map([["packages/x/a.ts", file]]), written)).toEqual([]);
    const refused = pathRefusals(
      [change("notes.txt", undefined), change("packages/x/a.ts", file), change(`packages/x/${ESC}.ts`, undefined)],
      new Map(),
      written,
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.split("\n")).toEqual([
      "the pull request changes what an import can't bring in, so none of it comes in:",
      `notes.txt: the copy doesn't take it: ${classifyPath("notes.txt").reason}`,
      "packages/x/a.ts: the file differs between the two repositories at the baseline",
      `packages/x/${BACKSLASH}u001b.ts: its name holds a control character or bytes that are no UTF-8`,
    ]);
  });
});

describe("bringing in a pull request from a local copy's repository", () => {
  let dir: string;
  let out: string[];
  let errors: string[];
  let made = 0;

  // The gate's GITHUB_ACTIONS would refuse every run here: a test names what it runs under. The machine's git config is not this test's either.
  const cleared = { GITHUB_ACTIONS: undefined, GITHUB_REF: undefined, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const committer = { GIT_COMMITTER_NAME: "A Maintainer", GIT_COMMITTER_EMAIL: "maintainer@example.com" };
  const runImport = (args: readonly string[], env: Record<string, string | undefined> = {}): number =>
    main(["--remote", url, ...args], { ...process.env, ...cleared, ...committer, ...env }, dir);
  const refsLeft = (): string => git(dir, ["for-each-ref", "refs/oss-import/"]);
  const checkout = () => ({
    head: git(dir, ["rev-parse", "HEAD"]),
    branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    status: git(dir, ["status", "--porcelain", "--untracked-files=all"]),
    branches: git(dir, ["for-each-ref", "--format=%(refname)", "refs/heads/"]),
  });
  const message = (rev = "HEAD"): string => {
    const raw = run(dir, ["cat-file", "commit", rev]);
    return raw.slice(raw.indexOf("\n\n") + 2);
  };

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

  it("commits the pull request's change on a new branch from dev, by its author, with the trailers and nothing of its message", () => {
    // None of the caller's repository, index or author variables steer it.
    const elsewhere = { GIT_DIR: join(root, "public", ".git"), GIT_INDEX_FILE: join(root, "nowhere"), GIT_AUTHOR_NAME: "Runner Person" };
    expect(runImport(["--pr", "7"], elsewhere)).toBe(0);
    expect(errors).toEqual([]);
    expect(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("lane/import-7");
    expect(git(dir, ["rev-parse", "HEAD^"])).toBe(origin);
    expect(git(dir, ["rev-list", "--count", "HEAD"])).toBe("2");
    expect(readFileSync(join(dir, "packages/x/a.txt"), "utf8")).toBe(lines({ 3: "line 3, changed there" }));
    expect(readFileSync(join(dir, "packages/x/new.txt"), "utf8")).toBe("new there\n");
    expect(readFileSync(join(dir, "packages/x/blob.bin"))).toEqual(Buffer.from(REVERSED));
    expect(git(dir, ["ls-files", "packages/x/gone.txt"])).toBe("");
    expect(git(dir, ["log", "-1", "--format=%an <%ae>|%cn <%ce>"])).toBe("Contributor One <one@example.com>|A Maintainer <maintainer@example.com>");
    expect(message()).toBe(`Count the lines again\n\nPublic-Pull-Request: public#7\nPublic-Head: ${head(7)}\nPublic-Base: ${origin}\n`);
    expect(message()).not.toMatch(/Mallory|cd34/);
    expect(git(dir, ["status", "--porcelain", "--untracked-files=all"])).toBe("");
    expect(refsLeft()).toBe("");
    const said = out.join("\n");
    expect(said).toContain(`lane/import-7 is ${git(dir, ["rev-parse", "HEAD"])}: public#7 (its head ${head(7)}) on origin/dev (${origin})`);
    expect(said).toMatch(/M packages\/x\/a\.txt\n {2}M packages\/x\/blob\.bin\n {2}D packages\/x\/gone\.txt\n {2}A packages\/x\/new\.txt/);
    expect(said).toContain("next: the usual pull request of lane/import-7 into dev");
  });

  it("applies the change three ways onto a dev that moved since the copy, keeping dev's own change beside it", () => {
    git(dir, ["switch", "--quiet", "-c", "moving"]);
    put(dir, { "packages/x/a.txt": lines({ 6: "line 6, changed here" }), "packages/x/later.txt": "added here since\n" });
    const moved = commit(dir, "Dev moves on", HERE);
    git(dir, ["update-ref", "refs/remotes/origin/dev", moved]);
    git(dir, ["switch", "--quiet", "work"]);
    expect(runImport(["--pr", "7", "--branch", "lane/import-seven"])).toBe(0);
    expect(git(dir, ["rev-parse", "lane/import-seven^"])).toBe(moved);
    expect(readFileSync(join(dir, "packages/x/a.txt"), "utf8")).toBe(lines({ 3: "line 3, changed there", 6: "line 6, changed here" }));
    expect(readFileSync(join(dir, "packages/x/later.txt"), "utf8")).toBe("added here since\n");
    expect(message()).toContain(`Public-Base: ${origin}\n`);
    expect(refsLeft()).toBe("");
  });

  it("on a conflict changes nothing, on a branch or a detached head alike, names the files and exits 2", () => {
    git(dir, ["switch", "--quiet", "-c", "moving"]);
    put(dir, { "packages/x/a.txt": lines({ 3: "line 3, changed here too" }) });
    git(dir, ["update-ref", "refs/remotes/origin/dev", commit(dir, "Dev changes the same line", HERE)]);
    for (const at of ["work", "--detach"]) {
      git(dir, at === "work" ? ["switch", "--quiet", "work"] : ["switch", "--quiet", "--detach", "work"]);
      const before = checkout();
      errors.length = 0;
      expect(runImport(["--pr", "7"]), at).toBe(2);
      expect(checkout(), at).toEqual(before);
      expect(errors.join("\n")).toMatch(/doesn't apply cleanly onto origin\/dev .*nothing was changed here:\n {2}packages\/x\/a\.txt/);
      expect(errors.join("\n")).toContain("it needs rebasing on the public repository's current main first");
      expect(refsLeft()).toBe("");
    }
    expect(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("HEAD");
  });

  it("refuses on a CI runner, over uncommitted changes, onto an existing branch or a base that is no commit, all at once and before fetching", () => {
    writeFileSync(join(dir, "packages/x/same.txt"), "changed, not committed\n");
    git(dir, ["branch", "lane/import-7"]);
    expect(runImport(["--pr", "7", "--onto", "nowhere"], { GITHUB_ACTIONS: "true" })).toBe(1);
    const said = errors.join("\n");
    expect(said).toContain("GITHUB_ACTIONS is set");
    expect(said).toContain("a local repository, which a run on a CI runner never reads");
    expect(said).toMatch(/commit or drop these first[^\n]*\n {2} M packages\/x\/same\.txt/);
    expect(said).toContain("--branch: lane/import-7 already exists");
    expect(said).toContain("--onto: nowhere is no commit here");
    expect(errors.every((line) => line.startsWith("oss-import refused: ") || line.startsWith("  "))).toBe(true);
    expect(() => git(dir, ["cat-file", "-e", head(7)])).toThrow();
    expect(refsLeft()).toBe("");
  });

  it("refuses values git would misread, and a title over the limit, all at once; answers wrong options with the usage", () => {
    expect(runImport(["--pr", "07", "--branch=-x", "--onto", "HEAD~1", "--title", "x".repeat(SUBJECT_MAX + 1)])).toBe(1);
    const said = errors.join("\n");
    expect(said).toContain(`--pr: "07" is not a pull request's number`);
    expect(said).toContain(`--branch: "-x" is no plain ref name`);
    expect(said).toContain(`--onto: "HEAD~1" is no valid ref name to git`);
    expect(said).toContain(`--title is ${SUBJECT_MAX + 1} characters, over ${SUBJECT_MAX}`);
    errors.length = 0;
    expect(runImport(["--pr", "7", "--branch", "lane/import 7", "--onto", "@{-1}"])).toBe(1);
    expect(errors.join("\n")).toContain(`--branch: "lane/import 7" is no valid ref name to git`);
    expect(errors.join("\n")).toContain(`--onto: "@{-1}" is no valid ref name to git`);
    errors.length = 0;
    expect(main(["--pr", "7"], { ...process.env, ...cleared }, dir)).toBe(2);
    expect(errors).toEqual([USAGE]);
    expect(refsLeft()).toBe("");
  });

  it("refuses a pull request with no history in common, a base no line names, a baseline this repository lacks or never made", () => {
    const cases: readonly [number, RegExp][] = [
      [13, /shares no history with the public repository's main/],
      [11, /has a line GitOrigin-RevId: <id> naming where its files came from/],
      [12, new RegExp(`written from ${ID}, which this repository doesn't have: fetch origin`)],
      [16, new RegExp(`names ${firstCopy} as the commit its copy was written from, which is no commit of this repository's own history`)],
    ];
    for (const [pr, refusal] of cases) {
      errors.length = 0;
      expect(runImport(["--pr", String(pr)]), String(pr)).toBe(1);
      expect(errors.join("\n"), String(pr)).toMatch(refusal);
      expect(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("work");
      expect(refsLeft()).toBe("");
    }
  });

  it("refuses the whole pull request when any path can't come in, naming each with its reason, and one that changes nothing", () => {
    expect(runImport(["--pr", "9"])).toBe(1);
    const reason = (path: string) => `the copy doesn't take it: ${classifyPath(path).reason}`;
    expect(errors.join("\n").split("\n")).toEqual([
      "oss-import refused: the pull request changes what an import can't bring in, so none of it comes in:",
      "  .github/pull_request_template.md: the copy writes it from tools/src/oss/public/pull_request_template.md: make the change there",
      "  .github/workflows/ci.yml: the copy writes it from tools/src/oss/public/ci.yml: make the change there",
      `  .github/workflows/other.yml: ${reason(".github/workflows/other.yml")}`,
      `  AGENTS.md: ${reason("AGENTS.md")}`,
      "  CLA.md: the copy writes it from tools/src/oss/public/CLA.md: make the change there",
      "  LICENSE: the copy writes it from tools/src/oss/licences.ts: make the change there",
      `  docs/ops/run.md: ${reason("docs/ops/run.md")}`,
      `  notes.txt: ${reason("notes.txt")}`,
      `  packages/x/bad${BACKSLASH}u001bname.txt: its name holds a control character or bytes that are no UTF-8`,
      "  packages/x/drift.txt: the file differs between the two repositories at the baseline",
      "  packages/x/link: a symbolic link on one side (mode 120000), which an import never brings in",
      "  packages/x/sub: a submodule on one side (mode 160000), which an import never brings in",
      expect.stringMatching(/^ {2}tsconfig\.json: the copy writes it pruned/),
    ]);
    expect(errors.join("\n")).not.toContain(ESC);
    errors.length = 0;
    expect(runImport(["--pr", "10"])).toBe(1);
    expect(errors).toEqual(["oss-import refused: the pull request changes nothing against its base: there is nothing to bring in"]);
    expect(git(dir, ["for-each-ref", "--format=%(refname)", "refs/heads/"])).toBe("refs/heads/work");
    expect(refsLeft()).toBe("");
  });

  it("asks for --title when the pull request has more commits than one, and names each other address once as a co-author", () => {
    expect(runImport(["--pr", "8"])).toBe(1);
    expect(errors).toEqual(["oss-import refused: the pull request has 4 commits: give the commit's subject with --title"]);
    errors.length = 0;
    expect(runImport(["--pr", "8", "--title", `Two files,${TAB}by three hands `])).toBe(0);
    expect(errors).toEqual([]);
    expect(git(dir, ["log", "-1", "--format=%an <%ae>"])).toBe("Contributor One <one@example.com>");
    const trailers = [
      "Public-Pull-Request: public#8",
      `Public-Head: ${head(8)}`,
      `Public-Base: ${origin}`,
      "Co-authored-by: Contributor Two <two@example.com>",
    ];
    expect(message()).toBe(`Two files, by three hands\n\n${trailers.join("\n")}\n`);
    expect(readFileSync(join(dir, "packages/x/two.txt"), "utf8")).toBe("one\ntwo\nthree\nfour\n");
  });

  it("refuses authors it can't write into a commit, and cleans a hostile subject, its message's lines never reaching the commit", () => {
    expect(runImport(["--pr", "14"])).toBe(1);
    const said = errors.join("\n");
    expect(said).toContain(`"Eve${BACKSLASH}u001b[2J" <"eve@example.com">, holds a control character`);
    expect(said).toContain(`"Contributor One" <"not-an-email">, has an email address not shaped name@domain`);
    expect(said).not.toContain(ESC);
    expect(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("work");
    expect(runImport(["--pr", "15", "--branch", "lane/import-hostile", "--onto", origin])).toBe(0);
    expect(message("lane/import-hostile")).toBe(`Fix [31m the count now\n\nPublic-Pull-Request: public#15\nPublic-Head: ${head(15)}\nPublic-Base: ${origin}\n`);
    expect(out.join("\n")).toContain(`on ${origin} (${origin})`);
    expect(refsLeft()).toBe("");
  });

  // The record as a case's checkout holds it, committed there as a maintainer's branch would hold it; `null` takes the file away.
  const record = (text: string | null): void => {
    put(dir, { [SIGNERS_FILE]: text });
    commit(dir, "The record of who agreed", HERE);
  };

  it("refuses a pull request whose author has no record of agreeing, changes nothing, and brings it in once the record holds them", () => {
    record(formatSigners([agreed("contributor-two", TWO)]));
    const before = checkout();
    expect(runImport(["--pr", "7"])).toBe(1);
    expect(errors.join("\n").split("\n")).toEqual([
      `oss-import refused: ${noRecord(CLA_VERSION)}`,
      '  "Contributor One" <"one@example.com">: no record of an agreement',
      ...toRecord(7).map((line) => `  ${line}`),
    ]);
    expect(checkout()).toEqual(before);
    expect(refsLeft()).toBe("");
    // No record at all, as in the copy itself, is nobody having agreed.
    record(null);
    errors.length = 0;
    expect(runImport(["--pr", "7"])).toBe(1);
    expect(errors.join("\n")).toContain('"Contributor One" <"one@example.com">: no record of an agreement');
    record(formatSigners(BOTH_AGREED));
    errors.length = 0;
    expect(runImport(["--pr", "7"])).toBe(0);
    expect(errors).toEqual([]);
    expect(git(dir, ["log", "-1", "--format=%ae"])).toBe("one@example.com");
  });

  it("refuses a co-author with no record beside an author who has one, with every other refusal of the pull request at once", () => {
    record(formatSigners([agreed("contributor-one", ONE)]));
    expect(runImport(["--pr", "8"])).toBe(1);
    const said = errors.join("\n");
    expect(said).toContain('  "Contributor Two" <"two@example.com">: no record of an agreement');
    expect(said).not.toContain('"Contributor One"');
    expect(said).toContain("oss-import refused: the pull request has 4 commits: give the commit's subject with --title");
    expect(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("work");
    expect(refsLeft()).toBe("");
  });

  it("refuses an author whose address only looks like one on record, and writes that address into the commit once it has a record of its own", () => {
    record(formatSigners([...BOTH_AGREED, agreed("kim", KIM)]));
    expect(runImport(["--pr", "18"])).toBe(1);
    expect(errors.join("\n").split("\n")).toEqual([
      `oss-import refused: ${noRecord(CLA_VERSION)}`,
      `  "Kim" <"${KELVIN}im@example.com">: no record of an agreement`,
      ...toRecord(18).map((line) => `  ${line}`),
      "oss-import refused: the pull request has 2 commits: give the commit's subject with --title",
    ]);
    expect(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("work");
    record(formatSigners([...BOTH_AGREED, agreed("kim", KIM), agreed("someone-else", NOT_KIM)]));
    errors.length = 0;
    expect(runImport(["--pr", "18", "--title", "Two hands"])).toBe(0);
    expect(errors).toEqual([]);
    expect(message()).toContain(`Co-authored-by: Kim <${KELVIN}im@example.com>\n`);
    expect(git(dir, ["log", "-1", "--format=%ae"])).toBe("KIM@example.com");
  });

  it("finds an author's record whatever the letter case their commit writes the address in", () => {
    expect(runImport(["--pr", "17"])).toBe(0);
    expect(errors).toEqual([]);
    expect(git(dir, ["log", "-1", "--format=%an <%ae>"])).toBe("Contributor One <One@Example.COM>");
  });

  it("refuses a record it can't read, by the file's name and before it fetches", () => {
    record('[{ "login": "contributor-one", "addresses": ["one@example.com"] }]\n');
    expect(runImport(["--pr", "7"])).toBe(1);
    expect(errors.join("\n")).toMatch(/^oss-import refused: tools\/src\/oss\/internal\/signers\.json: expected \[\{ "login": /);
    expect(() => git(dir, ["cat-file", "-e", head(7)])).toThrow();
    expect(refsLeft()).toBe("");
  });

  it("puts the checkout back and leaves no ref when something fails after the branch is made, here a hook refusing the commit", () => {
    expect(importRefs("7")).toEqual({ main: "refs/oss-import/7/main", head: "refs/oss-import/7/head" });
    const hook = join(dir, ".git", "hooks", "pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho refused by the hook >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    const before = checkout();
    expect(runImport(["--pr", "7"])).toBe(1);
    expect(errors.join("\n")).toMatch(/^oss-import: git commit .* failed \(exit 1\): refused by the hook/);
    expect(checkout()).toEqual(before);
    expect(refsLeft()).toBe("");
  });
});
