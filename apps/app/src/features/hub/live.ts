/**
 * The Hub read through the person's Sylo (client protocol, rule 1110; capability `hub_live`). The Sylo reads the live signed head and hands over the head, the index and each
 * file by hash; this device trusts none of it. The head is checked with the keys this build pins and this device's own floor, as its seed is (hub spec, rules 5, 6 and 19), the
 * index by the hash the head names, and every file by its own hash before a byte of it is read. What passes is made into a bundle shaped like the seed and read by the seed's
 * own reader (./catalogue.ts, `readSeed`), so there is one reader and one set of checks. A head that fails, is below the floor or has run out is dropped and the device keeps
 * what it holds: the seed, or the last live Hub it read.
 *
 * Only a device that said `hub_live` is sent community entries (hub spec, rule 10); an older device never reaches this and keeps its seed.
 */

import { decodeBase64url as decodeBase64Url } from "@sylo/protocol/base64url";
import type { HubDataFrame, HubStateFrame } from "@sylo/protocol/client/frames";
import type { HubLiveEvent } from "@/core/chat/store";
import { type HeadFloor, verifyHubSeed } from "@/features/apps-host/bundle";
import { base64Of } from "@/features/apps-host/inline";
import { type Catalogue, type CatalogueRefusal, hashesOf, readSeed, type SeedBundle } from "./catalogue";
import { sha256Hex } from "./hash";
import { PINNED_KEYS } from "./pinned-keys";

/** The part of the chat the reader drives; the real `ChatStore` is one. */
export interface HubLiveTransport {
  readonly takesHubLive: boolean;
  hubGet(seq?: number): boolean;
  hubBlob(hash: string): boolean;
  onHubLive(listener: (event: HubLiveEvent) => void): () => void;
}

/** What one reading of the live Hub came to. `kept` means nothing changed and the device keeps what it holds. */
export type LiveRead =
  | { readonly status: "read"; readonly catalogue: Catalogue; readonly head: string }
  | { readonly status: "kept"; readonly why: "unchanged" | "unavailable" | "no_live" | "failed" | "refused"; readonly code?: string };

export const LIVE_TIMEOUT_MS = 15_000;
/** The most files asked for at once: a phone holds a few parts at a time. */
const ASKS_AT_ONCE = 4;

/** Files already read and checked, by their hash: public and content-addressed, so a later reading asks only for what is new. */
const filesKept = new Map<string, string>();

/** The most of the Hub's own files a device keeps in memory between readings. */
const KEEP_MAX = 400;

function timeout<T>(ms: number, fallback: T): { promise: Promise<T>; stop: () => void; fire: () => void; resolve: (value: T) => void } {
  let done: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    done = resolve;
  });
  const timer = setTimeout(() => done(fallback), ms);
  return { promise, stop: () => clearTimeout(timer), fire: () => done(fallback), resolve: (value) => done(value) };
}

/** The Sylo's answer to `hub_get`, or undefined when none came in time. */
function askHead(chat: HubLiveTransport, seq: number | undefined, ms: number): Promise<HubStateFrame | undefined> {
  const wait = timeout<HubStateFrame | undefined>(ms, undefined);
  const off = chat.onHubLive((event) => {
    if (event.kind === "state") wait.resolve(event.state);
  });
  if (!chat.hubGet(seq)) wait.fire();
  return wait.promise.finally(() => {
    off();
    wait.stop();
  });
}

/** The bytes of file `hash` the Sylo sends in parts, or undefined when it is missing, broken or late. The caller checks the bytes against the hash. */
function askFile(chat: HubLiveTransport, hash: string, ms: number): Promise<Uint8Array | undefined> {
  const wait = timeout<Uint8Array | undefined>(ms, undefined);
  const parts: Uint8Array[] = [];
  let next = 1;
  let total = 0;
  const off = chat.onHubLive((event) => {
    if (event.kind !== "data" || event.data.hash !== hash) return;
    const frame: HubDataFrame = event.data;
    if (frame.missing === true || frame.data === undefined || frame.part !== next) return wait.resolve(undefined);
    const bytes = decodeBase64Url(frame.data);
    if (bytes === undefined) return wait.resolve(undefined);
    total += bytes.length;
    if (total > 4 * 1024 * 1024) return wait.resolve(undefined);
    parts.push(bytes);
    next += 1;
    if (frame.last === true) {
      const whole = new Uint8Array(total);
      let at = 0;
      for (const part of parts) {
        whole.set(part, at);
        at += part.length;
      }
      wait.resolve(whole);
    }
  });
  if (!chat.hubBlob(hash)) wait.fire();
  return wait.promise.finally(() => {
    off();
    wait.stop();
  });
}

/** Every file an index names that a screen reads: what an entry names (./catalogue.ts, `hashesOf`) and the earlier versions of an app. */
function namedBy(text: string): string[] {
  const index = JSON.parse(text) as { entries?: unknown };
  const out = new Set<string>();
  for (const entry of (Array.isArray(index.entries) ? index.entries : []) as Record<string, unknown>[]) {
    for (const hash of hashesOf(entry ?? {})) out.add(hash);
    for (const past of Array.isArray(entry?.past) ? entry.past : []) {
      const each = past as { bundle?: unknown; manifest?: unknown } | string | null;
      if (typeof each === "string") out.add(each);
      else if (each !== null && typeof each === "object") for (const hash of [each.bundle, each.manifest]) if (typeof hash === "string") out.add(hash);
    }
  }
  return [...out].filter((hash) => /^[0-9a-f]{64}$/u.test(hash));
}

/**
 * Reads the Hub through the Sylo. `floor` is the highest head this device holds (its seed's, or a live one it read since): a head below it is refused. `own` are the files the
 * build already carries, base64 by hash, so only what is new crosses the connection. `held` is the `seq` of the live head already read, sent so the Sylo can say `unchanged`.
 */
export async function readLive(
  chat: HubLiveTransport,
  env: SeedBundle["env"],
  floor: HeadFloor,
  own: Readonly<Record<string, string>>,
  held?: number,
  ms: number = LIVE_TIMEOUT_MS,
): Promise<LiveRead> {
  if (!chat.takesHubLive) return { status: "kept", why: "no_live" };
  const state = await askHead(chat, held, ms);
  if (state === undefined) return { status: "kept", why: "failed" };
  if (state.unchanged === true) return { status: "kept", why: "unchanged" };
  if (state.head === undefined || state.index === undefined) return { status: "kept", why: "unavailable" };

  const headBytes = decodeBase64Url(state.head);
  const indexBytes = await askFile(chat, state.index, ms);
  if (headBytes === undefined || indexBytes === undefined || sha256Hex(indexBytes) !== state.index) return { status: "kept", why: "failed" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(indexBytes);
  } catch {
    return { status: "kept", why: "failed" };
  }
  const bundle = (blobs: Record<string, string>): SeedBundle => ({
    env,
    keys: PINNED_KEYS[env],
    // A live head that has run out is not read as of its issue day, as a seed is (rule 19): it is refused, and the device keeps what it holds.
    issued: 0,
    head: base64Of(headBytes),
    index: { hash: state.index as string, text },
    blobs,
  });

  // The head and the index first, alone: nothing is asked for on the word of an index that has not verified.
  const first = await verifyHubSeed(bundle({}), env, floor);
  if (!first.ok) return { status: "kept", why: "refused", code: first.code };

  const blobs: Record<string, string> = {};
  const wanted = namedBy(text).filter((hash) => {
    const have = own[hash] ?? filesKept.get(hash);
    if (have !== undefined) blobs[hash] = have;
    return have === undefined;
  });
  for (let from = 0; from < wanted.length; from += ASKS_AT_ONCE) {
    await Promise.all(
      wanted.slice(from, from + ASKS_AT_ONCE).map(async (hash) => {
        const bytes = await askFile(chat, hash, ms);
        // A file is kept only as the hash it was asked for names (hub spec, rule 3); a missing or wrong one leaves its entry out, as in a seed (rule 16).
        if (bytes === undefined || sha256Hex(bytes) !== hash) return;
        blobs[hash] = base64Of(bytes);
      }),
    );
  }
  for (const [hash, text64] of Object.entries(blobs)) {
    if (own[hash] === undefined && !filesKept.has(hash)) {
      if (filesKept.size >= KEEP_MAX) filesKept.delete(filesKept.keys().next().value as string);
      filesKept.set(hash, text64);
    }
  }

  const read = await readSeed(bundle(blobs), env, floor);
  if ("ok" in read) return { status: "kept", why: "refused", code: (read as CatalogueRefusal).code };
  return { status: "read", catalogue: read, head: base64Of(headBytes) };
}

/** The higher of two heads (generation first, rule 6). */
export function higher(a: HeadFloor, b: HeadFloor): HeadFloor {
  return a.generation !== b.generation ? (a.generation > b.generation ? a : b) : a.seq > b.seq || (a.seq === b.seq && a.held !== undefined) ? a : b;
}

/** Forgets the files kept between readings (a test starts clean). */
export function forgetLiveFiles(): void {
  filesKept.clear();
}
