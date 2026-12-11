// The Hub as the person's Sylo reads it while it runs (the hub spec, rules 1 to 8): the live signed head, fetched at most every 5 minutes, checked exactly as the seed is checked
// (the crypto core's `verify_head` against the keys the build pins, the index by its hash and rule 9), with the seed this build carries as the floor and the fallback. One source for
// skills, the Hub's screens, installs and updates.
//
// The cache is module scope and holds public signed data only (the head, its index, files named by their hash): nothing of any person, so it is shared by every person's object
// in the isolate. What is a person's is their floor, the highest head their Sylo has seen, kept in that object's storage and passed in: this module never goes below it, so a new
// isolate or a tampered host cannot take a person back under a withdrawal they already saw.
import type { HubSource } from "../services/hub.ts";
import { type HubCore, type HubMaterial, type HubSeed, materialOfSeed } from "./hub.ts";

/** A fetch of the head is made at most this often per isolate and environment (rule 7 says an hour as the least a reader must; the edge looks more often so a withdrawal is quick). */
export const HUB_LIVE_WINDOW_MS = 5 * 60_000;
const MAX_HEAD_BYTES = 2048;
const MAX_INDEX_BYTES = 4_194_304;
const MAX_BLOB_BYTES = 4 * 1024 * 1024;
/** The files kept by hash, most recently used last: 16 MiB. */
const BLOB_CACHE_BYTES = 16 * 1024 * 1024;
const FETCHES_AT_ONCE = 8;
const RETRY_BAD_MS = 3_600_000;
/** A head past the floor of the person's own, seen when the cache is below it, is looked for again no sooner than this. */
const BELOW_FLOOR_RETRY_MS = 30_000;
const HASH = /^[0-9a-f]{64}$/u;

/** The highest head a person's Sylo has seen: public and content-free, kept in its storage. `head` is its bytes in base64, so another head of the same pair is told. */
export interface HubFloor {
  readonly generation: number;
  readonly seq: number;
  readonly head: string;
}

export interface HubLiveHost {
  readonly seed: HubSeed;
  /** The live Hub; undefined where the place has none (the seed is then the Hub). */
  readonly source: HubSource | undefined;
  readonly core: () => HubCore;
  readonly now: () => number;
  readonly floor: () => HubFloor | undefined;
  readonly setFloor: (floor: HubFloor) => void;
  /** Content-free: ids of nothing, only counts, seqs and codes. */
  readonly log: (event: "hub.live", fields: Record<string, string | number | boolean>) => void;
  /** Runs a look past the read that started it (`waitUntil`); absent, every read waits on the look it started. */
  readonly later?: (work: Promise<void>) => void;
}

interface Held {
  readonly head: Uint8Array;
  readonly generation: number;
  readonly seq: number;
  readonly issued: number;
  readonly indexHash: string;
  readonly indexText: string;
}

interface Cache {
  held: Held | undefined;
  /** The seed's own head, as verified at the day it was issued. */
  seed: Held | undefined;
  /** When the head was last asked for: the window runs from here, a failure included. */
  checkedAt: number | undefined;
  refresh: Promise<void> | undefined;
  /** A look has ended in this isolate: what it holds stood as of a look, so a later read need not wait on the next. */
  looked: boolean;
  readonly blobs: Map<string, Uint8Array>;
  bytes: number;
  /** The fetch of each file under way: a second read of it waits on that one, so a file is fetched and counted against the cache once. */
  readonly fetching: Map<string, Promise<Uint8Array | undefined>>;
  /** Hashes that failed their check, and when: not asked for again within the hour (rule 3). */
  readonly bad: Map<string, number>;
}

type Verdict = ReturnType<HubCore["verifyHead"]>;

// biome-ignore lint/plugin: the public signed Hub head and its blobs, the same for every person and never a key or a person's data; sharing them is the point, one fetch serves every object of the isolate.
const caches = new Map<string, Cache>();

/** Forgets every cache: for tests, which share an isolate. */
export function forgetHubLive(): void {
  caches.clear();
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hexOf(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function bytesOfHex(text: string): Uint8Array {
  return Uint8Array.from({ length: text.length / 2 }, (_, i) => Number.parseInt(text.slice(i * 2, i * 2 + 2), 16));
}

function base64Of(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function bytesOfBase64(text: string): Uint8Array | undefined {
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** Compares two heads' pairs: generation first, then `seq` (rule 6). */
function compare(a: { readonly generation: number; readonly seq: number }, b: { readonly generation: number; readonly seq: number }): number {
  return a.generation - b.generation || a.seq - b.seq;
}

function cacheOf(seed: HubSeed): Cache {
  // One cache per environment and key set: the pinned keys are part of what the data was checked against.
  const name = `${seed.env}:${seed.keys.map((key) => key.publicKey).join(",")}`;
  let cache = caches.get(name);
  if (cache === undefined) {
    cache = {
      held: undefined,
      seed: undefined,
      checkedAt: undefined,
      refresh: undefined,
      looked: false,
      blobs: new Map(),
      bytes: 0,
      fetching: new Map(),
      bad: new Map(),
    };
    caches.set(name, cache);
  }
  return cache;
}

export class HubLive {
  readonly #host: HubLiveHost;

  constructor(host: HubLiveHost) {
    this.#host = host;
  }

  /**
   * The Hub this person's Sylo reads now: the live head when one is held that is not below the person's floor, else the seed, else undefined (nothing at or above the floor can be had,
   * so nothing is read rather than an older Hub). Looks for a newer head when the last look is 5 minutes old; a failed look keeps what is held. A turn's first request
   * waits on no look but an isolate's first (`#lookIfDue`).
   */
  async material(): Promise<HubMaterial | undefined> {
    const host = this.#host;
    const cache = cacheOf(host.seed);
    const floor = host.floor();
    const looking = this.#lookIfDue(cache, floor);
    if (looking !== undefined) {
      await looking;
    }
    const seed = await this.#seedHeld(cache);
    const live = cache.held;
    const chosen = live !== undefined && (seed === undefined || compare(live, seed) >= 0) ? live : seed;
    if (chosen === undefined) {
      return undefined;
    }
    if (floor !== undefined && !this.#standsAbove(chosen, floor)) {
      host.log("hub.live", { ok: false, reason: "below_floor", seq: chosen.seq });
      return undefined;
    }
    if (floor === undefined || compare(chosen, floor) > 0) {
      host.setFloor({ generation: chosen.generation, seq: chosen.seq, head: base64Of(chosen.head) });
    }
    return chosen === live ? this.#materialOf(cache, chosen) : { ...materialOfSeed(host.seed), seq: chosen.seq };
  }

  /**
   * Starts a look when one is due, and returns the look the read waits on: none once a look has ended in this isolate and what stands is the person's to read, as the
   * look then runs behind the read (`later`). A cold isolate, or a person whose floor is above what is held, still waits: what stands was never looked for, or isn't theirs.
   */
  #lookIfDue(cache: Cache, floor: HubFloor | undefined): Promise<void> | undefined {
    const host = this.#host;
    const now = host.now();
    const below = cache.held !== undefined && floor !== undefined && compare(cache.held, floor) < 0;
    const due = cache.checkedAt === undefined || now - cache.checkedAt >= (below ? BELOW_FLOOR_RETRY_MS : HUB_LIVE_WINDOW_MS);
    const standing = cache.held ?? cache.seed;
    const behind = host.later !== undefined && cache.looked && standing !== undefined && (floor === undefined || this.#standsAbove(standing, floor));
    if (host.source !== undefined && due && cache.refresh === undefined) {
      cache.refresh = this.#look(host.source, cache, now).finally(() => {
        cache.looked = true;
        cache.refresh = undefined;
      });
      if (behind) {
        host.later?.(cache.refresh);
      }
    }
    return behind ? undefined : cache.refresh;
  }

  /** Whether `held` is the person's floor or higher; at the floor's own pair it must be the same bytes (rule 6). */
  #standsAbove(held: Held, floor: HubFloor): boolean {
    const order = compare(held, floor);
    return order > 0 || (order === 0 && base64Of(held.head) === floor.head);
  }

  #materialOf(cache: Cache, held: Held): HubMaterial {
    const { seed, source } = this.#host;
    const fromSeed = materialOfSeed(seed);
    return {
      env: seed.env,
      keys: seed.keys,
      issued: held.issued,
      head: base64Of(held.head),
      seq: held.seq,
      index: { hash: held.indexHash, text: held.indexText },
      blob: (hash) => this.#blob(cache, fromSeed, source, hash),
    };
  }

  /** The seed's own head, verified as of the day it was issued (rule 8: its expiry is the caller's to read). */
  async #seedHeld(cache: Cache): Promise<Held | undefined> {
    if (cache.seed !== undefined) {
      return cache.seed;
    }
    const { seed } = this.#host;
    const head = bytesOfBase64(seed.head);
    if (head === undefined) {
      return undefined;
    }
    const verdict = this.#verify(head, { generation: 0, seq: 0 }, undefined, seed.issued);
    if (!verdict.ok) {
      return undefined;
    }
    if (hexOf(verdict.index) !== seed.index.hash) {
      return undefined;
    }
    cache.seed = {
      head,
      generation: verdict.generation,
      seq: verdict.seq,
      issued: verdict.issued,
      indexHash: seed.index.hash,
      indexText: seed.index.text,
    };
    return cache.seed;
  }

  #verify(head: Uint8Array, accepted: { generation: number; seq: number }, held: Uint8Array | undefined, now: number) {
    const { seed } = this.#host;
    const core = this.#host.core();
    const keys = seed.keys.map((key) => {
      const pk = bytesOfHex(key.publicKey);
      return { kid: core.keyId("ed25519", pk), pk, generation: key.generation };
    });
    return core.verifyHead({ head, keys, env: seed.env, accepted, ...(held === undefined ? {} : { held }), now });
  }

  /**
   * A head read as of a time it stands: at `now` when it does, and when it has run out (`expired`, which every other rule has passed) as of the day it was issued, found by
   * halving, since the head's own time is not in what a failed check returns. An expired head is kept (rule 8): its withdrawals are read all the same.
   */
  #verifyKept(head: Uint8Array, accepted: { generation: number; seq: number }, held: Uint8Array | undefined, now: number): Verdict {
    let verdict = this.#verify(head, accepted, held, now);
    if (verdict.ok || verdict.code !== "expired") {
      return verdict;
    }
    let low = 0;
    let high = now;
    for (let step = 0; step < 48 && low <= high; step++) {
      const at = Math.floor((low + high) / 2);
      verdict = this.#verify(head, accepted, held, at);
      if (verdict.ok || (verdict.code !== "expired" && verdict.code !== "not_yet_valid")) {
        return verdict;
      }
      if (verdict.code === "expired") {
        high = at - 1;
      } else {
        low = at + 1;
      }
    }
    return { ok: false, code: "expired" };
  }

  async #look(source: HubSource, cache: Cache, now: number): Promise<void> {
    cache.checkedAt = now;
    const log = this.#host.log;
    let why = "fetch_failed";
    const head = await source.get("head", MAX_HEAD_BYTES, (reason) => {
      why = `fetch_failed:${reason}`;
    });
    if (head === undefined) {
      log("hub.live", { ok: false, reason: why });
      return;
    }
    const seed = await this.#seedHeld(cache);
    const floorOf = cache.held ?? seed;
    const accepted = floorOf === undefined ? { generation: 0, seq: 0 } : { generation: floorOf.generation, seq: floorOf.seq };
    const verdict = this.#verifyKept(head, accepted, floorOf?.head, now);
    if (!verdict.ok) {
      log("hub.live", { ok: false, reason: verdict.code });
      return;
    }
    const indexHash = hexOf(verdict.index);
    if (cache.held !== undefined && cache.held.generation === verdict.generation && cache.held.seq === verdict.seq) {
      log("hub.live", { ok: true, changed: false, seq: verdict.seq });
      return;
    }
    if (floorOf !== undefined && compare(verdict, floorOf) === 0) {
      // The seed's own head again: nothing newer than what the build carries.
      log("hub.live", { ok: true, changed: false, seq: verdict.seq });
      return;
    }
    const text = await this.#indexText(source, cache, indexHash);
    if (text === undefined) {
      log("hub.live", { ok: false, reason: "index_failed", seq: verdict.seq });
      return;
    }
    const checked = this.#host.core().checkHubIndex(text);
    if (!checked.ok) {
      log("hub.live", { ok: false, reason: checked.code, seq: verdict.seq });
      return;
    }
    // The files the index names are had before the swap, so the first read of it is whole; any that cannot be had are asked for again when an entry needs them.
    await this.#prefetch(source, cache, text);
    cache.held = { head, generation: verdict.generation, seq: verdict.seq, issued: verdict.issued, indexHash, indexText: text };
    log("hub.live", { ok: true, changed: true, seq: verdict.seq, expired: verdict.expires <= this.#host.now() });
  }

  async #indexText(source: HubSource, cache: Cache, hash: string): Promise<string | undefined> {
    if (hash === this.#host.seed.index.hash) {
      return this.#host.seed.index.text;
    }
    const bytes = await source.get(`index/${hash}`, MAX_INDEX_BYTES);
    if (bytes === undefined || (await sha256Hex(bytes)) !== hash) {
      if (bytes !== undefined) {
        cache.bad.set(hash, this.#host.now());
      }
      return undefined;
    }
    try {
      // biome-ignore lint/style/useNamingConvention: the decoder's own option name
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return undefined;
    }
  }

  async #prefetch(source: HubSource, cache: Cache, indexText: string): Promise<void> {
    const seed = materialOfSeed(this.#host.seed);
    const wanted = [...new Set(indexText.match(/[0-9a-f]{64}/gu) ?? [])];
    for (let at = 0; at < wanted.length; at += FETCHES_AT_ONCE) {
      await Promise.all(wanted.slice(at, at + FETCHES_AT_ONCE).map((hash) => this.#blob(cache, seed, source, hash)));
    }
  }

  /** A file by its hash: kept, the seed's, or fetched; kept only once it is the file the hash names (rule 3). */
  async #blob(cache: Cache, seed: HubMaterial, source: HubSource | undefined, hash: string): Promise<Uint8Array | undefined> {
    if (!HASH.test(hash)) {
      return undefined;
    }
    const kept = cache.blobs.get(hash);
    if (kept !== undefined) {
      cache.blobs.delete(hash);
      cache.blobs.set(hash, kept);
      return kept;
    }
    const own = await seed.blob(hash);
    if (own !== undefined || source === undefined) {
      return own;
    }
    const failedAt = cache.bad.get(hash);
    if (failedAt !== undefined && this.#host.now() - failedAt < RETRY_BAD_MS) {
      return undefined;
    }
    let fetching = cache.fetching.get(hash);
    if (fetching === undefined) {
      fetching = this.#fetchBlob(cache, source, hash).finally(() => cache.fetching.delete(hash));
      cache.fetching.set(hash, fetching);
    }
    return fetching;
  }

  async #fetchBlob(cache: Cache, source: HubSource, hash: string): Promise<Uint8Array | undefined> {
    const bytes = await source.get(`blob/${hash}`, MAX_BLOB_BYTES);
    if (bytes === undefined) {
      return undefined;
    }
    if ((await sha256Hex(bytes)) !== hash) {
      cache.bad.set(hash, this.#host.now());
      this.#host.log("hub.live", { ok: false, reason: "hash_mismatch" });
      return undefined;
    }
    cache.blobs.set(hash, bytes);
    cache.bytes += bytes.length;
    for (const [old, held] of cache.blobs) {
      if (cache.bytes <= BLOB_CACHE_BYTES) {
        break;
      }
      cache.blobs.delete(old);
      cache.bytes -= held.length;
    }
    return bytes;
  }

  /** The file `hash` as a device asks for it: an index or a blob of the head this Sylo reads; undefined for any other. */
  async fileFor(material: HubMaterial, hash: string): Promise<Uint8Array | undefined> {
    if (hash === material.index.hash) {
      return new TextEncoder().encode(material.index.text);
    }
    if (!material.index.text.includes(hash)) {
      return undefined;
    }
    const bytes = await material.blob(hash);
    return bytes === undefined || (await sha256Hex(bytes)) !== hash ? undefined : bytes;
  }
}
