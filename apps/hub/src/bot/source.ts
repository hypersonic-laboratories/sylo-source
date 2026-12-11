// An entry's folder at one commit, read through the API as bytes: `entry.json` and the files beside it, `owners.json`, which versions exist, and the files of one version.
// Trees are walked by SHA one level at a time and every name is checked against the grammar before it is used, every blob has a size cap before it is fetched, and a link, a
// submodule or an over-deep tree is a problem and never a read. Nothing is written to disk here and nothing read is run.

import type { Github, TreeEntry } from "./github.ts";
import { ID, KIND_OF_FOLDER, type Kind, MAX_DEPTH, SEGMENT, VERSION } from "./scope.ts";

export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_VERSION_BYTES = 8 * 1024 * 1024;
export const MAX_FILES = 200;
/** The files the bot writes after a merge: they are not the version's source and a report's hashes never cover them. */
export const REPORT_FILE_NAMES: readonly string[] = ["report.md", "report.json"];

export interface EntryFolder {
  /** `entry.json` as written, when the folder has one. */
  readonly entry: Uint8Array | undefined;
  /** What else sits beside `entry.json` (a picture), by name; `entry.json` is the first of them, `owners.json` never is. */
  readonly entryFiles: Readonly<Record<string, Uint8Array>>;
  readonly owners: Uint8Array | undefined;
  /** The version folders the entry has, ascending. */
  readonly versions: readonly number[];
  /** The files of the asked version by their path under `v<n>/` (the bot's report files left out), or undefined when it has no such folder. */
  readonly files: Readonly<Record<string, Uint8Array>> | undefined;
  /** The asked version's folder already holds a `report.json`. */
  readonly reported: boolean;
  /** Why the folder cannot be read as the signer reads it (a link, a bad name, a size over a cap), or none. */
  readonly problems: readonly string[];
}

const folderOf = (kind: Kind): string => (Object.entries(KIND_OF_FOLDER).find(([, each]) => each === kind) as [string, Kind])[0];

async function child(gh: Github, tree: string, name: string): Promise<string | undefined> {
  const found = (await gh.tree(tree)).find((each) => each.name === name && each.type === "tree");
  return found?.sha;
}

/** The names of the trees directly under `apps/`, `skills/` and `souls/` of a commit: the ids of the first-party entries, which no submission may take. */
export async function firstPartyIds(gh: Github, rootTree: string): Promise<string[]> {
  const root = await gh.tree(rootTree);
  const ids: string[] = [];
  for (const folder of Object.keys(KIND_OF_FOLDER)) {
    const sha = root.find((each) => each.name === folder && each.type === "tree")?.sha;
    if (sha !== undefined) {
      ids.push(...(await gh.tree(sha)).filter((each) => each.type === "tree").map((each) => each.name));
    }
  }
  return ids;
}

async function readVersion(gh: Github, sha: string, problems: string[]): Promise<{ files: Record<string, Uint8Array>; reported: boolean }> {
  const files: Record<string, Uint8Array> = {};
  const budget = { bytes: 0, files: 0 };
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one refusal per kind of tree entry, in one walk
  const walk = async (treeSha: string, prefix: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) {
      problems.push(`${prefix || "."} is nested too deep`);
      return;
    }
    for (const item of await gh.tree(treeSha)) {
      const path = prefix === "" ? item.name : `${prefix}/${item.name}`;
      if (!SEGMENT.test(item.name)) {
        problems.push(`${path.slice(0, 80)} is not a plain file name`);
      } else if (item.type === "tree") {
        await walk(item.sha, path, depth + 1);
      } else if (item.type !== "blob" || !item.regular) {
        problems.push(`${path} is a link or not a regular file`);
      } else if (item.size > MAX_FILE_BYTES || budget.bytes + item.size > MAX_VERSION_BYTES || budget.files >= MAX_FILES) {
        problems.push(`${path} is over the limits of a version`);
      } else if (problems.length === 0) {
        budget.bytes += item.size;
        budget.files += 1;
        files[path] = await gh.blob(item.sha, MAX_FILE_BYTES);
      }
    }
  };
  await walk(sha, "", 0);
  const reported = "report.json" in files;
  for (const name of REPORT_FILE_NAMES) {
    delete files[name];
  }
  return { files, reported };
}

/** `community/<kind>s/<id>/` at `rootTree`: undefined when the entry has no folder there. `version`, when given, is read in full. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one refusal per kind of entry in the folder, in one walk
export async function readEntryFolder(gh: Github, rootTree: string, kind: Kind, id: string, version?: number): Promise<EntryFolder | undefined> {
  if (!ID.test(id)) {
    return undefined;
  }
  const community = await child(gh, rootTree, "community");
  const kindTree = community === undefined ? undefined : await child(gh, community, folderOf(kind));
  const entryTree = kindTree === undefined ? undefined : await child(gh, kindTree, id);
  if (entryTree === undefined) {
    return undefined;
  }
  const problems: string[] = [];
  const entryFiles: Record<string, Uint8Array> = {};
  const versions: number[] = [];
  let owners: Uint8Array | undefined;
  let entry: Uint8Array | undefined;
  let versionTree: string | undefined;
  let bytes = 0;
  for (const item of await gh.tree(entryTree)) {
    if (VERSION.test(item.name) && item.type === "tree") {
      const number = Number(item.name.slice(1));
      versions.push(number);
      if (number === version) {
        versionTree = item.sha;
      }
    } else if (!SEGMENT.test(item.name) || item.type !== "blob" || !(item as TreeEntry).regular) {
      problems.push(`${item.name.slice(0, 60)} is neither a version folder nor a plain file`);
    } else if (item.size > MAX_FILE_BYTES || bytes + item.size > MAX_VERSION_BYTES) {
      problems.push(`${item.name} is over the limits of an entry's own files`);
    } else {
      bytes += item.size;
      const data = await gh.blob(item.sha, MAX_FILE_BYTES);
      if (item.name === "owners.json") {
        owners = data;
      } else {
        entryFiles[item.name] = data;
        if (item.name === "entry.json") {
          entry = data;
        }
      }
    }
  }
  versions.sort((a, b) => a - b);
  const read = versionTree === undefined ? undefined : await readVersion(gh, versionTree, problems);
  return { entry, entryFiles, owners, versions, files: read?.files, reported: read?.reported ?? false, problems };
}
