import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { addressKey, agreedVersion, CLA_VERSION, readSigners, SIGNERS_FILE, type Signer } from "./agreement.ts";
import { licenceFiles } from "./licences.ts";
import { escaped, holdsUnsafe, plainAddress, quoted } from "./outside-text.ts";
import { classifyPath } from "./paths.ts";
import { PRUNED } from "./prune.ts";
import { PUBLIC_CLA, PUBLIC_FILES } from "./public.ts";
import { copyGitEnv } from "./source-git.ts";

// node tools/src/oss/import.ts --pr <n> --remote <the copy's repository>: that pull request as one commit on a new branch here, for the usual pull request
// into dev, run by a maintainer who has read it (it runs nothing of it). docs/ops/ci.md, "Bringing in a pull request from the public copy", says why.

export const USAGE = [
  "usage: node tools/src/oss/import.ts --pr <number>",
  "--remote <git@github.com:<owner>/<repo>.git, https://github.com/<owner>/<repo>.git, or off a CI runner file://>",
  "[--onto <ref, default origin/dev>] [--branch <name, default lane/import-<number>>] [--title <subject>]",
].join(" ");

export const DEFAULT_ONTO = "origin/dev";

/** The longest subject the commit takes, in characters. */
export const SUBJECT_MAX = 120;

// The line the copy's push writes in each commit it makes, naming the commit of this repository the copy was written from. git reads the pattern
// line by line as the expression below does; the expression is checked again on the commit git finds.
const ORIGIN_GREP = "^GitOrigin-RevId: [0-9a-f]{40}$";
const ORIGIN_LINE = /^GitOrigin-RevId: ([0-9a-f]{40})$/gm;

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** What the command was given; the branch's default needs the pull request's number, so it is settled once that is known to be one. */
export interface Options {
  readonly pr: string;
  readonly remote: string;
  readonly onto: string;
  readonly branch: string | undefined;
  readonly title: string | undefined;
}

/** The options, or the usage line for anything else: an unknown flag, a flag twice, a missing or empty value, a word on its own. */
export function parseOptions(argv: readonly string[]): Options | string {
  let values: Partial<Record<"pr" | "remote" | "onto" | "branch" | "title", string[]>>;
  try {
    const each = { type: "string", multiple: true } as const;
    ({ values } = parseArgs({
      args: [...argv],
      options: { pr: each, remote: each, onto: each, branch: each, title: each },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    return USAGE;
  }
  if (Object.values(values).some((given) => given.length !== 1 || given[0] === "")) {
    return USAGE;
  }
  const { pr: [pr] = [], remote: [remote] = [], onto: [onto] = [], branch: [branch] = [], title: [title] = [] } = values;
  return pr === undefined || remote === undefined ? USAGE : { pr, remote, onto: onto ?? DEFAULT_ONTO, branch, title };
}

const ciRun = (env: NodeJS.ProcessEnv): boolean => env.GITHUB_ACTIONS !== undefined && env.GITHUB_ACTIONS !== "";

// An import is a maintainer's act on a pull request they have read: on a runner it would bring in whatever a workflow was handed, read or not.
export function ciProblem(env: NodeJS.ProcessEnv): string | undefined {
  return ciRun(env) ? "GITHUB_ACTIONS is set: an import is run by hand, by a maintainer who has read the pull request, never on a CI runner" : undefined;
}

export function prProblem(pr: string): string | undefined {
  return /^[1-9][0-9]{0,9}$/.test(pr) ? undefined : `--pr: ${quoted(pr)} is not a pull request's number`;
}

// The copy's repository on GitHub over SSH or HTTPS, its owner and name plain words as the copy's push takes them, or, off a CI runner, a local
// repository for a trial. Anything else (another transport, an address carrying an option or a path) is refused before git sees it.
const REMOTE_SHAPES = "git@github.com:<owner>/<repo>.git, https://github.com/<owner>/<repo>.git or (off a CI runner) a file:// repository";
const GITHUB_REMOTE = /^(?:git@github\.com:|https:\/\/github\.com\/)([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)\.git$/;

const fileRepository = (remote: string): string | undefined =>
  remote
    .slice("file://".length)
    .split("/")
    .filter((segment) => segment !== "")
    .at(-1);

export function publicRemoteProblem(remote: string, env: NodeJS.ProcessEnv): string | undefined {
  if (holdsUnsafe(remote)) {
    return `--remote: ${quoted(remote)} holds a control character`;
  }
  if (GITHUB_REMOTE.test(remote) && !remote.includes("..")) {
    return undefined;
  }
  if (remote.startsWith("file://")) {
    if (ciRun(env)) {
      return `--remote: ${quoted(remote)} is a local repository, which a run on a CI runner never reads`;
    }
    return fileRepository(remote) === undefined ? `--remote: ${quoted(remote)} names no repository` : undefined;
  }
  return `--remote: ${quoted(remote)} is not ${REMOTE_SHAPES}`;
}

/** The repository a commit's trailer names the pull request in: `<owner>/<repo>` on GitHub, a local repository's folder name. */
export function repositoryOf(remote: string): string {
  const [, owner, name] = remote.match(GITHUB_REMOTE) ?? [];
  return owner === undefined || name === undefined ? (fileRepository(remote) ?? remote) : `${owner}/${name}`;
}

// What git's own check can't see: a value it would read as an option, a range, or a line of its own. check-ref-format, asked next, sees the rest.
export function refNameProblem(flag: "--branch" | "--onto", name: string): string | undefined {
  if (name.startsWith("-") || name.includes("..") || holdsUnsafe(name)) {
    return `${flag}: ${quoted(name)} is no plain ref name (it starts with -, holds .. or holds a control character)`;
  }
  return undefined;
}

/** The subject as the commit takes it: each control character a space, runs of spaces one, none at either end. */
export function cleanSubject(subject: string): string {
  return [...subject]
    .map((character) => (holdsUnsafe(character) ? " " : character))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

// Refused rather than cut, so the commit's subject is always one somebody read whole.
export function subjectProblem(subject: string): string | undefined {
  if (subject === "") {
    return "is empty";
  }
  const length = [...subject].length;
  return length > SUBJECT_MAX ? `is ${length} characters, over ${SUBJECT_MAX}` : undefined;
}

export interface Identity {
  readonly name: string;
  readonly email: string;
}

// A name and an address become a commit's author and `Co-authored-by:` lines: one line each, nothing that would end the line or open another
// address, so no author can add a line of its own to the commit.
export function identityProblem(who: Identity): string | undefined {
  if (holdsUnsafe(who.name) || holdsUnsafe(who.email)) {
    return "holds a control character";
  }
  if (who.name.trim() === "") {
    return "has no name";
  }
  if (/[<>]/.test(who.name)) {
    return "has < or > in its name";
  }
  return plainAddress(who.email) ? undefined : "has an email address not shaped name@domain";
}

const shownIdentity = (who: Identity): string => `${quoted(who.name)} <${quoted(who.email)}>`;

/** What the commit's message ends with: where the change came from, and who else wrote it. */
export interface Trailers {
  readonly pullRequest: string;
  readonly head: string;
  readonly base: string;
  readonly coAuthors: readonly Identity[];
}

// The contributor's own commit messages stay out: they are text from outside, and a line in them could pass for a trailer this repository reads.
export function commitMessage(subject: string, trailers: Trailers): string {
  if (subject !== cleanSubject(subject) || subjectProblem(subject) !== undefined) {
    throw new Error(`the subject is not one a commit takes: ${quoted(subject)}`);
  }
  if (!(OBJECT_ID.test(trailers.head) && OBJECT_ID.test(trailers.base)) || holdsUnsafe(trailers.pullRequest)) {
    throw new Error("the trailers name no full object ids or hold a control character");
  }
  const bad = trailers.coAuthors.find((who) => identityProblem(who) !== undefined);
  if (bad !== undefined) {
    throw new Error(`a co-author ${identityProblem(bad)}: ${shownIdentity(bad)}`);
  }
  const lines = [
    subject,
    "",
    `Public-Pull-Request: ${trailers.pullRequest}`,
    `Public-Head: ${trailers.head}`,
    `Public-Base: ${trailers.base}`,
    ...trailers.coAuthors.map((who) => `Co-authored-by: ${who.name} <${who.email}>`),
  ];
  return `${lines.join("\n")}\n`;
}

/** The commit of this repository a public commit names as the one its copy was written from: the last such line in its message. */
export function originOf(message: string): string | undefined {
  return [...message.matchAll(ORIGIN_LINE)].at(-1)?.[1];
}

/** One side of a path in a tree: its mode and its object. */
export interface Side {
  readonly mode: string;
  readonly blob: string;
}

/** A path's change between two trees. `path` is decoded with replacement where its bytes are no UTF-8, which `utf8` says. */
export interface TreeChange {
  readonly status: string;
  readonly path: string;
  readonly utf8: boolean;
  readonly before: Side | undefined;
  readonly after: Side | undefined;
}

function nulFields(bytes: Uint8Array): Uint8Array[] {
  const fields: Uint8Array[] = [];
  let at = 0;
  for (let end = bytes.indexOf(0); end !== -1; end = bytes.indexOf(0, at)) {
    fields.push(bytes.subarray(at, end));
    at = end + 1;
  }
  return fields;
}

function decodePath(bytes: Uint8Array): { readonly path: string; readonly utf8: boolean } {
  try {
    return { path: new TextDecoder("utf-8", { fatal: true }).decode(bytes), utf8: true };
  } catch {
    return { path: new TextDecoder().decode(bytes), utf8: false };
  }
}

const side = (mode: string, blob: string): Side | undefined => (/^0+$/.test(mode) ? undefined : { mode, blob });

/** `git diff-tree -r -z --no-renames` in its raw format: `:<mode> <mode> <object> <object> <status>`, then the path, each ended by a NUL. */
export function parseRawDiff(out: Uint8Array): TreeChange[] {
  const fields = nulFields(out);
  const changes: TreeChange[] = [];
  for (let at = 0; at < fields.length; at += 2) {
    const meta = new TextDecoder().decode(fields[at]);
    const [, fromMode = "", toMode = "", fromBlob = "", toBlob = "", status = ""] =
      meta.match(/^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([ADMT])$/) ?? [];
    const pathBytes = fields[at + 1];
    if (status === "" || pathBytes === undefined) {
      throw new Error(`git diff-tree wrote what this can't read: ${quoted(meta)}`);
    }
    changes.push({ status, ...decodePath(pathBytes), before: side(fromMode, fromBlob), after: side(toMode, toBlob) });
  }
  return changes;
}

/** `git ls-tree -r -z`: each file's mode and object, by path. */
export function parseTree(out: Uint8Array): Map<string, Side> {
  const entries = new Map<string, Side>();
  for (const field of nulFields(out)) {
    const line = new TextDecoder().decode(field);
    const tab = line.indexOf("\t");
    const [mode = "", , blob = ""] = line.slice(0, tab).split(" ");
    entries.set(line.slice(tab + 1), { mode, blob });
  }
  return entries;
}

/** The files the copy writes itself rather than taking them from here, by their path there, each with why a change to it can't come back. */
export function writtenByCopy(repoRoot: string): Map<string, string> {
  const written = new Map<string, string>();
  for (const path of licenceFiles(repoRoot, new Date().getUTCFullYear()).keys()) {
    written.set(path, "the copy writes it from tools/src/oss/licences.ts: make the change there");
  }
  for (const [path, from] of Object.entries(PUBLIC_FILES)) {
    written.set(path, `the copy writes it from ${from}: make the change there`);
  }
  for (const path of Object.keys(PRUNED)) {
    written.set(path, "the copy writes it pruned of the lines naming what stays here, so it is not this repository's file: make the change here");
  }
  return written;
}

const SPECIAL_MODES: ReadonlyMap<string, string> = new Map([
  ["120000", "a symbolic link"],
  ["160000", "a submodule"],
]);

// The lists give the reason a maintainer can act on; the last check holds for any path they miss: the pull request's starting point and this
// repository's commit the copy was written from must hold the same file, or nothing (`here` is the path at that commit).
export function pathProblem(change: TreeChange, here: Side | undefined, written: ReadonlyMap<string, string>): string | undefined {
  if (!change.utf8 || holdsUnsafe(change.path)) {
    return "its name holds a control character or bytes that are no UTF-8";
  }
  const writes = written.get(change.path);
  if (writes !== undefined) {
    return writes;
  }
  const verdict = classifyPath(change.path);
  if (!verdict.included) {
    return `the copy doesn't take it: ${verdict.reason}`;
  }
  const special = [change.before, change.after, here].find((each) => each !== undefined && SPECIAL_MODES.has(each.mode));
  if (special !== undefined) {
    return `${SPECIAL_MODES.get(special.mode)} on one side (mode ${special.mode}), which an import never brings in`;
  }
  return change.before?.blob === here?.blob ? undefined : "the file differs between the two repositories at the baseline";
}

/** Every file and folder name of a tree by its lowercase form, so a name that differs from one of them in letter case alone can be told. */
export function namesByFold(paths: Iterable<string>): Map<string, string> {
  const names = new Map<string, string>();
  for (const path of paths) {
    for (let end = path.indexOf("/"); ; end = path.indexOf("/", end + 1)) {
      const name = end === -1 ? path : path.slice(0, end);
      if (!names.has(name.toLowerCase())) {
        names.set(name.toLowerCase(), name);
      }
      if (end === -1) {
        break;
      }
    }
  }
  return names;
}

// The path rules read letter case as git does, a disk on Windows or macOS doesn't: docs/PLAN/x passes them and is written into docs/plan here.
export function caseClash(path: string, names: ReadonlyMap<string, string>): string | undefined {
  for (let end = path.indexOf("/"); ; end = path.indexOf("/", end + 1)) {
    const name = end === -1 ? path : path.slice(0, end);
    const known = names.get(name.toLowerCase());
    if (known !== undefined && known !== name) {
      return `${escaped(name)} differs in letter case alone from ${escaped(known)} here, which a disk that ignores case would write into`;
    }
    if (end === -1) {
      return undefined;
    }
  }
}

/** Every path that can't come in, each with its reason, or the refusal of a pull request that changes nothing. */
export function pathRefusals(changes: readonly TreeChange[], here: ReadonlyMap<string, Side>, written: ReadonlyMap<string, string>): string[] {
  if (changes.length === 0) {
    return ["the pull request changes nothing against its base: there is nothing to bring in"];
  }
  const names = namesByFold(here.keys());
  const refused = changes.flatMap((change) => {
    const problem = pathProblem(change, here.get(change.path), written) ?? caseClash(change.path, names);
    return problem === undefined ? [] : [`${escaped(change.path)}: ${problem}`];
  });
  return refused.length === 0 ? [] : [`the pull request changes what an import can't bring in, so none of it comes in:\n${refused.join("\n")}`];
}

/** A commit of the pull request: its id, its author and its subject. */
export interface Authored extends Identity {
  readonly commit: string;
  readonly subject: string;
}

/** `git rev-list --no-commit-header --format=%H%x00%an%x00%ae%x00%s`: one commit a line, as no field can hold a line break. */
export function parseAuthored(out: string): Authored[] | string {
  const commits: Authored[] = [];
  for (const line of out.split("\n").filter((each) => each !== "")) {
    const [commit = "", name = "", email = "", subject = "", ...more] = line.split("\0");
    if (!OBJECT_ID.test(commit) || more.length > 0) {
      return `a commit of the pull request has an author or subject this can't read: ${quoted(line)}`;
    }
    commits.push({ commit, name, email, subject });
  }
  return commits;
}

/** The commit's author and co-authors, or why they can't be. */
export interface Authorship {
  readonly author: Identity;
  readonly coAuthors: readonly Identity[];
}

// The head commit's author writes the commit; every other address among the pull request's commits is a co-author once, oldest first.
export function authorship(commits: readonly Authored[], head: string): Authorship | string[] {
  const refused = commits.flatMap((commit) => {
    const problem = identityProblem(commit);
    return problem === undefined ? [] : [`the author of ${commit.commit}, ${shownIdentity(commit)}, ${problem}`];
  });
  const last = commits.find((commit) => commit.commit === head);
  if (last === undefined) {
    refused.push(`the pull request's head ${head} is none of its own commits`);
  }
  if (refused.length > 0 || last === undefined) {
    return refused;
  }
  const seen = new Set([addressKey(last.email)]);
  const coAuthors = commits.flatMap((commit) => {
    const key = addressKey(commit.email);
    if (seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [{ name: commit.name, email: commit.email }];
  });
  return { author: { name: last.name, email: last.email }, coAuthors };
}

// Every address among the pull request's commits (its commit's author and co-authors) must be under a record for the text as it is now, whatever
// the case of its A to Z. No option skips it: the agreement is what lets the change be licensed as CONTRIBUTING.md says.
export function agreementRefusals(authors: readonly Identity[], signers: readonly Signer[], pr: string, version: number = CLA_VERSION): string[] {
  const seen = new Set<string>();
  const missing = authors.flatMap((each) => {
    const agreed = agreedVersion(each.email, signers);
    if (agreed === version || seen.has(addressKey(each.email))) {
      return [];
    }
    seen.add(addressKey(each.email));
    return [`${shownIdentity(each)}: ${agreed === undefined ? "no record of an agreement" : `the record is for version ${agreed} of its text`}`];
  });
  if (missing.length === 0) {
    return [];
  }
  return [
    [
      `these authors of the pull request have no record of agreeing to the contributor agreement (${PUBLIC_CLA}, version ${version}), so none of it comes in:`,
      ...missing,
      "each ticks the box in the pull request's form, or writes its sentence in a comment there; a maintainer who has seen it records it with",
      `pnpm oss:signer --pr ${pr} --remote <the same> --login <their GitHub login>, and commits what that writes in ${SIGNERS_FILE}`,
    ].join("\n"),
  ];
}

/** The commit's subject: the maintainer's `--title`, else the subject of a pull request's one commit. */
export function subjectFor(title: string | undefined, commits: readonly Authored[]): { readonly subject: string } | string {
  const [only, ...more] = commits;
  const from = title ?? (more.length === 0 ? only?.subject : undefined);
  if (from === undefined) {
    return `the pull request has ${commits.length} commits: give the commit's subject with --title`;
  }
  const subject = cleanSubject(from);
  const problem = subjectProblem(subject);
  if (problem === undefined) {
    return { subject };
  }
  return title === undefined ? `the subject of the pull request's commit ${problem}: give one with --title` : `--title ${problem}`;
}

const shown = (args: readonly string[]): string => args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");

interface Ran {
  readonly status: number;
  readonly out: Buffer;
  readonly err: string;
}

/** One git command, never through a shell; a throw naming it with git's own words for an exit `allowed` doesn't list. */
function git(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, allowed: readonly number[] = [0], input?: Uint8Array | string): Ran {
  const run = spawnSync("git", args, { cwd, env, input, maxBuffer: 1024 * 1024 * 1024 });
  if (run.error !== undefined) {
    throw new Error(`git ${shown(args)} didn't start (${run.error.message})`);
  }
  if (run.status === null || !allowed.includes(run.status)) {
    const how = run.status === null ? `signal ${run.signal}` : `exit ${run.status}`;
    throw new Error(`git ${shown(args)} failed (${how}): ${`${run.stderr.toString("utf8")}${run.stdout.toString("utf8")}`.trim()}`);
  }
  return { status: run.status, out: run.stdout, err: run.stderr.toString("utf8") };
}

const output = (ran: Ran): string => ran.out.toString("utf8").trim();

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// The caller's own config and committer stay, as the fetch needs their credentials and the commit their name; the variables git ties to one
// repository (a hook's GIT_DIR or GIT_INDEX_FILE) and any author go.
export function importGitEnv(env: NodeJS.ProcessEnv, local: readonly string[]): NodeJS.ProcessEnv {
  const dropped = new Set([...local, "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE"]);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !dropped.has(name)));
}

export function localVariables(cwd: string, env: NodeJS.ProcessEnv): string[] {
  return output(git(["rev-parse", "--local-env-vars"], cwd, copyGitEnv(env))).split("\n");
}

/** A pull request of the copy's repository: its number there, and the remote that repository is fetched from. */
export interface PullRequestAt {
  readonly pr: string;
  readonly remote: string;
}

/** What a run starts from once nothing refuses it. */
interface Start extends PullRequestAt {
  readonly repository: string;
  readonly onto: string;
  readonly ontoCommit: string;
  readonly branch: string;
  readonly title: string | undefined;
  readonly signers: readonly Signer[];
}

function refName(flag: "--branch" | "--onto", name: string, cwd: string, env: NodeJS.ProcessEnv): string | undefined {
  const plain = refNameProblem(flag, name);
  if (plain !== undefined) {
    return plain;
  }
  // `--branch` reads @{-1} as the branch checked out before: only a name it gives back as it is is a name.
  const checked = git(["check-ref-format", "--branch", name], cwd, env, [0, 1, 128]);
  return checked.status === 0 && output(checked) === name ? undefined : `${flag}: ${quoted(name)} is no valid ref name to git`;
}

function branchProblem(branch: string, cwd: string, env: NodeJS.ProcessEnv): string | undefined {
  const problem = refName("--branch", branch, cwd, env);
  if (problem !== undefined) {
    return problem;
  }
  const exists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd, env, [0, 1]).status === 0;
  return exists ? `--branch: ${branch} already exists: name another, or delete it first` : undefined;
}

function ontoOf(onto: string, cwd: string, env: NodeJS.ProcessEnv): { readonly commit: string } | string {
  const problem = refName("--onto", onto, cwd, env);
  if (problem !== undefined) {
    return problem;
  }
  const resolved = git(["rev-parse", "--verify", "--quiet", `${onto}^{commit}`], cwd, env, [0, 1, 128]);
  return resolved.status === 0 ? { commit: output(resolved) } : `--onto: ${onto} is no commit here (fetch origin first?)`;
}

// The record of who agreed, read in the checkout the run starts in, whose tracked files hold no change of their own.
function signersOf(cwd: string): Signer[] | string {
  try {
    return readSigners(cwd);
  } catch (error) {
    return said(error);
  }
}

/** Why the run can't start, all said at once and before anything is fetched, so one try names every fix; or what it starts from. */
function ready(options: Options, env: NodeJS.ProcessEnv, gitEnv: NodeJS.ProcessEnv, cwd: string): Start | string[] {
  const pr = prProblem(options.pr);
  // The default names the pull request's number, so it is judged only once that is one.
  const branch = options.branch ?? (pr === undefined ? `lane/import-${options.pr}` : undefined);
  const title = options.title === undefined ? undefined : cleanSubject(options.title);
  const titled = title === undefined ? undefined : subjectProblem(title);
  const changes = git(["status", "--porcelain", "--untracked-files=no"], cwd, gitEnv).out.toString("utf8").trimEnd();
  const onto = ontoOf(options.onto, cwd, gitEnv);
  const signers = signersOf(cwd);
  const refused = [
    ciProblem(env),
    pr,
    publicRemoteProblem(options.remote, env),
    titled === undefined ? undefined : `--title ${titled}`,
    changes === "" ? undefined : `commit or drop these first, so the import's branch starts clean and nothing of yours goes into it:\n${changes}`,
    branch === undefined ? undefined : branchProblem(branch, cwd, gitEnv),
    typeof onto === "string" ? onto : undefined,
    typeof signers === "string" ? signers : undefined,
  ].filter((problem) => problem !== undefined);
  if (refused.length > 0 || branch === undefined || typeof onto === "string" || typeof signers === "string") {
    return refused;
  }
  const { remote } = options;
  return { pr: options.pr, remote, repository: repositoryOf(remote), onto: options.onto, ontoCommit: onto.commit, branch, title, signers };
}

/** Where the remote's two refs are fetched to for the run alone: its main and the pull request's head. */
export function importRefs(pr: string): { readonly main: string; readonly head: string } {
  return { main: `refs/oss-import/${pr}/main`, head: `refs/oss-import/${pr}/head` };
}

// Objects are checked as they arrive, as the remote is outside; no tag, no submodule and no FETCH_HEAD comes with them.
function fetchPublic(start: PullRequestAt, cwd: string, env: NodeJS.ProcessEnv): void {
  const refs = importRefs(start.pr);
  const refspecs = [`+refs/heads/main:${refs.main}`, `+refs/pull/${start.pr}/head:${refs.head}`];
  const options = ["--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules"];
  git(["-c", "fetch.fsckObjects=true", "fetch", ...options, "--", start.remote, ...refspecs], cwd, env);
}

/** The pull request's head, and where it starts on the public main. */
interface Span {
  readonly head: string;
  readonly base: string;
}

/** A pull request's span, and the commit of this repository the copy at its start was written from. */
interface Found extends Span {
  readonly origin: string;
}

function messageOf(commit: string, cwd: string, env: NodeJS.ProcessEnv): string {
  const raw = git(["cat-file", "commit", commit], cwd, env).out.toString("utf8");
  const body = raw.indexOf("\n\n");
  return body === -1 ? "" : raw.slice(body + 2);
}

// The baseline must be a commit of this repository's own history, not one the fetch just brought: a line naming one of the public repository's
// own commits would make the public files their own baseline.
function baselineProblem(origin: string, cwd: string, env: NodeJS.ProcessEnv): string | undefined {
  if (git(["cat-file", "-e", `${origin}^{commit}`], cwd, env, [0, 1, 128]).status !== 0) {
    return `the public main's copy was written from ${origin}, which this repository doesn't have: fetch origin, then run it again`;
  }
  const outside = output(git(["rev-list", "--max-count=1", origin, "--not", "--exclude=refs/oss-import/*", "--all"], cwd, env));
  return outside === ""
    ? undefined
    : `the public main names ${origin} as the commit its copy was written from, which is no commit of this repository's own history`;
}

function spanOf(pr: string, cwd: string, env: NodeJS.ProcessEnv): Span | string {
  const refs = importRefs(pr);
  const head = output(git(["rev-parse", "--verify", `${refs.head}^{commit}`], cwd, env));
  const merged = git(["merge-base", refs.main, head], cwd, env, [0, 1]);
  return merged.status === 0
    ? { head, base: output(merged) }
    : `the pull request's head ${head} shares no history with the public repository's main: it can't say what it changed`;
}

function baseline(start: Start, cwd: string, env: NodeJS.ProcessEnv): Found | string {
  const span = spanOf(start.pr, cwd, env);
  if (typeof span === "string") {
    return span;
  }
  const { head, base } = span;
  const marked = output(git(["rev-list", "--first-parent", "--max-count=1", "--extended-regexp", `--grep=${ORIGIN_GREP}`, base], cwd, env));
  const origin = marked === "" ? undefined : originOf(messageOf(marked, cwd, env));
  if (origin === undefined) {
    return `nothing on the public main from the pull request's base ${base} back has a line GitOrigin-RevId: <id> naming where its files came from`;
  }
  const problem = baselineProblem(origin, cwd, env);
  return problem ?? { head, base, origin };
}

/** What the commit is made from once nothing refuses it. */
interface Plan extends Found, Authorship {
  readonly message: string;
  readonly patch: Buffer;
}

function commitsOf(found: Span, cwd: string, env: NodeJS.ProcessEnv): Authored[] | string {
  const format = "--format=%H%x00%an%x00%ae%x00%s";
  return parseAuthored(output(git(["rev-list", "--reverse", "--no-commit-header", format, found.head, `^${found.base}`], cwd, env)));
}

// Every refusal of the paths, the authors, their agreement and the subject at once, so one try names every fix.
function plan(start: Start, found: Found, cwd: string, env: NodeJS.ProcessEnv): Plan | string[] {
  const changes = parseRawDiff(git(["diff-tree", "-r", "-z", "--no-renames", "--ignore-submodules=none", found.base, found.head], cwd, env).out);
  const here = parseTree(git(["ls-tree", "-r", "-z", "--full-tree", found.origin], cwd, env).out);
  const paths = pathRefusals(changes, here, writtenByCopy(fileURLToPath(new URL("../../../", import.meta.url))));
  const commits = commitsOf(found, cwd, env);
  if (typeof commits === "string") {
    return [...paths, commits];
  }
  const authors = authorship(commits, found.head);
  // An author the commit can't name is refused as such; the others are still held to the record, so one try names everyone who has to act.
  const writable = commits.filter((commit) => identityProblem(commit) === undefined);
  const people = [...(Array.isArray(authors) ? authors : []), ...agreementRefusals(writable, start.signers, start.pr)];
  const subject = subjectFor(start.title, commits);
  if (paths.length > 0 || Array.isArray(authors) || people.length > 0 || typeof subject === "string") {
    return [...paths, ...people, ...(typeof subject === "string" ? [subject] : [])];
  }
  const message = commitMessage(subject.subject, { pullRequest: `${start.repository}#${start.pr}`, head: found.head, base: found.origin, ...authors });
  // Fixed prefixes and no textconv, external diff or colour, whatever the caller's config says: the patch is the trees' change and nothing else.
  const diff = ["diff", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"];
  return { ...found, ...authors, message, patch: git([...diff, found.base, found.head], cwd, env).out };
}

/** The branch checked out, or none (a detached HEAD), and the commit. */
interface Checkout {
  readonly branch: string | undefined;
  readonly head: string;
}

function checkoutOf(cwd: string, env: NodeJS.ProcessEnv): Checkout {
  const symbolic = git(["symbolic-ref", "--quiet", "HEAD"], cwd, env, [0, 1]);
  const branch = symbolic.status === 0 ? output(symbolic).replace(/^refs\/heads\//, "") : undefined;
  return { branch, head: output(git(["rev-parse", "--verify", "HEAD"], cwd, env)) };
}

// The checkout as it was before the run: the tree had no change of its own (ready refused one), so a hard reset drops only what the apply wrote.
function restore(before: Checkout, branch: string, cwd: string, env: NodeJS.ProcessEnv): void {
  if (checkoutOf(cwd, env).branch === branch) {
    git(["reset", "--quiet", "--hard"], cwd, env);
    git(before.branch === undefined ? ["switch", "--quiet", "--detach", before.head] : ["switch", "--quiet", before.branch], cwd, env);
  }
  if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd, env, [0, 1]).status === 0) {
    git(["branch", "--quiet", "-D", branch], cwd, env);
  }
}

function restoreAfter(error: unknown, before: Checkout, branch: string, cwd: string, env: NodeJS.ProcessEnv): Error {
  try {
    restore(before, branch, cwd, env);
  } catch (failed) {
    return new Error(`${said(error)}; putting the checkout back failed too: ${said(failed)}`, { cause: error });
  }
  return error instanceof Error ? error : new Error(said(error));
}

function say(line: string): void {
  console.log(`oss-import: ${logged(line)}`);
}

function complain(what: string, lines: readonly string[]): void {
  for (const line of lines) {
    console.error(`${what}: ${logged(line)}`);
  }
}

/** Every line after a message's first indented, and anything from outside that could steer a terminal shown as an escape. */
export function logged(message: string): string {
  return message
    .split(/\r\n|\n/)
    .map(escaped)
    .join("\n  ");
}

function conflicted(cwd: string, env: NodeJS.ProcessEnv): string[] {
  const unmerged = nulFields(git(["ls-files", "-u", "-z"], cwd, env).out).map((entry) => new TextDecoder().decode(entry).split("\t").slice(1).join("\t"));
  return [...new Set(unmerged)];
}

/** The branch made, the patch applied three ways and the commit made, or the checkout put back as it was: 0, 1 for a refusal, 2 for a conflict. */
function bringIn(start: Start, planned: Plan, cwd: string, env: NodeJS.ProcessEnv): number {
  const before = checkoutOf(cwd, env);
  try {
    git(["switch", "--quiet", "--no-track", "-c", start.branch, start.ontoCommit], cwd, env);
    const applied = git(["apply", "--3way", "--index", "--whitespace=nowarn"], cwd, env, [0, 1, 128], planned.patch);
    if (applied.status !== 0) {
      const files = conflicted(cwd, env);
      restore(before, start.branch, cwd, env);
      const which = files.length > 0 ? files.join("\n") : applied.err.trim();
      complain("oss-import", [
        `the pull request doesn't apply cleanly onto ${start.onto} (${start.ontoCommit}); nothing was changed here:\n${which}`,
        "it needs rebasing on the public repository's current main first",
      ]);
      return 2;
    }
    if (git(["diff-index", "--cached", "--quiet", "HEAD", "--"], cwd, env, [0, 1]).status === 0) {
      restore(before, start.branch, cwd, env);
      complain("oss-import refused", [`${start.onto} already holds every change the pull request makes: there is nothing to commit`]);
      return 1;
    }
    const author = { GIT_AUTHOR_NAME: planned.author.name, GIT_AUTHOR_EMAIL: planned.author.email };
    git(["commit", "--quiet", "--cleanup=verbatim", "--file=-"], cwd, { ...env, ...author }, [0], planned.message);
  } catch (error) {
    throw restoreAfter(error, before, start.branch, cwd, env);
  }
  const commit = output(git(["rev-parse", "--verify", "HEAD"], cwd, env));
  const files = parseRawDiff(git(["diff-tree", "-r", "-z", "--no-renames", start.ontoCommit, commit], cwd, env).out);
  say(`${start.branch} is ${commit}: ${start.repository}#${start.pr} (its head ${planned.head}) on ${start.onto} (${start.ontoCommit})`);
  say(`the files it changes:\n${files.map((file) => `${file.status} ${file.path}`).join("\n")}`);
  say(`next: the usual pull request of ${start.branch} into dev; the public pull request isn't merged there, the next push of the copy carries the change`);
  return 0;
}

function importFrom(start: Start, cwd: string, env: NodeJS.ProcessEnv): number {
  fetchPublic(start, cwd, env);
  const found = baseline(start, cwd, env);
  if (typeof found === "string") {
    complain("oss-import refused", [found]);
    return 1;
  }
  const planned = plan(start, found, cwd, env);
  if (Array.isArray(planned)) {
    complain("oss-import refused", planned);
    return 1;
  }
  say(`${start.repository}#${start.pr} at ${found.head} starts from the public main's ${found.base}, written from ${found.origin} here`);
  return bringIn(start, planned, cwd, env);
}

// The refs are the run's alone: whatever happened, none outlives it.
function dropRefs(pr: string, cwd: string, env: NodeJS.ProcessEnv): void {
  const failed = Object.values(importRefs(pr)).flatMap((ref) => {
    try {
      git(["update-ref", "-d", ref], cwd, env);
      return [];
    } catch (error) {
      return [said(error)];
    }
  });
  if (failed.length > 0) {
    throw new Error(failed.join("; "));
  }
}

/** A pull request's commits, oldest first, fetched and read as an import does and with nothing of the fetch left behind, or why they can't be read. */
export function pullRequestCommits(start: PullRequestAt, cwd: string, env: NodeJS.ProcessEnv): Authored[] | string {
  let commits: Authored[] | string;
  try {
    fetchPublic(start, cwd, env);
    const span = spanOf(start.pr, cwd, env);
    commits = typeof span === "string" ? span : commitsOf(span, cwd, env);
  } catch (error) {
    throw dropAfter(error, start.pr, cwd, env);
  }
  dropRefs(start.pr, cwd, env);
  return commits;
}

function dropAfter(error: unknown, pr: string, cwd: string, env: NodeJS.ProcessEnv): Error {
  try {
    dropRefs(pr, cwd, env);
  } catch (failed) {
    return new Error(`${said(error)}; the run's refs under refs/oss-import/${pr}/ stay: ${said(failed)}`, { cause: error });
  }
  return error instanceof Error ? error : new Error(said(error));
}

export function main(argv: readonly string[], env: NodeJS.ProcessEnv, source: string): number {
  const options = parseOptions(argv);
  if (typeof options === "string") {
    console.error(options);
    return 2;
  }
  let gitEnv: NodeJS.ProcessEnv;
  let start: Start | string[];
  try {
    gitEnv = importGitEnv(env, localVariables(source, env));
    start = ready(options, env, gitEnv, source);
  } catch (error) {
    complain("oss-import", [said(error)]);
    return 1;
  }
  if (Array.isArray(start)) {
    complain("oss-import refused", start);
    return 1;
  }
  try {
    return importFrom(start, source, gitEnv);
  } catch (error) {
    complain("oss-import", [said(error)]);
    return 1;
  } finally {
    try {
      dropRefs(start.pr, source, gitEnv);
    } catch (error) {
      complain("oss-import", [`the run's refs under refs/oss-import/${start.pr}/ stay: ${said(error)}`]);
    }
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), process.env, fileURLToPath(new URL("../../../", import.meta.url)));
}
