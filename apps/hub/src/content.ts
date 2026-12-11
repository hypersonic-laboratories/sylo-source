// Reads the content tree: one folder per entry, `apps/hub/content/<souls|skills|apps>/<id>/`, holding what a person at Sylo wrote.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { utf8 } from "./build.ts";

export const FOLDERS = ["souls", "skills", "apps"] as const;
export type Folder = (typeof FOLDERS)[number];

/** One entry as written: its `entry.json`, and the files beside it by name. */
export interface Source {
  /** Set for an entry read from `community/` of the public repository (the hub spec, rule 17): who wrote it and how it was reviewed, never written by the author. */
  readonly community?: CommunityMeta;
  readonly folder: Folder;
  readonly name: string;
  readonly authored: unknown;
  /** The bytes of `entry.json`, as the mirror (mirror.ts) publishes them. */
  readonly entry?: Uint8Array;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

/** What the signer knows of a community version that its author cannot say (the hub spec, rule 10): read from the merge and the report, never from `entry.json`. */
export interface CommunityMeta {
  readonly version: number;
  /** The GitHub login of the entry's owner at its first merge. */
  readonly author: string;
  readonly review: "checked" | "maintainer";
  /** `YYYY-MM-DD`: the date the checks passed. */
  readonly reviewed: string;
  /** The https address of the version's `report.md`. */
  readonly report: string;
  /** The https address of the version's folder in the public repository. */
  readonly source: string;
}

export interface Content {
  readonly sources: readonly Source[];
  /** The `withdrawn.json` at the root: every withdrawal ever made (the hub spec, rule 14). */
  readonly withdrawn: unknown;
}

export const CONTENT = new URL("../content/", import.meta.url);

/** Reads the tree at `root`. A file that isn't JSON where JSON is due throws, naming the file. */
export function readContent(root: URL = CONTENT): Content {
  const base = fileURLToPath(root);
  const sources = FOLDERS.flatMap((folder) => readFolder(base, folder));
  return { sources, withdrawn: readWithdrawn(base) };
}

function readFolder(base: string, folder: Folder): Source[] {
  if (!existsSync(join(base, folder))) {
    return [];
  }
  return readdirSync(join(base, folder))
    .sort()
    .filter((name) => statSync(join(base, folder, name)).isDirectory())
    .map((name) => readEntry(base, folder, name));
}

function readEntry(base: string, folder: Folder, name: string): Source {
  const dir = join(base, folder, name);
  const files = new Map<string, Uint8Array>();
  for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) {
      const path = join(file.parentPath, file.name);
      files.set(path.slice(dir.length + 1), readFileSync(path));
    }
  }
  const entry = files.get("entry.json");
  if (entry === undefined) {
    throw new Error(`${folder}/${name} has no entry.json`);
  }
  files.delete("entry.json");
  return { folder, name, authored: parse(`${folder}/${name}/entry.json`, entry), entry, files };
}

function readWithdrawn(base: string): unknown {
  const path = join(base, "withdrawn.json");
  return existsSync(path) ? parse("withdrawn.json", readFileSync(path)) : [];
}

function parse(name: string, bytes: Uint8Array): unknown {
  try {
    return JSON.parse(utf8(bytes));
  } catch (error) {
    throw new Error(`${name} isn't JSON`, { cause: error });
  }
}

/** The names of the app's clay pictures: what an app page's `icons` may name. */
export function clayNames(root: URL = new URL("../../app/assets/clay/", import.meta.url)): string[] {
  return readdirSync(fileURLToPath(root))
    .filter((name) => name.endsWith(".webp"))
    .map((name) => name.slice(0, -".webp".length))
    .sort();
}
