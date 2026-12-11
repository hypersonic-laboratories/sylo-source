// `seed --pull` (the hub spec, rule 19): the seed is a byte-exact copy of a published live head, its index and its blobs. This reads them from the Hub the way a reader does
// (rules 1 to 3: plain GETs, the two headers a fetch may carry, every file checked against its name) and writes them in the layout `seed` takes; nothing is signed.

import type { SyloCrypto } from "@sylo/crypto";
import { PRODUCTION_HUB_ORIGIN, STAGING_HUB_ORIGIN } from "@sylo/protocol/deployments";
import { hashesOf, sha256, utf8 } from "./build.ts";
import { checkHead } from "./head.ts";
import { type CoreKey, type Environment, hex } from "./keys.ts";
import { writeLayout } from "./seed.ts";

export const HUB_BASE: Readonly<Record<Environment, string>> = { staging: `${STAGING_HUB_ORIGIN}/v1/`, production: `${PRODUCTION_HUB_ORIGIN}/v1/` };

const HEAD_MAX = 2048;
const INDEX_MAX = 8 * 1024 * 1024;
const BLOB_MAX = 4 * 1024 * 1024;
const HASH = /^[0-9a-f]{64}$/;

export type Fetch = (
  url: string,
  init: { headers: Record<string, string>; redirect: "error"; credentials: "omit"; referrerPolicy: "no-referrer"; signal: AbortSignal },
) => Promise<Response>;

/** One file of the Hub, by plain GET, refused above `max` bytes. */
export async function getFile(fetcher: Fetch, url: string, max: number): Promise<Uint8Array | undefined> {
  const response = await fetcher(url, {
    headers: { accept: "*/*", "user-agent": "sylo-hub/1" },
    redirect: "error",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > max) {
    throw new Error(`${url} is over ${max} bytes`);
  }
  return bytes;
}

/** Every blob the entries name, each checked against its name before it is kept. */
async function fetchBlobs(fetcher: Fetch, base: string, entries: readonly Record<string, unknown>[]): Promise<Map<string, Uint8Array>> {
  const blobs = new Map<string, Uint8Array>();
  for (const entry of entries) {
    for (const hash of hashesOf(entry)) {
      if (!HASH.test(hash)) {
        throw new Error(`${String(entry.id)} names a file that is not a hash`);
      }
      const bytes = blobs.get(hash) ?? (await getFile(fetcher, `${base}blob/${hash}`, BLOB_MAX));
      if (bytes === undefined || sha256(bytes) !== hash) {
        throw new Error(`blob ${hash} is missing or does not hash to its name`);
      }
      blobs.set(hash, bytes);
    }
  }
  return blobs;
}

export interface Pulled {
  readonly seq: number;
  readonly generation: number;
  readonly indexHash: string;
  readonly entries: number;
}

/** Fetches the live head of `env` and what it names, checks all of it, and writes it to `dir` as a seed's files. Nothing is written when anything is wrong. */
export async function pullPublication(input: {
  readonly crypto: SyloCrypto;
  readonly env: Environment;
  readonly keys: readonly CoreKey[];
  readonly dir: string;
  readonly fetcher: Fetch;
  readonly base?: string;
}): Promise<Pulled> {
  const base = input.base ?? HUB_BASE[input.env];
  const head = await getFile(input.fetcher, `${base}head`, HEAD_MAX);
  if (head === undefined) {
    throw new Error(`the ${input.env} Hub serves no head`);
  }
  const checked = checkHead(input.crypto, { head, keys: input.keys, env: input.env, now: Date.now(), expiryAside: true });
  if (typeof checked === "string") {
    throw new Error(`the live head is refused: ${checked}`);
  }
  const indexHash = hex(checked.index);
  const indexBytes = await getFile(input.fetcher, `${base}index/${indexHash}`, INDEX_MAX);
  if (indexBytes === undefined || sha256(indexBytes) !== indexHash) {
    throw new Error("the index the live head names is missing or does not hash to its name");
  }
  const index = utf8(indexBytes);
  const read = input.crypto.checkHubIndex(index);
  if (!read.ok || read.skipped.length > 0) {
    throw new Error(`the live index is refused: ${read.ok ? read.skipped.map((each) => `${each.id} ${each.code}`).join(", ") : read.code}`);
  }
  const entries = (JSON.parse(index) as { entries: Record<string, unknown>[] }).entries;
  const blobs = await fetchBlobs(input.fetcher, base, entries);
  writeLayout(input.dir, { head, indexHash, index, blobs });
  return { seq: checked.seq, generation: checked.generation, indexHash, entries: entries.length };
}
