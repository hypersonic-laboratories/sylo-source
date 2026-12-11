// THE PUBLISH CHECK (hub spec, rules 17 and 18; SIGNING.md): the one place a community version is allowed into what the signer signs. A version is published only when
//  1. it has a report.json that says the checks passed and whose hashes are exactly those of the folder's bytes (and of `entry.json` and what sits beside it),
//  2. it was merged: by a pull request whose audited head is the report's, or by a maintainer,
//  3. when it is sensitive (the signer recomputes that itself), by a person other than its owner, or a withdrawal, the merge was by a GitHub id on the host's pinned
//     maintainer list, which only root can change.
// Everything the check reads about GitHub comes through `Forge`, and every decision it takes is here, so a bot that is wrong or hostile can say nothing that gets a version signed.

import { type CommunityEntry, type CommunityVersion, type Kind, REPORT_FILES } from "./community.ts";
import { hashProblems, type Report, readReport } from "./report.ts";
import { type Judged, judge } from "./sensitivity.ts";

export interface Pull {
  readonly number: number;
  readonly merged: boolean;
  /** The commit the merge made on `main`. */
  readonly mergeCommit: string | null;
  readonly mergedById: number | null;
  readonly authorId: number;
  readonly authorLogin: string;
  /** The head the pull request has now. */
  readonly headSha: string;
}

export interface Forge {
  /** The pull requests GitHub says a commit of `main` belongs to. */
  pullsOf(sha: string): Promise<readonly Pull[]>;
  /** The GitHub account a commit is by, for one pushed to `main` directly. */
  commitAuthor(sha: string): Promise<{ readonly id: number; readonly login: string } | undefined>;
}

/** What git says of the checkout's history (the signer's own clone of `main`). */
export interface History {
  /** The commit that first added `path` (a folder), oldest first. */
  introducedBy(path: string): string | undefined;
  /** The commit that first added any version folder under `entryPath`, even one deleted since: the one that made the entry's owner. */
  firstVersionBy(entryPath: string): string | undefined;
  /** The commits after `sha` on `main` that touched `path` (a deletion included) other than in the files matching `ignore` (git globs), oldest first. */
  changedAfter(sha: string, path: string, ignore: readonly string[]): readonly string[];
  /** Every commit that touched `community/withdrawn.json`, oldest first. */
  withdrawalCommits(): readonly string[];
  /** `community/withdrawn.json` as it was at `sha`. */
  withdrawnAt(sha: string): Uint8Array | undefined;
}

export interface Accepted {
  readonly entry: CommunityEntry;
  readonly version: CommunityVersion;
  readonly report: Report;
  readonly review: "checked" | "maintainer";
  readonly author: string;
}

export interface Refusal {
  readonly kind: Kind;
  readonly entry: string;
  readonly version: number;
  readonly why: string;
}

export interface PublishInput {
  readonly entries: readonly CommunityEntry[];
  /** The GitHub ids on the host's pinned list (`/etc/hub-signer/maintainers.json`). */
  readonly maintainers: ReadonlySet<number>;
  readonly forge: Forge;
  readonly history: History;
}

export interface Withdrawal {
  readonly entry: string;
  readonly version: number;
  readonly why: string;
}

export interface Checked {
  readonly accepted: readonly Accepted[];
  readonly refused: readonly Refusal[];
  /** The withdrawals that come from verified commits only. */
  readonly withdrawals: readonly Withdrawal[];
  readonly unverifiedWithdrawalCommits: readonly string[];
}

/** The files a report covers: the version's, and the entry's own (`entry.json` and what sits beside it), the latter under `.entry/`. */
export function coveredFiles(entry: CommunityEntry, version: CommunityVersion): Map<string, Uint8Array> {
  const covered = new Map<string, Uint8Array>(version.files);
  covered.set(".entry/entry.json", entry.entry);
  for (const [name, bytes] of entry.entryFiles) {
    covered.set(`.entry/${name}`, bytes);
  }
  return covered;
}

const WITHDRAWAL_WHY: readonly string[] = ["security", "broken", "retired"];

/** `community/withdrawn.json`'s items, or nothing for a file that is not a list of `{ entry, version, why }`. */
export function parseWithdrawals(bytes: Uint8Array | undefined): Withdrawal[] | undefined {
  if (bytes === undefined) {
    return [];
  }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    if (!Array.isArray(value)) {
      return undefined;
    }
    const out: Withdrawal[] = [];
    for (const item of value as (Record<string, unknown> | null)[]) {
      if (
        item === null ||
        typeof item !== "object" ||
        typeof item.entry !== "string" ||
        !Number.isInteger(item.version) ||
        !WITHDRAWAL_WHY.includes(String(item.why))
      ) {
        return undefined;
      }
      out.push({ entry: item.entry, version: item.version as number, why: item.why as string });
    }
    return out;
  } catch {
    return undefined;
  }
}

interface Merge {
  readonly pull: Pull | undefined;
  readonly mergedBy: number | undefined;
  readonly authorId: number | undefined;
  readonly authorLogin: string;
}

/** Who merged a commit of `main` and who wrote it: the pull request that made it, or for a push to `main` the account that pushed. Nothing when neither is known. */
async function mergeOf(forge: Forge, sha: string): Promise<Merge> {
  const pulls = (await forge.pullsOf(sha)).filter((each) => each.merged && each.mergeCommit === sha);
  const pull = pulls[0];
  if (pulls.length > 1) {
    return { pull: undefined, mergedBy: undefined, authorId: undefined, authorLogin: "" };
  }
  if (pull !== undefined) {
    return { pull, mergedBy: pull.mergedById ?? undefined, authorId: pull.authorId, authorLogin: pull.authorLogin };
  }
  const pushed = await forge.commitAuthor(sha);
  return { pull: undefined, mergedBy: pushed?.id, authorId: pushed?.id, authorLogin: pushed?.login ?? "" };
}

/** The withdrawals of the longest run of commits, oldest first, each of which a maintainer pushed or merged: a later commit that none did is ignored and reported. */
async function verifiedWithdrawals(input: PublishInput): Promise<{ list: Withdrawal[]; unverified: string[] }> {
  const commits = input.history.withdrawalCommits();
  let last: string | undefined;
  for (const [at, sha] of commits.entries()) {
    const { mergedBy } = await mergeOf(input.forge, sha);
    if (mergedBy === undefined || !input.maintainers.has(mergedBy)) {
      return { list: parse(last), unverified: commits.slice(at) };
    }
    last = sha;
  }
  return { list: parse(last), unverified: [] };

  function parse(sha: string | undefined): Withdrawal[] {
    return sha === undefined ? [] : (parseWithdrawals(input.history.withdrawnAt(sha)) ?? []);
  }
}

/** The report of a version, read and matched against the folder's own bytes: the report, or what is wrong. */
function reportOf(entry: CommunityEntry, version: CommunityVersion): Report | string {
  const report = readReport(version.report);
  if (typeof report === "string") {
    return report;
  }
  if (report.entry !== entry.id || report.kind !== entry.kind || report.version !== version.version) {
    return "the report is of another entry or version";
  }
  const different = hashProblems(report, coveredFiles(entry, version));
  return different.length > 0 ? `the report does not match the folder: ${different[0]}` : report;
}

async function checkVersion(
  input: PublishInput,
  entry: CommunityEntry,
  version: CommunityVersion,
  owner: { id: number; login: string } | undefined,
): Promise<Accepted | string> {
  const report = reportOf(entry, version);
  if (typeof report === "string") {
    return report;
  }
  const entryPath = `community/${entry.kind}s/${entry.id}`;
  const folder = `${entryPath}/v${version.version}`;
  const introduced = input.history.introducedBy(folder);
  if (introduced === undefined) {
    return "no commit of main added this version";
  }
  // What is served is what the merge made: a later commit that changed the version, or the entry beside it, is not covered by that merge, and the report is the bot's to write.
  // A change takes a new version folder, merged on its own. Only the bot's report files and the entry's owners record (which it writes with the first report, and no decision here reads) may come later.
  const changed =
    input.history.changedAfter(
      introduced,
      folder,
      REPORT_FILES.map((name) => `${folder}/${name}`),
    ).length > 0 || input.history.changedAfter(introduced, entryPath, [`${entryPath}/v*/**`, `${entryPath}/owners.json`]).length > 0;
  if (changed) {
    return "a commit after the merge that added it changed this version or its entry: publish the change as a new version";
  }
  const { pull, mergedBy, authorId } = await mergeOf(input.forge, introduced);
  if (mergedBy === undefined || authorId === undefined) {
    return "it was not merged by a pull request or pushed by an account GitHub names";
  }
  const byMaintainer = input.maintainers.has(mergedBy);
  // Only a maintainer's merge stands for what a person had to read. An unread merge is only the bot's, and it must be of the head the checks audited.
  if (!byMaintainer) {
    const judged = await judge({ kind: entry.kind, entry: entry.entry, files: coveredFiles(entry, version) });
    const problem = unreadProblem(report, judged, owner?.id === authorId, pull);
    if (problem !== undefined) {
      return problem;
    }
  }
  return { entry, version, report, review: byMaintainer ? "maintainer" : "checked", author: owner?.login ?? "" };
}

/** Why a merge that no maintainer made is not enough, or nothing when it is. */
function unreadProblem(report: Report, judged: Judged, owned: boolean, pull: Pull | undefined): string | undefined {
  if (report.sensitive || judged.sensitive) {
    return `it is sensitive (${judged.reasons[0] ?? "the report says so"}) and no maintainer merged it`;
  }
  if (!owned) {
    return "it is not by the entry's owner and no maintainer merged it";
  }
  return pull === undefined || pull.headSha !== report.head ? "the merged pull request is not the head the checks audited" : undefined;
}

/**
 * The versions the signer may sign. Each entry publishes its highest version that passes (a newer one that fails is refused and the last good one stands), its owner is who
 * wrote the first version it ever had (from history, so deleting that folder changes nothing), and a withdrawn version is never a candidate.
 */
export async function checkCommunity(input: PublishInput): Promise<Checked> {
  const { list: withdrawals, unverified } = await verifiedWithdrawals(input);
  const accepted: Accepted[] = [];
  const refused: Refusal[] = [];
  for (const entry of input.entries) {
    const introduced = input.history.firstVersionBy(`community/${entry.kind}s/${entry.id}`);
    const origin = introduced === undefined ? undefined : await mergeOf(input.forge, introduced);
    const owner = origin?.authorId === undefined ? undefined : { id: origin.authorId, login: origin.authorLogin };
    const gone = new Set(withdrawals.filter((each) => each.entry === entry.id).map((each) => each.version));
    for (const version of [...entry.versions].reverse().filter((each) => !gone.has(each.version))) {
      const result = await checkVersion(input, entry, version, owner);
      if (typeof result !== "string") {
        accepted.push(result);
        break;
      }
      refused.push({ kind: entry.kind, entry: entry.id, version: version.version, why: result });
    }
  }
  return { accepted, refused, withdrawals, unverifiedWithdrawalCommits: unverified };
}
