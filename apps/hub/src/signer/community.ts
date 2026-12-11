// The community record read as data (the hub spec, rule 17): `community/<kind>s/<id>/` of a checkout of the public repository, never run, imported or rendered. Every name that
// becomes a path is checked against a grammar first, a symlink or any other special file is refused, and the sizes are capped, so a hostile folder gives a problem and not a read.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Kind = "soul" | "skill" | "app";
export const KIND_FOLDERS: Readonly<Record<string, Kind>> = { souls: "soul", skills: "skill", apps: "app" };

const ID = /^(?=.{1,48}$)[a-z][a-z0-9]*(?:-[a-z0-9]+){0,15}$/u;
const VERSION = /^v([1-9][0-9]{0,5})$/u;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const MAX_DEPTH = 6;
const MAX_FILES = 200;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_VERSION_BYTES = 8 * 1024 * 1024;
/** The files the bot writes after a merge: they are not the version's source and the report's hashes do not cover them. */
export const REPORT_FILES: readonly string[] = ["report.md", "report.json"];

export interface CommunityVersion {
  readonly version: number;
  /** The version's files by their path under `v<n>/`, without the report's two. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly report: Uint8Array | undefined;
}

export interface CommunityEntry {
  readonly kind: Kind;
  readonly id: string;
  /** `entry.json` as written. */
  readonly entry: Uint8Array;
  /** What else sits in the entry's folder beside `entry.json`, `owners.json` and the versions (a picture). */
  readonly entryFiles: ReadonlyMap<string, Uint8Array>;
  readonly owners: Uint8Array | undefined;
  readonly versions: readonly CommunityVersion[];
}

export interface Community {
  readonly entries: readonly CommunityEntry[];
  /** `community/withdrawn.json` as the checkout holds it. */
  readonly withdrawn: Uint8Array | undefined;
  readonly problems: readonly string[];
}

/** One file or folder of a version, added to `files` or refused with why. */
function admit(path: string, relative: string, depth: number, files: Map<string, Uint8Array>, budget: { bytes: number }): string | undefined {
  const info = lstatSync(path);
  if (info.isDirectory()) {
    return walk(path, relative, depth + 1, files, budget);
  }
  if (!info.isFile()) {
    return `${relative} is not a regular file`;
  }
  budget.bytes += info.size;
  if (info.size > MAX_FILE_BYTES || budget.bytes > MAX_VERSION_BYTES || files.size >= MAX_FILES) {
    return `${relative} is over the limits of a version`;
  }
  files.set(relative, readFileSync(path));
  return undefined;
}

/** Every regular file under `dir` by relative path; a symlink, a device or anything else is a problem and the whole folder is refused. */
function walk(dir: string, prefix: string, depth: number, files: Map<string, Uint8Array>, budget: { bytes: number }): string | undefined {
  if (depth > MAX_DEPTH) {
    return `${prefix || "."} is nested too deep`;
  }
  for (const name of readdirSync(dir).sort()) {
    const relative = prefix === "" ? name : `${prefix}/${name}`;
    const problem = SEGMENT.test(name) ? admit(join(dir, name), relative, depth, files, budget) : `${relative} is not a plain file name`;
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
}

function readVersion(path: string, number: number): CommunityVersion | string {
  const files = new Map<string, Uint8Array>();
  const problem = walk(path, "", 0, files, { bytes: 0 });
  if (problem !== undefined) {
    return problem;
  }
  const report = files.get("report.json");
  for (const file of REPORT_FILES) {
    files.delete(file);
  }
  return { version: number, files, report };
}

function readEntry(root: string, kind: Kind, folder: string, id: string, problems: string[]): CommunityEntry | undefined {
  const dir = join(root, "community", folder, id);
  const label = `community/${folder}/${id}`;
  const own = new Map<string, Uint8Array>();
  const versions: CommunityVersion[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const info = lstatSync(path);
    if (VERSION.test(name) && info.isDirectory()) {
      const version = readVersion(path, Number(name.slice(1)));
      if (typeof version === "string") {
        problems.push(`${label}/${name}: ${version}`);
      } else {
        versions.push(version);
      }
    } else if (info.isFile() && SEGMENT.test(name) && info.size <= MAX_FILE_BYTES) {
      own.set(name, readFileSync(path));
    } else {
      problems.push(`${label}/${name} is neither a version folder nor a plain file`);
    }
  }
  const entry = own.get("entry.json");
  if (entry === undefined) {
    problems.push(`${label} has no entry.json`);
    return undefined;
  }
  const owners = own.get("owners.json");
  own.delete("entry.json");
  own.delete("owners.json");
  versions.sort((a, b) => a.version - b.version);
  return { kind, id, entry, entryFiles: own, owners, versions };
}

/** The entries of one kind's folder. */
function readKind(root: string, name: string, kind: Kind, problems: string[]): CommunityEntry[] {
  const entries: CommunityEntry[] = [];
  for (const id of readdirSync(join(root, "community", name)).sort()) {
    if (!ID.test(id) || !lstatSync(join(root, "community", name, id)).isDirectory()) {
      problems.push(`community/${name}/${id} is not an entry folder`);
      continue;
    }
    const read = readEntry(root, kind, name, id, problems);
    if (read !== undefined) {
      entries.push(read);
    }
  }
  return entries;
}

/** The community record of the checkout at `root`: each entry with its versions, and what could not be read (which is left out, never guessed at). */
export function readCommunity(root: string): Community {
  const problems: string[] = [];
  const entries: CommunityEntry[] = [];
  let withdrawn: Uint8Array | undefined;
  let names: string[];
  try {
    names = readdirSync(join(root, "community")).sort();
  } catch {
    return { entries, withdrawn, problems };
  }
  for (const name of names) {
    const path = join(root, "community", name);
    const info = lstatSync(path);
    const kind = KIND_FOLDERS[name];
    if (name === "withdrawn.json" && info.isFile()) {
      withdrawn = readFileSync(path);
    } else if (kind !== undefined && info.isDirectory()) {
      entries.push(...readKind(root, name, kind, problems));
    } else {
      problems.push(`community/${name} is not a kind folder or the withdrawals list`);
    }
  }
  return { entries, withdrawn, problems };
}
