/**
 * The verifier of what AppHost runs, and the one place a runnable app is made. A Hub app's code reaches a host only as a `VerifiedBundle`, and the only maker of a Hub bundle
 * is `mintHubBundle`, which takes no hash, no day and no keys from its caller: it takes a `SignedIndex`, which only `verifyHubSeed` here makes, after the crypto core checked the
 * head's signature against the keys this build pins (../hub/pinned-keys.ts), and it reads the code's hash, the manifest's hash and the reviewed day from that signed index
 * itself. So whoever calls it, by whatever name or path, can only ever get a bundle of bytes whose signature verified.
 *
 * What makes that hold, at this one boundary:
 * - Nothing the caller hands in is read after it is checked. `verifyHubSeed` and `mintHubBundle` copy each input once, on entry, into plain data they own (./plain.ts), and
 *   check and use only the copy, so a getter, a proxy or an object that answers differently the second time cannot show the checks one text and the use another.
 * - The crypto core is this module's own, never the caller's: it opens it through `openCrypto` (the platform's own door, `@/core/device/crypto`), and the verifier takes no core,
 *   no clock and no keys as a parameter. A genuine `SyloCrypto` made over an engine the caller wrote (`SyloCrypto.fromNative`) is as good as a stand-in, so a core is not
 *   something a caller could be trusted to hand over. What the core is then rests on the platform's crypto files, which a review of a change to them covers.
 *
 * - `SignedIndex` and `VerifiedBundle` are opaque frozen objects; what they stand for lives only in this module's registries (`WeakMap`s keyed by those objects), so a copy, a
 *   spread, a `JSON.parse` result, a proxy, a cast or an `any` is not one: `mintHubBundle` throws for an index this module did not make, and `openBundle` answers `undefined`
 *   for a bundle it did not make, and the host then shows a refusal and makes no view.
 * - The host opens a bundle when it first holds it (./AppHost.tsx, ./AppHost.web.tsx take no html; each keeps what `openBundle` answered until it is given another bundle), and
 *   `openBundle` hashes the code again when it is asked, so the bytes a frame is made of are the bytes that were verified, checked at the moment they were opened.
 * - A Hub bundle is made only under a head that is current at the time it was read: an expired head is still read for the catalogue's pages (hub spec, rules 8 and 19), but no
 *   app of it runs.
 * - `mintDevBundle` makes the dev probe's bundle (./probe.ts), from code of this repo. It throws unless this is a development build (./devBuild.ts), so a store or production
 *   build cannot make a bundle from a string at all.
 *
 * What a bundle's review means for where it runs is ./surface.ts: any app on WebKit, only a reviewed one where the engine cannot turn WebRTC off.
 */

import { manifestSchema } from "@sylo/bundle/manifest";
import { SyloCrypto } from "@sylo/crypto";
import { type AppManifest, readAppManifest } from "@sylo/protocol/client/hub-app";

import { openCrypto } from "@/core/device/crypto";
import { sha256 } from "@/core/platform/sha256";
import { decodeBase64 } from "@/features/hub/base64";
import { PINNED_KEYS } from "@/features/hub/pinned-keys";

import { isDevBuild } from "./devBuild";
import { inlineView } from "./inline";
import type { HostManifest } from "./manifest";
import { plainCopy } from "./plain";
import { isReviewed, type Provenance } from "./surface";

declare const bundleBrand: unique symbol;
declare const indexBrand: unique symbol;

/** A bundle AppHost may run: made by `mintHubBundle` or `mintDevBundle` and by nothing else, and read only by `openBundle`. */
export interface VerifiedBundle {
  readonly [bundleBrand]: true;
}

/** A Hub index whose head this module verified against the build's pin: made by `verifyHubSeed` and by nothing else, and what `mintHubBundle` takes. */
export interface SignedIndex {
  readonly [indexBrand]: true;
}

/** What a bundle holds, as the host reads it. */
export interface OpenedBundle {
  /** The app's code, exactly the code its hash names. */
  readonly code: string;
  /** The day a person at Sylo read that code (YYYY-MM-DD), or `undefined` for a bundle no one has read. */
  readonly reviewed: string | undefined;
  /** The app's id: the Hub entry's `app`, or the probe's name. */
  readonly id: string;
  /** Where the bytes came from: the Hub's signed index (`hub`), the person's own pod (`pod`, never reviewed) or the dev probe (`dev`). */
  readonly provenance: Provenance;
  /** What the bridge lets this app's code call, sealed with the code: the manifest the signed entry vouches for, never a prop a screen picks. Deeply frozen. */
  readonly manifest: HostManifest;
}

/** The part of a seed the verifier reads (../hub/catalogue.ts, `SeedBundle`, is the whole). */
export interface SignedSeed {
  readonly env: "production" | "staging";
  readonly keys: readonly { readonly generation: number; readonly publicKey: string }[];
  readonly issued: number;
  readonly head: string;
  readonly index: { readonly hash: string; readonly text: string };
}

/** The head as the crypto core read it: its generation and `seq`, and when it was issued and runs out. */
export interface HeadRead {
  readonly generation: number;
  readonly seq: number;
  readonly issued: number;
  readonly expires: number;
}

/** The head this device already holds (rule 6): a head below it is refused as `rolled_back`. */
export interface HeadFloor {
  readonly generation: number;
  readonly seq: number;
  /** The held head's own bytes (base64): a head with this generation and `seq` passes only when it is these bytes, so a restart does not refuse the head it already read (rule 6). */
  readonly held?: string;
}

/** A seed whose head and index verified, or the code of the first check that refused it. */
export type SeedVerdict =
  | {
      readonly ok: true;
      readonly index: SignedIndex;
      /** The head had run out at the time it was read: it was read as of the day it was issued, and no app of it runs. */
      readonly stale: boolean;
      readonly head: HeadRead;
      /** What the core's `check_index` read: the ids of the entries it read, in order, and each it skipped with its code. */
      readonly entries: readonly string[];
      readonly skipped: readonly { readonly id: string; readonly code: string }[];
    }
  | { readonly ok: false; readonly code: string };

interface Sealed extends OpenedBundle {
  readonly codeHash: string;
  /** The expiry of the head a Hub bundle was minted under, in ms; absent for the dev probe's, which no head vouches for. */
  readonly expires: number | undefined;
}

/** One app of a signed index that runs in the sandbox: what its signed entry names, read from the index the head vouches for. */
interface SignedApp {
  readonly app: string;
  readonly bundle: string;
  readonly manifest: string;
  readonly reviewed: string;
}

const HASH = /^[0-9a-f]{64}$/u;
/** The crypto core's methods, as its class defined them when this module loaded: what the verifier calls, with the instance it was given. */
const CORE = Object.freeze({
  keyId: SyloCrypto.prototype.keyId,
  verifyHead: SyloCrypto.prototype.verifyHead,
  checkHubIndex: SyloCrypto.prototype.checkHubIndex,
});
const bundles = new WeakMap<object, Sealed>();
const indexes = new WeakMap<object, { readonly fresh: boolean; readonly expires: number; readonly apps: ReadonlyMap<string, SignedApp> }>();

/** The SHA-256 of `code`'s UTF-8 as 64 lowercase hex digits: the name a Hub file goes by (hub spec, rule 3). */
export function codeHashOf(code: string): string {
  return hexOf(sha256(new TextEncoder().encode(code)));
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function bytesOfHex(text: string): Uint8Array {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** `value` with every object in it frozen, so the manifest a bundle was sealed with is the manifest it is opened with. */
function freezeDeep<T>(value: T): T {
  if (typeof value === "object" && value !== null) for (const each of Object.values(value)) freezeDeep(each);
  return Object.freeze(value);
}

const cores = new Map<string, Promise<SyloCrypto>>();

/**
 * This module's crypto core for `env`, opened through the platform's own door (`openCrypto`) once and kept; a failure to open is not kept, so a later read tries again. The
 * verifier and the Hub reader (../hub/catalogue.ts) take their core from here and never from a caller.
 */
export function hubCore(env: SignedSeed["env"]): Promise<SyloCrypto> {
  let core = cores.get(env);
  if (core === undefined) {
    core = Promise.resolve().then(() => openCrypto(env));
    cores.set(env, core);
    core.catch(() => cores.delete(env));
  }
  return core;
}

/** The part of a seed the verifier reads, as checked plain data (or `undefined`): every field of it a primitive, an array of keys or the index's two strings. */
function seedOf(value: unknown): SignedSeed | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { env, keys, issued, head, index } = value as Partial<Record<keyof SignedSeed, unknown>>;
  if ((env !== "production" && env !== "staging") || typeof issued !== "number" || typeof head !== "string") return undefined;
  if (
    typeof index !== "object" ||
    index === null ||
    typeof (index as { hash?: unknown }).hash !== "string" ||
    typeof (index as { text?: unknown }).text !== "string"
  )
    return undefined;
  if (
    !Array.isArray(keys) ||
    !keys.every((key) => typeof key === "object" && key !== null && typeof key.generation === "number" && typeof key.publicKey === "string")
  )
    return undefined;
  return value as SignedSeed;
}

/**
 * Reads `seed`'s head and index as a first launch would, for the environment this build is for (hub spec, rules 6 and 9). The head is checked against the keys this build pins
 * and never against keys the seed carries, so a seed cannot certify itself: one that names a key this build does not pin is refused whole, however consistent it is, and an
 * environment with nothing pinned reads no seed.
 *
 * Nothing here comes from the caller but the seed, and the seed is read once: it is copied into plain data on entry (./plain.ts; a value that is not plain data is refused,
 * `invalid_object`) and every check and every use reads that copy. The core is this module's (`hubCore`), never one the caller made, and the time is this module's clock
 * (`Date.now()`), so a caller cannot read a head as of a time it picks. The core's methods are called as the class's own (`CORE`, taken from the class as this module loads),
 * never looked up on the object.
 */
export async function verifyHubSeed(seed: SignedSeed, env: SignedSeed["env"], floor: HeadFloor = { generation: 0, seq: 0 }): Promise<SeedVerdict> {
  let own: SignedSeed | undefined;
  try {
    own = seedOf(plainCopy(seed));
  } catch {
    return { ok: false, code: "invalid_object" };
  }
  if (own === undefined) return { ok: false, code: "invalid_object" };
  if (env !== "production" && env !== "staging") return { ok: false, code: "wrong_env" };
  if (own.env !== env) return { ok: false, code: "wrong_env" };
  const pinned = PINNED_KEYS[env];
  if (pinned.length === 0 || pinned.length > 2 || !pinned.every((key) => HASH.test(key.publicKey))) return { ok: false, code: "unknown_key" };
  if (
    own.keys.length === 0 ||
    own.keys.length > 2 ||
    !own.keys.every((key) => pinned.some((each) => each.generation === key.generation && each.publicKey === key.publicKey))
  )
    return { ok: false, code: "unknown_key" };
  let crypto: SyloCrypto;
  try {
    crypto = await hubCore(env);
  } catch {
    return { ok: false, code: "no_core" };
  }
  const now = Date.now();
  const keys = pinned.map((key) => {
    const pk = bytesOfHex(key.publicKey);
    return { kid: CORE.keyId.call(crypto, "ed25519", pk), pk, generation: key.generation };
  });
  const head = decodeBase64(own.head);
  if (head === undefined) return { ok: false, code: "invalid_object" };
  const heldHead = floor.held === undefined ? undefined : decodeBase64(floor.held);
  const ask = (at: number) =>
    CORE.verifyHead.call(crypto, {
      head,
      keys,
      env,
      accepted: { generation: floor.generation, seq: floor.seq },
      ...(heldHead === undefined ? {} : { held: heldHead }),
      now: at,
    });
  let verdict = ask(now);
  let stale = false;
  if (!verdict.ok && verdict.code === "expired") {
    // Every rule before the clock's was met, so the head is whole: read as of the day it was issued, for the pages, and say it may be out of date (rule 8). No app of it runs.
    verdict = ask(own.issued);
    stale = true;
  }
  if (!verdict.ok) return { ok: false, code: verdict.code };

  const { hash, text } = own.index;
  const named = hexOf(verdict.index);
  if (hash !== named) return { ok: false, code: "hash_mismatch" };
  if (codeHashOf(text) !== named) return { ok: false, code: "hash_mismatch" };
  const read = CORE.checkHubIndex.call(crypto, text);
  if (!read.ok) return { ok: false, code: read.code };

  const index = Object.freeze({}) as SignedIndex;
  indexes.set(index, Object.freeze({ fresh: !stale, expires: verdict.expires, apps: appsOf(text, read.entries) }));
  return {
    ok: true,
    index,
    stale,
    head: { generation: verdict.generation, seq: verdict.seq, issued: verdict.issued, expires: verdict.expires },
    entries: read.entries,
    skipped: read.skipped,
  };
}

/** The apps of a signed index that run in the sandbox, by entry id: each entry the core read, given once, with the hashes and the day it names, none of them withdrawn. */
function appsOf(text: string, read: readonly string[]): ReadonlyMap<string, SignedApp> {
  const index = JSON.parse(text) as { entries?: unknown; withdrawn?: unknown };
  const entries = (Array.isArray(index.entries) ? index.entries : []) as Record<string, unknown>[];
  const withdrawn = new Set((Array.isArray(index.withdrawn) ? index.withdrawn : []).map((each) => (each as { hash?: unknown } | null)?.hash));
  const accepted = new Set(read);
  const times = new Map<unknown, number>();
  for (const entry of entries) times.set(entry?.id, (times.get(entry?.id) ?? 0) + 1);
  const apps = new Map<string, SignedApp>();
  for (const entry of entries) {
    const { id, kind, runtime, app, bundle, manifest, reviewed } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !accepted.has(id) || times.get(id) !== 1 || kind !== "app" || runtime !== "isolate") continue;
    if (typeof app !== "string" || typeof bundle !== "string" || typeof manifest !== "string" || !HASH.test(bundle) || !HASH.test(manifest)) continue;
    if (!isReviewed(reviewed) || withdrawn.has(bundle) || withdrawn.has(manifest)) continue;
    apps.set(id, Object.freeze({ app, bundle, manifest, reviewed: reviewed as string }));
  }
  return apps;
}

/** What the bridge lets a Hub app call, from its signed manifest: the one capability it declares (`ai`) and no tables of its own, since an official app keeps its rows in Sylo. */
export function hostManifestOf(app: string, manifest: AppManifest): HostManifest {
  return { name: app, capabilities: manifest.uses.filter((use) => use.api === "ai").map(() => "ai" as const), tables: {} };
}

function seal(
  id: string,
  given: HostManifest,
  code: string,
  codeHash: string,
  reviewed: string | undefined,
  provenance: Provenance,
  expires?: number,
): VerifiedBundle {
  if (typeof code !== "string" || !HASH.test(codeHash)) throw new RangeError("a bundle is code and the hash it was verified under");
  // the manifest is read once, here, into data this module owns, and checked and sealed from that copy
  let manifest: HostManifest;
  try {
    manifest = plainCopy(given);
  } catch {
    throw new RangeError("a bundle's manifest is plain data");
  }
  if (typeof id !== "string" || id === "" || typeof manifest !== "object" || manifest === null || typeof manifest.name !== "string") {
    throw new RangeError("a bundle is an app's id and manifest with its code");
  }
  if (reviewed !== undefined && !isReviewed(reviewed)) throw new RangeError("a reviewed day is YYYY-MM-DD");
  if (codeHashOf(code) !== codeHash) throw new RangeError("the code is not the code that was signed");
  const bundle = Object.freeze({}) as VerifiedBundle;
  bundles.set(bundle, Object.freeze({ code, codeHash, reviewed, provenance, id, expires, manifest: freezeDeep(manifest) }));
  return bundle;
}

/**
 * The bundle of the Hub app `id` of a verified index, made of `files`: its code and its manifest's text, each of which must be the file the signed entry names by its hash. The
 * app's id, its host manifest and its reviewed day come from the signed entry, never from the caller. Throws a `RangeError` for an index this module did not verify, an index
 * whose head had run out (when it was verified or since), an id that is not a sandboxed app of it, and code or a manifest that is not the signed one.
 */
export function mintHubBundle(index: SignedIndex, id: string, files: { readonly code: string; readonly manifest: string }): VerifiedBundle {
  const signed = typeof index === "object" && index !== null ? indexes.get(index) : undefined;
  if (signed === undefined) throw new RangeError("a Hub bundle is made only from an index whose head verified against this build's pinned keys");
  if (!signed.fresh) throw new RangeError("the head had run out: an app runs only under a head that is current");
  // freshness was decided when the index was verified; an index held past its head's `expires` is no longer current, read on this module's own clock, as the verifier reads it (expired at the instant of `expires`)
  if (Date.now() >= signed.expires) throw new RangeError("the head had run out: an app runs only under a head that is current");
  const entry = typeof id === "string" ? signed.apps.get(id) : undefined;
  if (entry === undefined) throw new RangeError("the signed index has no app of that id that runs in the sandbox");
  // `files` is read once, here: the code and the manifest text that are checked are the ones that are used
  let own: { readonly code: unknown; readonly manifest: unknown };
  try {
    own = plainCopy(files);
  } catch {
    throw new RangeError("a bundle's files are plain data");
  }
  const { code, manifest: text } = own;
  if (typeof code !== "string") throw new RangeError("the code is not text");
  if (typeof text !== "string" || codeHashOf(text) !== entry.manifest) throw new RangeError("the manifest is not the one the signed entry names");
  const manifest = readAppManifest(text);
  if (!manifest.ok) throw new RangeError("the signed manifest does not read");
  return seal(entry.app, hostManifestOf(entry.app, manifest.manifest), code, entry.bundle, entry.reviewed, "hub", signed.expires);
}

/** What the pod's registry says of an installed app (the `bundles` frame): its id, its version and the hash its files are checked against. */
export interface PodItemRef {
  readonly id: string;
  readonly version: number;
  readonly hash: string;
}

/** The hash of a bundle's files as the bundle standard computes it (@sylo/bundle `bundleHash`), on this build's own SHA-256 since a phone has no `crypto.subtle`. */
export function podFilesHash(files: Readonly<Record<string, Uint8Array>>): string {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const path of Object.keys(files).sort()) {
    const bytes = files[path] as Uint8Array;
    parts.push(encoder.encode(`${path}\0${bytes.length}\0`), bytes);
  }
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return hexOf(sha256(all));
}

/**
 * The bundle of an app the person's own pod holds: made from the files the pod sent, after they hash to the registry's `hash`. It is never reviewed, its provenance is `pod`, and it
 * never enters the Hub's path (`mintHubBundle` is untouched). `granted` is what the person allowed on the grant sheet: the bridge's manifest is the capabilities the app declares
 * and holds, so a call for one it does not hold stops on the device before it is sent (the pod's desk checks it again).
 */
export function mintPodBundle(item: PodItemRef, files: Readonly<Record<string, Uint8Array>>, granted: readonly string[] = []): VerifiedBundle {
  let ref: PodItemRef;
  let own: Record<string, Uint8Array>;
  let held: readonly string[];
  try {
    ref = plainCopy({ id: item.id, version: item.version, hash: item.hash });
    held = plainCopy([...granted]);
    own = {};
    for (const path of Object.keys(files)) own[path] = new Uint8Array(files[path] as Uint8Array);
  } catch {
    throw new RangeError("a pod bundle is an item and its files");
  }
  if (typeof ref.id !== "string" || ref.id === "" || typeof ref.hash !== "string" || !HASH.test(ref.hash))
    throw new RangeError("a pod bundle is an item and its files");
  if (podFilesHash(own) !== ref.hash) throw new RangeError("the files are not the files the registry holds");
  const sylo = own["sylo.json"];
  if (sylo === undefined) throw new RangeError("the bundle has no manifest");
  let parsed: ReturnType<typeof manifestSchema.safeParse>;
  try {
    parsed = manifestSchema.safeParse(JSON.parse(new TextDecoder().decode(sylo)));
  } catch {
    throw new RangeError("the bundle's manifest does not read");
  }
  if (!parsed.success || parsed.data.kind !== "app" || parsed.data.id !== ref.id || parsed.data.version !== ref.version) {
    throw new RangeError("the manifest is not the app the registry named");
  }
  const app = parsed.data.app;
  const view = own[app.view];
  if (view === undefined) throw new RangeError("the bundle has no view");
  const code = inlineView(own, app.view);
  const declared = app.capabilities.map((each) => each.api as string).filter((name) => held.includes(name));
  const manifest: HostManifest = { name: ref.id, capabilities: declared, tables: Object.fromEntries(Object.keys(app.tables).map((name) => [name, {}])) };
  return seal(ref.id, manifest, code, codeHashOf(code), undefined, "pod");
}

/** The bundle of the dev probe, with a review or without one. Throws unless this is a development build. Called by the probe (./probe.ts). */
export function mintDevBundle(id: string, manifest: HostManifest, code: string, reviewed: string | undefined): VerifiedBundle {
  if (!isDevBuild()) throw new Error("a bundle made from a string exists in development builds only");
  return seal(id, manifest, code, codeHashOf(code), reviewed, "dev");
}

/**
 * What `candidate` holds when this module made it, with its code hashed again now and still the code it was verified under; `undefined` for anything else, whatever it looks like.
 * The only way to the code and the review; a host calls it to open the bundle it was given before it frames anything.
 */
export function openBundle(candidate: unknown): OpenedBundle | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined;
  const held = bundles.get(candidate);
  if (held === undefined || codeHashOf(held.code) !== held.codeHash) return undefined;
  // a bundle minted while its head was current is not opened once the head has run out, however long it was kept; the verifier's clock, as at the mint
  if (held.expires !== undefined && Date.now() >= held.expires) return undefined;
  return { code: held.code, reviewed: held.reviewed, provenance: held.provenance, id: held.id, manifest: held.manifest };
}
