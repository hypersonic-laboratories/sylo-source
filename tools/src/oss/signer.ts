import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { addressKey, CLA_VERSION, formatSigners, loginProblem, type Recorded, readSigners, recorded, SIGNERS_FILE, type Signer } from "./agreement.ts";
import { type Authored, ciProblem, importGitEnv, localVariables, logged, prProblem, publicRemoteProblem, pullRequestCommits, repositoryOf } from "./import.ts";
import { plainAddress, quoted } from "./outside-text.ts";

// node tools/src/oss/signer.ts --pr <n> --remote <the copy's repository> --login <GitHub login>: records that this person agreed to the contributor
// agreement in that pull request, run by a maintainer who has seen them agree there. docs/ops/ci.md, "Bringing in a pull request from the public copy".

export const USAGE = [
  "usage: node tools/src/oss/signer.ts --pr <number>",
  "--remote <git@github.com:<owner>/<repo>.git, https://github.com/<owner>/<repo>.git, or off a CI runner file://>",
  "--login <the GitHub login that agreed there> [--address <an author address of the pull request's commits> ...]",
].join(" ");

export interface Options {
  readonly pr: string;
  readonly remote: string;
  readonly login: string;
  readonly addresses: readonly string[];
}

/** The options, or the usage line for anything else: an unknown flag, a missing or empty value, a word on its own, any flag but --address twice. */
export function parseOptions(argv: readonly string[]): Options | string {
  let values: Partial<Record<"pr" | "remote" | "login" | "address", string[]>>;
  try {
    const each = { type: "string", multiple: true } as const;
    ({ values } = parseArgs({ args: [...argv], options: { pr: each, remote: each, login: each, address: each }, strict: true, allowPositionals: false }));
  } catch {
    return USAGE;
  }
  const { pr = [], remote = [], login = [], address = [] } = values;
  const once = [pr, remote, login].every((given) => given.length === 1);
  const [prGiven = "", remoteGiven = "", loginGiven = ""] = [pr[0], remote[0], login[0]];
  if (!once || [prGiven, remoteGiven, loginGiven, ...address].includes("")) {
    return USAGE;
  }
  return { pr: prGiven, remote: remoteGiven, login: loginGiven, addresses: address };
}

// What this login agreed under: the pull request's one author address, or those --address names among several. An address is never guessed for
// a login, as the record then says a person agreed who only shared a pull request with one who did.
export function addressesFor(commits: readonly Pick<Authored, "email">[], named: readonly string[]): string[] | string {
  const authors = [...new Set(commits.map((commit) => addressKey(commit.email)))];
  const [only, ...more] = authors;
  if (only === undefined) {
    return "the pull request has no commit of its own on top of the public main, so no author address to record";
  }
  const wanted = [...new Set(named.map(addressKey))];
  const strangers = wanted.filter((address) => !authors.includes(address));
  if (strangers.length > 0) {
    return `--address: ${strangers.map(quoted).join(", ")} wrote none of the pull request's commits, whose authors are ${authors.map(quoted).join(", ")}`;
  }
  if (wanted.length === 0 && more.length > 0) {
    return [
      `the pull request's commits have ${authors.length} author addresses, so say which are this login's with --address, once for each:`,
      ...authors.map(quoted),
      "another author agrees for themselves, in a comment on the pull request, and is recorded under their own login",
    ].join("\n");
  }
  const mine = wanted.length === 0 ? [only] : wanted;
  const odd = mine.filter((address) => !plainAddress(address));
  return odd.length === 0 ? mine : `${odd.map(quoted).join(", ")} is no address shaped name@domain on one line, so the record can't hold it`;
}

function say(line: string): void {
  console.log(`oss-signer: ${logged(line)}`);
}

function refuse(lines: readonly string[]): number {
  for (const line of lines) {
    console.error(`oss-signer refused: ${logged(line)}`);
  }
  return 1;
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The record as the checkout holds it and git's environment for the fetch, or everything that stops the run before it fetches, said at once. */
function ready(options: Options, env: NodeJS.ProcessEnv, source: string): { readonly signers: Signer[]; readonly gitEnv: NodeJS.ProcessEnv } | string[] {
  const pr = prProblem(options.pr);
  const login = loginProblem(options.login);
  let signers: Signer[] | string;
  try {
    signers = readSigners(source);
  } catch (error) {
    signers = said(error);
  }
  const refused = [
    // An agreement is recorded by the person who saw it given: on a runner it would record whatever a workflow was handed.
    ciProblem(env) === undefined
      ? undefined
      : "GITHUB_ACTIONS is set: an agreement is recorded by hand, by a maintainer who has seen it given, never on a CI runner",
    pr,
    publicRemoteProblem(options.remote, env),
    login === undefined ? undefined : `--login: ${quoted(options.login)} ${login}`,
    ...options.addresses.map((address) => (plainAddress(address) ? undefined : `--address: ${quoted(address)} is no address shaped name@domain on one line`)),
    typeof signers === "string" ? signers : undefined,
  ].filter((problem) => problem !== undefined);
  if (refused.length > 0 || typeof signers === "string") {
    return refused;
  }
  return { signers, gitEnv: importGitEnv(env, localVariables(source, env)) };
}

/** 0 once the record holds the agreement (written, or there already), 1 for a refusal, 2 for options it can't read. The day is `now`'s, in UTC. */
export function main(argv: readonly string[], env: NodeJS.ProcessEnv, source: string, now: Date = new Date()): number {
  const options = parseOptions(argv);
  if (typeof options === "string") {
    console.error(options);
    return 2;
  }
  let next: Recorded | string;
  try {
    const start = ready(options, env, source);
    if (Array.isArray(start)) {
      return refuse(start);
    }
    const commits = pullRequestCommits(options, source, start.gitEnv);
    const addresses = typeof commits === "string" ? commits : addressesFor(commits, options.addresses);
    const agreement = { login: options.login, pullRequest: Number(options.pr), day: now.toISOString().slice(0, "YYYY-MM-DD".length) };
    next = typeof addresses === "string" ? addresses : recorded(start.signers, { ...agreement, addresses });
  } catch (error) {
    console.error(`oss-signer: ${logged(said(error))}`);
    return 1;
  }
  if (typeof next === "string") {
    return refuse([next]);
  }
  const entry = formatSigners([next.entry]).trimEnd();
  if (!next.changed) {
    say(`${SIGNERS_FILE} already holds this agreement, so nothing was written:\n${entry}`);
    return 0;
  }
  mkdirSync(dirname(join(source, SIGNERS_FILE)), { recursive: true });
  writeFileSync(join(source, SIGNERS_FILE), formatSigners(next.signers));
  const where = `${repositoryOf(options.remote)}#${options.pr}`;
  say(`${next.entry.login}'s agreement to version ${CLA_VERSION} of the contributor agreement is recorded from ${where}; ${SIGNERS_FILE} now holds:\n${entry}`);
  say("nothing else was changed and nothing is committed");
  say("next: commit it on a branch and open the usual pull request into dev; an import run from a checkout holding that commit takes their commits");
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), process.env, fileURLToPath(new URL("../../../", import.meta.url)));
}
