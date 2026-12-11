// The public mirror of the Hub's content (https://github.com/hypersonic-laboratories/sylo-hub-source): every entry of the signed index, one folder per accepted
// version, holding the files the index's hashes cover and the `entry.json` they were written from. An entry's `source` (mirror-address.ts) is signed into the
// index and names that folder, so "See full source" opens the version a person holds, and the folder's files are those the index's hashes were taken over.
//
// `plan` says what the mirror must hold and checks it against the index; `audit` adds the checks a version meets before it merges (the scan of mirror-scan.ts, and the
// record of published versions, mirror-record.ts, which a published version must match byte for byte); `sync` writes into a checkout of the mirror what it lacks,
// each version on its own, so one that cannot be published never keeps back another; `verify` says what a checkout lacks or holds otherwise.
// tools/ci/hub-mirror.sh carries a sync to the repository. The sync also writes the mirror's README.md, LICENSE (AGPL-3.0, mirror/LICENSE) and catalogue.json.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashesOf, sha256 } from "./build.ts";
import type { Source } from "./content.ts";
import { MIRROR_FOLDER, MIRROR_REPOSITORY, type MirrorKind, mirrorPath, mirrorProblem } from "./mirror-address.ts";
import { type PublishedRecord, recordProblem } from "./mirror-record.ts";
import { scan } from "./mirror-scan.ts";

type Json = { [member: string]: unknown };

/** One version of one entry as the mirror holds it: its folder, and every file in it by its path in the entry's folder. */
export interface MirrorItem {
  readonly kind: MirrorKind;
  readonly id: string;
  readonly version: number;
  readonly path: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface Plan {
  readonly items: readonly MirrorItem[];
  readonly problems: readonly string[];
}

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const KIND_OF_FOLDER: Readonly<Record<string, MirrorKind>> = { souls: "soul", skills: "skill", apps: "app" };

/**
 * What the mirror holds for the entries of an index: the folder of each entry's current version, its files named by their path in the entry's folder (never found
 * by their bytes, which two files may share). A version in the record is published: a folder is written once, while its version is current, so an app's earlier
 * version is only checked, by hash, to be in the record, and is planned as a folder only when the record has never seen it. A problem is anything that would let a
 * link point at bytes other than those audited: an entry whose address is not its own, a hash no file has, a file no hash covers (but `entry.json`).
 */
export function plan(entries: readonly Json[], sources: readonly Source[], record: PublishedRecord): Plan {
  // An unlisted entry is not published (the hub spec, rule 29): the public mirror is where anyone reads what is listed.
  const planned = entries.filter((entry) => entry.listed !== false).map((entry) => planEntry(entry, sources, record));
  return { items: planned.flatMap((each) => each.items), problems: planned.flatMap((each) => each.problems) };
}

const namesOfPast = (authored: unknown): Map<number, { bundle: string; manifest: string }> => {
  const past = isObject(authored) && Array.isArray(authored.past) ? authored.past.filter(isObject) : [];
  return new Map(
    past.flatMap((each) =>
      typeof each.version === "number" && typeof each.bundle === "string" && typeof each.manifest === "string"
        ? [[each.version, { bundle: each.bundle, manifest: each.manifest }] as const]
        : [],
    ),
  );
};

function planEntry(entry: Json, sources: readonly Source[], record: PublishedRecord): Plan {
  const label = `${String(entry.kind)} ${String(entry.id)}`;
  const wrong = mirrorProblem(entry);
  if (wrong !== undefined) {
    return { items: [], problems: [`${label} ${wrong}`] };
  }
  const kind = entry.kind as MirrorKind;
  const id = entry.id as string;
  const version = entry.version as number;
  const source = sources.find((each) => KIND_OF_FOLDER[each.folder] === kind && each.name === id);
  if (source?.entry === undefined) {
    return { items: [], problems: [`${label} has no folder of content to publish`] };
  }
  const earlier = namesOfPast(source.authored);
  const own = new Set([...earlier.values()].flatMap((each) => [each.bundle, each.manifest]));
  const current = new Map([...source.files].filter(([name]) => !own.has(name)));
  const named = new Set(hashesOf(entry));
  const mine = new Set(hashesOf({ ...entry, past: undefined }));
  const held = new Set([...current.values()].map((bytes) => sha256(bytes)));
  const problems = [
    ...[...mine].filter((hash) => !held.has(hash)).map((hash) => `${label}: the index names ${hash}, and no file of its folder has those bytes`),
    ...[...source.files].filter(([, bytes]) => !named.has(sha256(bytes))).map(([name]) => `${label}: ${name} is not covered by any hash of the entry`),
  ];
  const items: MirrorItem[] = [{ kind, id, version, path: mirrorPath(kind, id, version), files: new Map([["entry.json", source.entry], ...current]) }];
  for (const each of (Array.isArray(entry.past) ? entry.past : []).filter(isObject)) {
    const past = planPast({ label, kind, id, version, source, record, earlier }, each);
    problems.push(...past.problems);
    items.push(...past.items);
  }
  return { items, problems };
}

/** An earlier version of an app: nothing to write when the record has it (its two hashes must be among the record's), else its folder as it was written beside the entry. */
function planPast(
  from: {
    label: string;
    kind: MirrorKind;
    id: string;
    version: number;
    source: Source;
    record: PublishedRecord;
    earlier: ReadonlyMap<number, { bundle: string; manifest: string }>;
  },
  past: Json,
): Plan {
  const { label, kind, id, source } = from;
  if (typeof past.version !== "number" || past.version >= from.version) {
    return { items: [], problems: [`${label}: an earlier version is ${String(past.version)}, which is not older than ${from.version}`] };
  }
  const published = from.record.versions.find((each) => each.kind === kind && each.id === id && each.version === past.version);
  if (published !== undefined) {
    const lacking = [past.bundle, past.manifest].filter((hash) => !Object.values(published.files).includes(String(hash)));
    return { items: [], problems: lacking.map(() => `${label}: version ${past.version} is in the record without the code or manifest the index names for it`) };
  }
  const names = from.earlier.get(past.version);
  const files = new Map(
    [names?.bundle, names?.manifest].flatMap((name) =>
      name !== undefined && source.files.has(name) ? [[name, source.files.get(name) as Uint8Array] as const] : [],
    ),
  );
  return files.size === 2
    ? { items: [{ kind, id, version: past.version, path: mirrorPath(kind, id, past.version), files }], problems: [] }
    : { items: [], problems: [`${label}: version ${past.version} is not in the record and its code and manifest are not beside the entry`] };
}

export interface Audit {
  readonly items: readonly MirrorItem[];
  /** The version folders that may not be published, and why: each is held out alone, the others go on. */
  readonly refused: ReadonlyMap<string, string>;
  /** What is wrong with the plan itself (an entry that cannot be planned). */
  readonly problems: readonly string[];
}

/**
 * The plan of the catalogue and, for each version in it, what stops it being published: the scan of its files, and the record of published versions (a version in the
 * record must be the same bytes; one that is not in it is not yet recorded). Run by the Hub's tests, so a refusal fails a pull request before it merges.
 */
export function audit(entries: readonly Json[], sources: readonly Source[], record: PublishedRecord): Audit {
  const planned = plan(entries, sources, record);
  const refused = new Map<string, string>();
  for (const item of planned.items) {
    const findings = scan(new Map([...item.files].map(([name, bytes]) => [`${item.path}/${name}`, bytes])));
    const unpublishable =
      findings.length > 0
        ? `is not public source: ${findings.map((each) => `${each.path}:${each.line} ${each.rule}`).join("; ")}`
        : recordProblem(item, record);
    if (unpublishable !== undefined) {
      refused.set(item.path, unpublishable);
    }
  }
  return { items: planned.items, refused, problems: planned.problems };
}

/** The mirror's `catalogue.json`: every version published, and the hash of every file of it (the record's), so a reader can check a folder against the signed index. */
export function catalogueFile(indexHash: string, versions: PublishedRecord["versions"]): string {
  const listed = versions.map((each) => ({
    kind: each.kind,
    id: each.id,
    version: each.version,
    path: mirrorPath(each.kind, each.id, each.version),
    files: each.files,
  }));
  return `${JSON.stringify({ hub: 1, index: indexHash, items: listed }, undefined, 2)}\n`;
}

/** The official GNU text of the AGPL-3.0 (apps/hub/mirror/LICENSE), written as the mirror's LICENSE so GitHub names the repository's license. */
export const MIRROR_LICENSE = readFileSync(fileURLToPath(new URL("../mirror/LICENSE", import.meta.url)));

export const MIRROR_README = `<p align="center"><img src="https://sylo.im/favicon.svg" alt="Sylo" width="72"></p>

# Sylo Hub source

**Your AI, not theirs.**

Sylo is a private personal AI that knows you, works for you and tells no one. Your Sylo keeps what it learns about you sealed on your own devices, and it reads your data only when you say so.

## What the Hub is

The Hub is the catalogue of skills, souls and apps your Sylo can use. A skill teaches your Sylo a job, a soul gives it a way of being with you, and an app is a small tool that lives inside Sylo.

Everything in the Hub is open. Every item is readable by anyone, reviewed by a person at Sylo who has read every line, and signed by Sylo. In the app, the **Audit this** button on any item has your Sylo read the whole thing for you and tell you in plain words what it can reach and whether it does what it says. Apps are personal: you can remix one into your own.

This repository holds the source of every item in the Hub, so you can check any of them before you trust it.

## What is in this repository

Each accepted version of an item has a folder of its own, \`<kind>/<id>/v<version>\`:

\`\`\`
skills/<id>/v<version>/    entry.json  body.md  picture.webp  [references/*.md]
souls/<id>/v<version>/     entry.json  body.txt picture.webp
apps/<id>/v<version>/      entry.json  picture.webp  [app.js  manifest.json]
catalogue.json             every published version, and the SHA-256 of each of its files
\`\`\`

A skill, for example \`skills/audit/v1\`, is two files you can read in a minute:

\`\`\`
entry.json   the facts: who it is and what it may touch
  {
    "id": "audit",
    "kind": "skill",
    "version": 1,
    "title": "Audit",
    "subtitle": "Check any skill, soul or app before you trust it",
    "reviewed": "2026-11-03",          the day a person last read every line
    "asks": ["Audit the Remind me skill."],   what you might say to start it
    "uses": ["skill inspect", "chat ask"],    the only commands it may run
    "needs": []                        accounts it needs (mail, calendar, browser...)
  }

body.md      the instructions your Sylo follows, in plain language
  # Audit
  Check one item of the Hub for the person: a skill, a soul or an app. You read it as text and report...
\`\`\`

Nothing is hidden: if a skill can send mail or open a browser, \`uses\` and \`needs\` say so, and the instructions are right there beside them. A version's folder is never changed once it is here. A change to an item is a new version and a new folder.

Apps built into Sylo, such as Remote, run as part of Sylo itself. Their folder holds their Hub page (the words, the pictures and what they reach), and their code is Sylo's own.

## How signing and verification work

Every file an item is made of has a SHA-256 hash, and the hashes are listed in a signed index of the whole Hub. After a person at Sylo has read and accepted the items, the head of that index is signed with a key that is held offline and never sits on a server. Your device already knows the matching public key, so it can check the signature itself and does not have to take anyone's word for it.

When your Sylo opens an item, your device checks that the item's bytes match the hash in the signed index. If one byte differs, or the index was not signed by Sylo's key, the item is refused. The folders here are byte for byte the files that were audited, and \`catalogue.json\` lists the hash of each one, so you can run the same check yourself:

\`\`\`
shasum -a 256 skills/audit/v1/body.md
\`\`\`

and compare it with the entry for that file in \`catalogue.json\`. "See full source" on an item's page in the app opens the folder of the exact version you have.

## Proposing a skill or an app

Nobody uploads to the Hub. Items are added through a reviewed change in Sylo's own repository, and they reach this one when the catalogue changes. That means a pull request opened here is not taken, but ideas are welcome: open an issue to tell us about a skill or an app you would like to see, or one you have written. A change is accepted only when:

- a person at Sylo has read every line, and sets the \`reviewed\` date;
- the build's checks pass: the item follows the Hub's format, a skill's \`uses\` lists exactly the commands its instructions name, its \`needs\` match those commands, and an app's code passes an audit that refuses hidden network calls, obfuscation and anything that reaches outside what the app declares;
- the pictures fit their size limits, and nothing in the folder goes unused;
- a changed item gets a new \`version\`, because a published version is never rewritten.

## Get Sylo

- Website: [sylo.im](https://sylo.im)
- Android: [Google Play](https://play.google.com/store/apps/details?id=im.sylo.app)
- Desktop: [sylo.im/download](https://sylo.im/download)

## What is coming

The full source of Sylo, with its apps, its pod and its crypto core, is coming to this GitHub organisation, so the whole of Sylo can be read the way the Hub already can.

## License

Sylo is open source under the GNU Affero General Public License v3.0 (AGPL-3.0).

This repository is a one-way, read-only mirror of the Hub's content.

Source: ${MIRROR_REPOSITORY}
`;

/** Every file under a directory, by path relative to it with forward slashes; none for a directory that is not there. */
function readTree(dir: string, inside = ""): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  if (!existsSync(join(dir, inside))) {
    return files;
  }
  for (const name of readdirSync(join(dir, inside))) {
    const path = inside === "" ? name : `${inside}/${name}`;
    if (statSync(join(dir, path)).isDirectory()) {
      for (const [inner, bytes] of readTree(dir, path)) {
        files.set(inner, bytes);
      }
    } else {
      files.set(path, readFileSync(join(dir, path)));
    }
  }
  return files;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.from(a).equals(b);

/** What a checkout of the mirror lacks or holds otherwise than the items say. */
export function verify(root: string, items: readonly MirrorItem[]): string[] {
  const problems: string[] = [];
  for (const item of items) {
    const held = readTree(join(root, item.path));
    for (const [name, bytes] of item.files) {
      const there = held.get(name);
      if (there === undefined) {
        problems.push(`${item.path}/${name} is not in the mirror`);
      } else if (!same(there, bytes)) {
        problems.push(`${item.path}/${name} is not the audited file: its bytes differ from the catalogue's`);
      }
    }
    for (const name of held.keys()) {
      if (!item.files.has(name)) {
        problems.push(`${item.path}/${name} is in the mirror and in no hash of the catalogue`);
      }
    }
  }
  return problems;
}

export interface SyncResult {
  /** The folders written now. */
  readonly added: readonly string[];
  /** The folders already there with the same bytes. */
  readonly kept: readonly string[];
  /** The folders removed because a file of one is withdrawn (the hub spec, rule 14). */
  readonly removed: readonly string[];
  /** The versions not published, each with why: refused by the audit, or in the mirror with other bytes than the catalogue's. The others are published all the same. */
  readonly conflicts: readonly string[];
}

/**
 * Writes the items the audit lets through into a checkout of the mirror, each on its own: a version that is there already must be the same bytes, and one that is not
 * (or that the audit refused) is reported and left, never written over, while every other version is written. A folder holding a withdrawn hash is removed. The root's
 * README, LICENSE and `catalogue.json` (the record's versions whose folders are in the checkout) are the only files that change in place.
 */
export function sync(
  root: string,
  input: { items: readonly MirrorItem[]; refused: ReadonlyMap<string, string>; record: PublishedRecord; indexHash: string; withdrawn: ReadonlySet<string> },
): SyncResult {
  const added: string[] = [];
  const kept: string[] = [];
  const conflicts: string[] = [];
  for (const item of input.items) {
    const refusal = input.refused.get(item.path);
    const there = readTree(join(root, item.path)).size > 0;
    const unlike = refusal === undefined && there ? verify(root, [item]) : [];
    if (refusal !== undefined) {
      conflicts.push(`${item.path} ${refusal}`);
    } else if (unlike.length > 0) {
      conflicts.push(`${item.path} is in the mirror with other bytes (${unlike.join("; ")}): bump the version of ${item.id} to publish a change`);
    } else if (there) {
      kept.push(item.path);
    } else {
      for (const [name, bytes] of item.files) {
        const target = join(root, item.path, name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      added.push(item.path);
    }
  }
  const removed = removeWithdrawn(root, input.withdrawn);
  const listed = input.record.versions.filter((each) => readTree(join(root, mirrorPath(each.kind, each.id, each.version))).size > 0);
  writeFileSync(join(root, "README.md"), MIRROR_README);
  writeFileSync(join(root, "LICENSE"), MIRROR_LICENSE);
  writeFileSync(join(root, "catalogue.json"), catalogueFile(input.indexHash, listed));
  return { added, kept, removed, conflicts };
}

/** The version folders a checkout holds, as `skills/audit/v1`. */
function versionFolders(root: string): string[] {
  const names = (dir: string): string[] => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []);
  return Object.values(MIRROR_FOLDER)
    .flatMap((folder) => names(folder).map((id) => `${folder}/${id}`))
    .flatMap((entry) => names(entry).map((version) => `${entry}/${version}`))
    .filter((path) => /\/v\d+$/.test(path));
}

/** Removes every version folder that holds a file whose hash is withdrawn. */
function removeWithdrawn(root: string, withdrawn: ReadonlySet<string>): string[] {
  const doomed = versionFolders(root).filter((path) => [...readTree(join(root, path)).values()].some((bytes) => withdrawn.has(sha256(bytes))));
  for (const path of doomed) {
    rmSync(join(root, path), { recursive: true });
  }
  return doomed;
}
