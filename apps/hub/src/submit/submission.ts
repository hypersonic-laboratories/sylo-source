// Reading a submission as data, and the one entry the check container runs. Everything here reads bytes: a folder is walked with `lstat` (a link is a finding, never followed), a `.sylo` goes through the bundle zip reader, and the
// result is `checkSubmission`'s JSON. No submitted path is imported, required, spawned or evaluated.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { inLayout } from "@sylo/bundle/check";
import { listZip, openZip, readEntry, ZipProblem } from "@sylo/bundle/zip";
import { checkSubmission, type SubmissionChecks, type SubmissionInput } from "./check.ts";
import type { GateOf } from "./reach.ts";
import type { OwnerRecord, Submitter } from "./types.ts";

/** At most this many bytes are read from a folder, so a hostile tree cannot fill the container's memory before the limits check says no. */
export const READ_CAP = 8 * 1024 * 1024;
export const WALK_CAP = 2000;

/** What the trusted side (the bot) tells the check, in `context.json` next to the submission. Plain JSON: no code. */
export interface CheckContext {
  readonly submitter: Submitter;
  readonly owners?: OwnerRecord;
  readonly published?: number;
  readonly reserved: readonly string[];
  readonly unlisted: boolean;
  /** `namespace action` to gate class, from the command catalogue; a command missing from it is unknown to the scan (and fails closed). */
  readonly gates: Readonly<Record<string, string>>;
}

export class SubmissionProblem extends Error {}

/** What a submission holds: the layout's files, and the files outside it (read only so the secrets scan sees them). */
export interface Read {
  readonly files: Record<string, Uint8Array>;
  readonly strays: Record<string, Uint8Array>;
  readonly archiveBytes?: number;
}

/** The files of a folder by path, never following a link. Throws `SubmissionProblem` for a link, a device, or a tree over the caps. */
export function readFolder(root: string): { files: Record<string, Uint8Array>; strays: Record<string, Uint8Array> } {
  const files: Record<string, Uint8Array> = {};
  const strays: Record<string, Uint8Array> = {};
  let seen = 0;
  let bytes = 0;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a walk that refuses links, devices and over-cap trees as it goes
  const walk = (directory: string, prefix: string): void => {
    for (const name of readdirSync(directory).sort()) {
      seen += 1;
      if (seen > WALK_CAP) {
        throw new SubmissionProblem(`more than ${WALK_CAP} entries in the folder`);
      }
      const path = join(directory, name);
      const relative = prefix === "" ? name : posix.join(prefix, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        throw new SubmissionProblem(`${relative.slice(0, 80)} is a link`);
      }
      if (stat.isDirectory()) {
        walk(path, relative);
      } else if (stat.isFile()) {
        bytes += stat.size;
        if (bytes > READ_CAP) {
          throw new SubmissionProblem(`more than ${READ_CAP} bytes of files`);
        }
        (inLayout(relative) ? files : strays)[relative] = new Uint8Array(readFileSync(path));
      } else {
        throw new SubmissionProblem(`${relative.slice(0, 80)} is not a file or a folder`);
      }
    }
  };
  walk(root, "");
  return { files, strays };
}

/** The files of a zip outside the layout (below a wrapping folder or not), inflated within `READ_CAP` in all, so the secrets scan reads what the bundle reader leaves alone. */
async function zipStrays(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  const strays: Record<string, Uint8Array> = {};
  const budget = { remaining: READ_CAP };
  for (const entry of listZip(data)) {
    const unwrapped = entry.name.split("/").slice(1).join("/");
    if (!entry.name.endsWith("/") && !inLayout(entry.name) && !inLayout(unwrapped)) {
      strays[entry.name] = await readEntry(data, entry, budget);
    }
  }
  return strays;
}

/** A submission at `path`: a `.sylo` file or a folder. */
export async function readSubmission(path: string): Promise<Read> {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) {
    throw new SubmissionProblem("the submission is a link");
  }
  if (stat.isDirectory()) {
    return readFolder(path);
  }
  if (stat.size > READ_CAP) {
    throw new SubmissionProblem(`the archive is more than ${READ_CAP} bytes`);
  }
  const data = new Uint8Array(readFileSync(path));
  try {
    return { files: await openZip(data), strays: await zipStrays(data), archiveBytes: data.length };
  } catch (error) {
    if (error instanceof ZipProblem) {
      throw new SubmissionProblem(`zip rule ${error.rule}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}

const gateOfContext =
  (gates: Readonly<Record<string, string>>): GateOf =>
  (command) =>
    Object.hasOwn(gates, command) ? gates[command] : undefined;

/** The result a problem reading the submission gives: the bundle check failed, with the reason, and nothing else ran. */
function unreadable(says: string): SubmissionChecks {
  return {
    v: 1,
    pass: false,
    checks: [{ name: "bundle", pass: false, findings: [{ check: "bundle", rule: "unreadable", path: "", line: 0, excerpt: says.slice(0, 120) }] }],
  };
}

/** The container's whole job: a submission and its context in, `checks.json` out. Never throws for a hostile submission. */
export async function checkPath(submission: string, context: CheckContext): Promise<SubmissionChecks> {
  let read: Awaited<ReturnType<typeof readSubmission>>;
  try {
    read = await readSubmission(submission);
  } catch (error) {
    if (error instanceof SubmissionProblem) {
      return unreadable(error.message);
    }
    throw error;
  }
  const input: SubmissionInput = {
    files: read.files,
    strays: read.strays,
    archiveBytes: read.archiveBytes,
    submitter: context.submitter,
    owners: context.owners,
    published: context.published,
    reserved: new Set(context.reserved),
    unlisted: context.unlisted,
    gateOf: gateOfContext(context.gates),
  };
  return checkSubmission(input);
}
