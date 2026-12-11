// One version examined: read as bytes from a commit's tree, checked in the container, read by the audit model when the checks pass, and written up as `report.md` and
// `report.json`. The same function serves a pull request's head (before a merge) and `main`'s folder (after it), so the report a version gets is the one made of the bytes that
// are published. Pure over its dependencies: no file of a submission is run, and a fake `Github` and `Check` make every case a test.

import { createHash } from "node:crypto";
import type { AuditFile, AuditOutcome, Auditor, AuditReport } from "../submit/audit.ts";
import { fileHashes, type ReportInput, writeReport } from "../submit/report.ts";
import { sensitivityOf } from "../submit/sensitive.ts";
import type { CheckContext } from "../submit/submission.ts";
import type { Check } from "./checker.ts";
import type { Github } from "./github.ts";
import type { InScope } from "./scope.ts";
import { type EntryFolder, firstPartyIds, readEntryFolder } from "./source.ts";

export interface Deps {
  readonly gh: Github;
  readonly check: Check;
  readonly auditor: Auditor;
  /** The command catalogue's namespaces and gate classes (`catalogue.ts`), the same ones `submit-check` uses. */
  readonly catalogue: { readonly reserved: readonly string[]; readonly gates: Readonly<Record<string, string>> };
  readonly now: () => Date;
}

export interface Submitter {
  readonly id: number;
  readonly login: string;
}

export interface ExamineInput {
  readonly scope: InScope;
  /** The root tree the version is read from: a pull request's head commit, or `main`. */
  readonly sourceTree: string;
  /** `main`'s root tree now: where the owners, the published versions and the first-party ids come from. */
  readonly mainTree: string;
  readonly pr: number;
  readonly submitter: Submitter;
  /** The pull request's head commit: what the report names, and what a merge must be of. */
  readonly head: string;
  readonly review: ReportInput["review"];
  /** An earlier audit that stands when every file hash is the same. */
  readonly reuse?: { readonly hashes: Readonly<Record<string, string>>; readonly audit: AuditReport | undefined } | undefined;
}

export type Examined =
  | { readonly status: "unreadable"; readonly says: string }
  | { readonly status: "queued"; readonly why: "day_budget" | "owner_count" }
  | {
      readonly status: "done";
      readonly pass: boolean;
      readonly sensitive: boolean;
      readonly md: string;
      readonly json: string;
      readonly hashes: Readonly<Record<string, string>>;
      readonly audit: AuditReport | undefined;
      /** What the owner and version checks depended on in `main`: when it changes before a merge, the checks are made again. */
      readonly baseKey: string;
      readonly firstPublish: boolean;
    };

const decoder = new TextDecoder("utf-8", { fatal: true });
const IMAGE = /\.(?:png|webp|jpe?g|gif)$/iu;
const MAGIC: readonly (readonly number[])[] = [
  [0x89, 0x50, 0x4e, 0x47],
  [0x52, 0x49, 0x46, 0x46],
  [0xff, 0xd8, 0xff],
  [0x47, 0x49, 0x46, 0x38],
];
const isImage = (path: string, bytes: Uint8Array): boolean => IMAGE.test(path) && MAGIC.some((magic) => magic.every((byte, at) => bytes[at] === byte));

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function ownersOf(bytes: Uint8Array | undefined): { github: number }[] | undefined | "bad" {
  if (bytes === undefined) {
    return undefined;
  }
  try {
    const value = JSON.parse(decoder.decode(bytes)) as unknown;
    if (
      Array.isArray(value) &&
      value.every((each) => typeof each === "object" && each !== null && Number.isSafeInteger((each as { github?: unknown }).github))
    ) {
      return value as { github: number }[];
    }
  } catch {
    // falls through
  }
  return "bad";
}

/** Whether `entry.json` is a JSON object whose `listed`, when present, is a boolean; the entry is unlisted when it says `false`. */
function entryListing(entry: Uint8Array | undefined): { unlisted: boolean } | undefined {
  if (entry === undefined) {
    return undefined;
  }
  try {
    const value = JSON.parse(decoder.decode(entry)) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return undefined;
    }
    const listed = (value as { listed?: unknown }).listed;
    return listed !== undefined && typeof listed !== "boolean" ? undefined : { unlisted: listed === false };
  } catch {
    return undefined;
  }
}

/** What the model reads: every file that is text, the entry's own `entry.json` too; a file that is neither text nor a picture is named unreadable and a person looks. */
function auditFiles(files: Readonly<Record<string, Uint8Array>>, entry: Uint8Array): { files: AuditFile[]; unreadable: string[] } {
  const out: AuditFile[] = [];
  const unreadable: string[] = [];
  for (const [path, bytes] of [...Object.entries(files), [".entry/entry.json", entry] as const]) {
    try {
      out.push({ path, text: decoder.decode(bytes) });
    } catch {
      if (!isImage(path, bytes)) {
        unreadable.push(path);
      }
    }
  }
  return { files: out, unreadable };
}

/** What the owner and version checks of an entry depend on in `main`: its owners record and its versions. */
export const baseKeyOf = (main: EntryFolder | undefined): string =>
  JSON.stringify([main?.owners === undefined ? null : sha256(main.owners), main?.versions ?? []]);

const sameHashes = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: reading, checking, auditing and writing up are one sequence, each step able to stop it
export async function examine(deps: Deps, input: ExamineInput): Promise<Examined> {
  const { scope } = input;
  const folder = await readEntryFolder(deps.gh, input.sourceTree, scope.kind, scope.id, scope.version);
  if (folder === undefined || folder.files === undefined) {
    return { status: "unreadable", says: "the entry's folder or the version's is not in the pull request" };
  }
  if (folder.problems.length > 0) {
    return { status: "unreadable", says: folder.problems[0] as string };
  }
  const listing = entryListing(folder.entry);
  if (folder.entry === undefined || listing === undefined) {
    return { status: "unreadable", says: "entry.json is missing, is not JSON, or its listed is not true or false" };
  }
  const main: EntryFolder | undefined = input.sourceTree === input.mainTree ? folder : await readEntryFolder(deps.gh, input.mainTree, scope.kind, scope.id);
  const owners = ownersOf(main?.owners);
  if (owners === "bad") {
    return { status: "unreadable", says: "owners.json on main is not a list of GitHub account numbers: a maintainer must look" };
  }
  const others = (main?.versions ?? []).filter((each) => (input.sourceTree === input.mainTree ? each < scope.version : true));
  if (input.sourceTree !== input.mainTree && others.includes(scope.version)) {
    return { status: "unreadable", says: `version ${scope.version} already exists: a new version takes a new number` };
  }
  const published = others.length === 0 ? undefined : Math.max(...others);
  const baseKey = baseKeyOf(main);
  const firstPublish = main?.owners === undefined;

  const context: CheckContext = {
    submitter: { github: input.submitter.id },
    ...(owners === undefined ? {} : { owners }),
    ...(published === undefined ? {} : { published }),
    reserved: [...new Set([...deps.catalogue.reserved, ...(await firstPartyIds(deps.gh, input.mainTree))])],
    unlisted: listing.unlisted,
    gates: deps.catalogue.gates,
  };
  const checks = await deps.check(folder.files, context);
  if (checks.bundle !== undefined && (checks.bundle.id !== scope.id || checks.bundle.version !== scope.version || checks.bundle.kind !== scope.kind)) {
    return {
      status: "unreadable",
      says: "the manifest's id, version or kind is not the folder's: community/<kind>s/<id>/v<n> must hold the bundle of that id, version and kind",
    };
  }
  const hashes = fileHashes(folder.files, folder.entryFiles);

  let audit: AuditReport | undefined;
  let skipped: string | undefined;
  if (!checks.pass) {
    skipped = "the checks above did not pass, so it was not read yet";
  } else if (input.reuse !== undefined && input.reuse.audit !== undefined && sameHashes(input.reuse.hashes, hashes)) {
    audit = input.reuse.audit;
  } else {
    const read = auditFiles(folder.files, folder.entry);
    const floor = checks.sensitivity?.sensitive === true ? "needs_human" : "ok";
    const outcome: AuditOutcome = await deps.auditor.audit({
      pr: input.pr,
      owner: String(input.submitter.id),
      files: read.files,
      unreadable: read.unreadable,
      floor,
    });
    if (outcome.status === "queued") {
      return { status: "queued", why: outcome.why };
    }
    audit = outcome;
  }
  const sensitivity = checks.reach === undefined ? { sensitive: false, reasons: [] } : sensitivityOf(checks.reach, audit);
  const report = writeReport({
    checks,
    audit,
    files: folder.files,
    entryFiles: folder.entryFiles,
    head: input.head,
    date: deps.now().toISOString().slice(0, 10),
    review: input.review,
    unlisted: listing.unlisted,
    ...(skipped === undefined ? {} : { auditSkipped: skipped }),
  });
  return { status: "done", pass: checks.pass, sensitive: sensitivity.sensitive, md: report.md, json: report.json, hashes, audit, baseKey, firstPublish };
}
