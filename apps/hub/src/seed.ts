// The seed (the hub spec, rule 19): a head, the index it names and every blob the index names, laid out as the Hub serves them (`head`,
// `index/<hash>`, `blob/<hash>`), carried by each build of the apps and of the edge. A build whose seed doesn't pass the checks below fails.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SyloCrypto } from "@sylo/crypto";
import { readAppPast } from "@sylo/protocol/client/hub-app";
import { hashesOf, sha256, utf8 } from "./build.ts";
import { checkHead } from "./head.ts";
import { type CoreKey, type Environment, hex } from "./keys.ts";

export const SEEDS = new URL("../seed/", import.meta.url);
export const KEYS = new URL("../keys/", import.meta.url);

export interface SeedSummary {
  readonly generation: number;
  readonly seq: number;
  readonly issued: number;
  readonly expires: number;
  readonly entries: readonly string[];
  readonly indexHash: string;
}

interface Seed {
  readonly crypto: SyloCrypto;
  readonly dir: string;
}

/** Checks the seed at `dir` for `env`, as the build of an app would: the head by `verify_head` (its expiry aside), the index by its hash and by
 * the spec's rule 9, every entry, and every blob by its name. Nothing may be left over. */
export function checkSeed(crypto: SyloCrypto, input: { dir: string; env: Environment; keys: readonly CoreKey[]; now: number }): SeedSummary | string[] {
  const head = readFileSync(join(input.dir, "head"));
  const checked = checkHead(crypto, { head, keys: input.keys, env: input.env, now: input.now, expiryAside: true });
  if (typeof checked === "string") {
    return [`the head is refused: ${checked}`];
  }
  const seed: Seed = { crypto, dir: input.dir };
  const indexHash = hex(checked.index);
  const read = readIndex(seed, indexHash);
  if (typeof read === "string") {
    return [read];
  }
  const problems = [...read.skipped.map((each) => `${each.id} would be skipped: ${each.code}`)];
  const named = new Set<string>();
  for (const entry of read.entries) {
    problems.push(...checkEntry(seed, entry, named));
  }
  problems.push(...leftovers(seed.dir, indexHash, named));
  return problems.length > 0
    ? problems
    : { generation: checked.generation, seq: checked.seq, issued: checked.issued, expires: checked.expires, entries: read.ids, indexHash };
}

/** A seed file as text, or nothing for bytes that aren't well-formed UTF-8 (a decoder that repaired them would let them pass). */
function utf8Of(bytes: Uint8Array): string | undefined {
  try {
    return utf8(bytes);
  } catch {
    return undefined;
  }
}

interface Read {
  readonly entries: readonly Record<string, unknown>[];
  readonly ids: readonly string[];
  readonly skipped: readonly { readonly id: string; readonly code: string }[];
}

/** The index a head names: found, hashing to its name, and read by the spec's rule 9; or what is wrong. */
function readIndex(seed: Seed, indexHash: string): Read | string {
  const path = join(seed.dir, "index", indexHash);
  if (!existsSync(path)) {
    return `the index the head names (${indexHash}) is not in the seed`;
  }
  const bytes = readFileSync(path);
  if (sha256(bytes) !== indexHash) {
    return "the index does not hash to its name";
  }
  const text = utf8Of(bytes);
  if (text === undefined) {
    return "the index is not well-formed UTF-8";
  }
  const read = seed.crypto.checkHubIndex(text);
  if (!read.ok) {
    return `the index is refused: ${read.code}`;
  }
  return { entries: (JSON.parse(text) as { entries: Record<string, unknown>[] }).entries, ids: read.entries, skipped: read.skipped };
}

/** One entry's blobs by their names, and the entry by the spec's rules 10 to 13. Every hash it names goes in `named`. */
function checkEntry(seed: Seed, entry: Record<string, unknown>, named: Set<string>): string[] {
  const problems: string[] = [];
  let body: string | undefined;
  for (const hash of hashesOf(entry)) {
    named.add(hash);
    // A name from the index is a path only once it is known to be a hash.
    const path = join(seed.dir, "blob", hash);
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      problems.push(`${String(entry.id)}: names a file that is not a hash`);
    } else if (!existsSync(path)) {
      problems.push(`${String(entry.id)}: blob ${hash} is not in the seed`);
    } else if (sha256(readFileSync(path)) !== hash) {
      problems.push(`${String(entry.id)}: blob ${hash} does not hash to its name`);
    } else if (hash === entry.body) {
      body = utf8Of(readFileSync(path));
      if (body === undefined) {
        problems.push(`${String(entry.id)}: its body is not well-formed UTF-8`);
      }
    }
  }
  problems.push(...pastProblems(entry));
  const verdict = seed.crypto.checkHubEntry({ entry: JSON.stringify(entry), ...(body === undefined ? {} : { body }) });
  return verdict.ok ? problems : [...problems, `${String(entry.id)}: ${verdict.code}`];
}

/** What is wrong with an app's earlier versions: the core leaves them to readers (rule 27), so a seed is held to what the build and the app read. */
function pastProblems(entry: Record<string, unknown>): string[] {
  const read = entry.kind === "app" && typeof entry.version === "number" ? readAppPast(entry.past, entry.version) : undefined;
  return read?.ok === false ? [`${String(entry.id)}: ${read.problem}`] : [];
}

/** What the seed holds that nothing names. */
function leftovers(dir: string, indexHash: string, named: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const [folder, wanted] of [
    ["index", new Set([indexHash])],
    ["blob", named],
  ] as const) {
    const names = existsSync(join(dir, folder)) ? readdirSync(join(dir, folder)) : [];
    out.push(...names.filter((name) => !wanted.has(name)).map((name) => `${folder}/${name} is in the seed and nothing names it`));
  }
  return out;
}

/** Writes a publication's files under `dir`: the head, the index it names and its blobs, replacing what was there. It replaces only a folder that
 * holds nothing but a publication's own (`head`, `index`, `blob`): a folder given by mistake is refused, not emptied. */
export function writeLayout(dir: string, files: { head?: Uint8Array; indexHash: string; index: string; blobs: ReadonlyMap<string, Uint8Array> }): void {
  if (existsSync(dir)) {
    const others = readdirSync(dir).filter((name) => !["head", "index", "blob"].includes(name));
    if (others.length > 0) {
      throw new Error(`${dir} holds ${others.join(", ")}, which no publication does: it was not replaced`);
    }
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "index"), { recursive: true });
  mkdirSync(join(dir, "blob"), { recursive: true });
  writeFileSync(join(dir, "index", files.indexHash), files.index);
  for (const [hash, bytes] of files.blobs) {
    writeFileSync(join(dir, "blob", hash), bytes);
  }
  if (files.head !== undefined) {
    writeFileSync(join(dir, "head"), files.head);
  }
}
