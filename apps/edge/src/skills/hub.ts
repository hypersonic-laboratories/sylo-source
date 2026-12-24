// The Hub's index as the person's Sylo holds it (the hub spec, rules 1 to 9 and 19), read from the seed this build carries and checked as a first launch
// checks it: the head by the crypto core against the keys the build pins, the index by its hash and rule 9, every skill by `check_entry` with its body
// and files by their hashes. A skill that fails any check is left out and the rest are read (rule 16); a head or index that fails leaves no skills.
//
// Public data only: nothing here is the person's, and nothing is fetched (the seed is the index until a fetch of a newer head is built, as the app's
// reader has it). The core comes in as an interface, so a test drives every refusal.
import { checkBundle } from "@sylo/bundle/check";
import type { AppManifest as PodManifest } from "@sylo/bundle/manifest";
import { openZip } from "@sylo/bundle/zip";
import { type AppManifest, abilitiesOfManifest, MAX_BUNDLE_BYTES, reachesOfManifest, readAppManifest, utf8Length } from "@sylo/protocol/client/hub-app";
import type { KeylessCore } from "../core-memory.ts";

/** The part of the crypto core the checks use; `SyloCrypto` has it. */
export interface HubCore {
  keyId(algorithm: "ed25519", publicKey: Uint8Array): Uint8Array;
  verifyHead(input: {
    readonly head: Uint8Array;
    readonly keys: readonly { readonly kid: Uint8Array; readonly pk: Uint8Array; readonly generation: number }[];
    readonly env: "production" | "staging";
    readonly accepted: { readonly generation: number; readonly seq: number };
    /** The bytes of the head accepted before, when the reader has them: the same head again changes nothing, another of the same pair is `rolled_back`. */
    readonly held?: Uint8Array;
    readonly now: number;
  }): HeadVerdict;
  checkHubIndex(text: string): IndexVerdict;
  checkHubEntry(input: {
    readonly entry: string;
    readonly withdrawn: readonly string[];
    readonly body?: string;
  }): { readonly ok: true } | { readonly ok: false; readonly code: string };
}

/** The checks over an instance that is replaced once a call grew it: an index of a few megabytes takes about four times that. */
export function hubCoreOver(core: KeylessCore): HubCore {
  return {
    keyId: (algorithm, publicKey) => core.call((crypto) => crypto.keyId(algorithm, publicKey)),
    verifyHead: (input) => core.call((crypto) => crypto.verifyHead(input)),
    checkHubIndex: (text) => core.call((crypto) => crypto.checkHubIndex(text)),
    checkHubEntry: (input) => core.call((crypto) => crypto.checkHubEntry(input)),
  };
}

export type HeadVerdict =
  | { readonly ok: true; readonly index: Uint8Array; readonly generation: number; readonly seq: number; readonly issued: number; readonly expires: number }
  | { readonly ok: false; readonly code: string };

export type IndexVerdict =
  | { readonly ok: true; readonly entries: readonly string[]; readonly skipped: readonly { readonly id: string; readonly code: string }[] }
  | { readonly ok: false; readonly code: string };

/** The bundle a build carries (apps/hub `pnpm bundle`): the pinned keys, the head, the index as text and the files the edge reads, in base64. */
export interface HubSeed {
  readonly env: "production" | "staging";
  readonly keys: readonly { readonly generation: number; readonly publicKey: string }[];
  readonly issued: number;
  readonly head: string;
  readonly index: { readonly hash: string; readonly text: string };
  readonly blobs: Readonly<Record<string, string>>;
}

/**
 * What the checks read: a head and an index, and the files they name looked up by hash on demand (a live Hub's files are fetched when an entry needs them). `blob` answers with
 * the bytes it holds for a hash, or undefined; the reader checks every byte against the hash (rule 3) whatever answers.
 */
export interface HubMaterial {
  readonly env: "production" | "staging";
  readonly keys: HubSeed["keys"];
  readonly issued: number;
  readonly head: string;
  readonly index: { readonly hash: string; readonly text: string };
  readonly blob: (hash: string) => Promise<Uint8Array | undefined>;
  /** The head's sequence number, where the holder has verified it: what a device asking `hub_get` is told is unchanged. */
  readonly seq?: number;
}

/** The seed this build carries, as material: its files are all in hand. */
export function materialOfSeed(seed: HubSeed): HubMaterial {
  return {
    env: seed.env,
    keys: seed.keys,
    issued: seed.issued,
    head: seed.head,
    index: seed.index,
    blob: async (hash) => (Object.hasOwn(seed.blobs, hash) ? bytesOfBase64(seed.blobs[hash] ?? "") : undefined),
  };
}

/** One further file of a skill (the hub spec, rule 12). */
export interface HubFile {
  readonly name: string;
  readonly hash: string;
  readonly about: string;
}

/** Who published an entry and how it was checked, as the index says (the hub spec, rule 10): what the Hub's own page shows under the title. */
export interface HubStanding {
  readonly by: string;
  readonly author?: string;
  /** `sylo` (a person read every line), `checked` (automatic checks only) or `maintainer`; absent in the index means `sylo`. */
  readonly review: "sylo" | "checked" | "maintainer";
  /** The public report of the checks, an absolute https address. */
  readonly report?: string;
}

/** The standing members of an entry, read the way the Hub's page reads them: a value of the wrong shape is left out. */
export function standingOf(entry: Record<string, unknown>): HubStanding {
  const review = entry.review === "checked" || entry.review === "maintainer" ? entry.review : "sylo";
  const report = typeof entry.report === "string" && entry.report.startsWith("https://") && entry.report.length <= 2048 ? entry.report : undefined;
  return {
    by: typeof entry.by === "string" ? entry.by : "Sylo",
    ...(typeof entry.author === "string" ? { author: entry.author } : {}),
    review,
    ...(report === undefined ? {} : { report }),
  };
}

/** A skill entry that checked out, with the text of its body and files. */
export interface HubSkill extends HubStanding {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly reviewed: string;
  readonly rank: number;
  readonly asks: readonly string[];
  readonly uses: readonly string[];
  readonly sites: readonly string[];
  readonly needs: readonly string[];
  /** The body's hash and its text. */
  readonly hash: string;
  readonly body: string;
  /** Earlier bodies still good for routines that keep them (rule 22), by hash, newest first, with their text. */
  readonly past: readonly { readonly hash: string; readonly body: string }[];
  readonly files: readonly (HubFile & { readonly text: string })[];
}

/** A soul or an app page that checked out, kept only to be inspected as data (the commands spec, rule 190): a soul with its body, an app with its members. */
export interface HubOther extends HubStanding {
  readonly id: string;
  readonly kind: "soul" | "app";
  readonly version: number;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly reviewed: string;
  readonly hash?: string;
  readonly body?: string;
  readonly abilities: readonly string[];
  readonly reaches: readonly { readonly what: string; readonly why: string }[];
  readonly never: readonly string[];
  readonly works: readonly string[];
  /** An app that runs from a bundle (the hub spec, rule 27): its code and its manifest, each by hash with its text, the manifest read. */
  readonly isolate?: {
    readonly bundle: { readonly hash: string; readonly text: string };
    readonly manifest: { readonly hash: string; readonly text: string; readonly read: AppManifest };
  };
  /** An app that is a pod app (the hub spec, rule 29): the hash of its zip, and the bundle's files and manifest as `checkBundle` read them. */
  readonly pod?: { readonly hash: string; readonly files: Readonly<Record<string, Uint8Array>>; readonly manifest: PodManifest };
  /** False for an entry kept off every list (rule 29): found by its id alone. */
  readonly listed: boolean;
}

export interface HubSkills {
  /** The hash of the index these were read from: what a person's Sylo remembers of the Hub it last looked at for updates. */
  readonly index: string;
  readonly skills: readonly HubSkill[];
  readonly others: readonly HubOther[];
  readonly head: { readonly generation: number; readonly seq: number; readonly issued: number; readonly expires: number };
  /** Entries left out, with the code: for the log. */
  readonly skipped: readonly { readonly id: string; readonly code: string }[];
  /** The entries a withdrawal names (rule 14), with its reason, each once: an app the person added that is among them and no longer in the index is deleted from their apps. */
  readonly withdrawn: readonly { readonly entry: string; readonly why: string }[];
  /** Every hash a withdrawal names: an installed pod app whose zip is among them is stopped and deleted (rule 28). */
  readonly withdrawnHashes: ReadonlySet<string>;
}

export type HubRefusal = { readonly ok: false; readonly code: string };

const HASH = /^[0-9a-f]{64}$/u;
const SEVEN_DAYS_MS = 7 * 86_400_000;

function bytesOfHex(text: string): Uint8Array {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function bytesOfBase64(text: string): Uint8Array | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(text)) {
    return undefined;
  }
  const binary = atob(text);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hexOf(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function utf8(bytes: Uint8Array): string | undefined {
  try {
    // biome-ignore lint/style/useNamingConvention: the decoder's own option name
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** A file named by its hash, read only if it is that file (rule 3). */
async function blobBytes(seed: HubMaterial, hash: unknown): Promise<Uint8Array | undefined> {
  if (typeof hash !== "string" || !HASH.test(hash)) {
    return undefined;
  }
  const bytes = await seed.blob(hash);
  return bytes === undefined || (await sha256Hex(bytes)) !== hash ? undefined : bytes;
}

async function blobText(seed: HubMaterial, hash: unknown): Promise<string | undefined> {
  const bytes = await blobBytes(seed, hash);
  return bytes === undefined ? undefined : utf8(bytes);
}

type Verified = {
  readonly verdict: Extract<HeadVerdict, { ok: true }>;
  readonly entries: ReadonlySet<string>;
  readonly skipped: { id: string; code: string }[];
};

/** The head by the keys the build pins, then the index by the hash the head names and by rule 9: what a first launch checks before it reads an entry. */
async function verified(core: HubCore, seed: HubMaterial, now: number, env: HubSeed["env"]): Promise<Verified | HubRefusal> {
  if (seed.env !== env) {
    return { ok: false, code: "wrong_env" };
  }
  if (seed.keys.length === 0 || seed.keys.length > 2 || !seed.keys.every((key) => /^[0-9a-f]{64}$/u.test(key.publicKey))) {
    return { ok: false, code: "unknown_key" };
  }
  const keys = seed.keys.map((key) => {
    const pk = bytesOfHex(key.publicKey);
    return { kid: core.keyId("ed25519", pk), pk, generation: key.generation };
  });
  const head = bytesOfBase64(seed.head);
  if (head === undefined) {
    return { ok: false, code: "invalid_object" };
  }
  const ask = (at: number): HeadVerdict => core.verifyHead({ head, keys, env, accepted: { generation: 0, seq: 0 }, now: at });
  let verdict = ask(now);
  if (!verdict.ok && verdict.code === "expired") {
    // Every rule before the clock's was met, so the head is whole: read as of the day it was issued (rule 8).
    verdict = ask(seed.issued);
  }
  if (!verdict.ok) {
    return { ok: false, code: verdict.code };
  }
  const named = hexOf(verdict.index);
  if (seed.index.hash !== named || (await sha256Hex(new TextEncoder().encode(seed.index.text))) !== named) {
    return { ok: false, code: "hash_mismatch" };
  }
  const read = core.checkHubIndex(seed.index.text);
  return read.ok ? { verdict, entries: new Set(read.entries), skipped: [...read.skipped] } : { ok: false, code: read.code };
}

/**
 * Reads `seed` as a first launch would at time `now`, for the environment this build is for. A head that has run out is read as of the day it was
 * issued: the caller decides what an expired head allows (`freshness`).
 */
export async function readHubSkills(core: HubCore, source: HubSeed | HubMaterial, now: number, env: HubSeed["env"]): Promise<HubSkills | HubRefusal> {
  const seed = "blobs" in source ? materialOfSeed(source) : source;
  const checked = await verified(core, seed, now, env);
  if ("ok" in checked) {
    return checked;
  }
  const { verdict, entries, skipped } = checked;
  const index = JSON.parse(seed.index.text) as { entries: Record<string, unknown>[]; withdrawn: { hash: string; entry: string; why: string }[] };
  const withdrawn = new Set(index.withdrawn.map((each) => each.hash));
  const skills: HubSkill[] = [];
  const others: HubOther[] = [];
  for (const entry of index.entries) {
    if (!entries.has(String(entry.id))) {
      continue;
    }
    const made = await madeOf(core, seed, entry, withdrawn);
    if (made === undefined) {
      continue;
    }
    if (typeof made === "string") {
      skipped.push({ id: String(entry.id), code: made });
    } else if ("skill" in made) {
      skills.push(made.skill);
    } else {
      others.push(made.other);
    }
  }
  skills.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id, "en"));
  const named = new Map(index.withdrawn.map((each) => [each.entry, each.why]));
  return {
    index: seed.index.hash,
    skills,
    others,
    head: { generation: verdict.generation, seq: verdict.seq, issued: verdict.issued, expires: verdict.expires },
    skipped,
    withdrawn: [...named].map(([entry, why]) => ({ entry, why })),
    withdrawnHashes: withdrawn,
  };
}

/** An entry as the edge keeps it: a skill to follow, a soul or app to inspect, the code it is left out for, or undefined for a kind this build does not know (rule 15). */
async function madeOf(
  core: HubCore,
  seed: HubMaterial,
  entry: Record<string, unknown>,
  withdrawn: ReadonlySet<string>,
): Promise<{ readonly skill: HubSkill } | { readonly other: HubOther } | string | undefined> {
  const kind = entry.kind;
  if (kind !== "skill" && kind !== "soul" && kind !== "app") {
    return undefined;
  }
  try {
    if (kind === "skill") {
      const skill = await skillOf(core, seed, entry, withdrawn);
      return typeof skill === "string" ? skill : { skill };
    }
    const other = await otherOf(core, seed, entry, withdrawn);
    return typeof other === "string" ? other : { other };
  } catch {
    return "invalid_entry";
  }
}

/** What makes an app entry run: a bundle in a sandbox (rule 27) or a pod app's zip (rule 29), each read by its hash; or the code it is left out for. Neither is a page about an app the build has. */
async function appPartsOf(
  seed: HubMaterial,
  entry: Record<string, unknown>,
  withdrawn: ReadonlySet<string>,
): Promise<{ readonly isolate?: NonNullable<HubOther["isolate"]>; readonly pod?: NonNullable<HubOther["pod"]> } | string> {
  if (entry.kind !== "app") {
    return {};
  }
  const isolate = entry.runtime === "isolate" ? await isolateOf(seed, entry, withdrawn) : undefined;
  const pod = entry.pod === undefined ? undefined : await podOf(seed, entry, withdrawn);
  if (typeof isolate === "string" || typeof pod === "string") {
    return typeof isolate === "string" ? isolate : (pod as string);
  }
  return { ...(isolate === undefined ? {} : { isolate }), ...(pod === undefined ? {} : { pod }) };
}

async function otherOf(core: HubCore, seed: HubMaterial, entry: Record<string, unknown>, withdrawn: ReadonlySet<string>): Promise<HubOther | string> {
  if (typeof entry.body === "string" && withdrawn.has(entry.body)) {
    return "withdrawn";
  }
  const soul = entry.kind === "soul";
  const body = soul ? await blobText(seed, entry.body) : undefined;
  if (soul && body === undefined) {
    return "hash_mismatch";
  }
  const past = (Array.isArray(entry.past) ? entry.past : []).filter((hash): hash is string => typeof hash === "string" && withdrawn.has(hash));
  const verdict = core.checkHubEntry({ entry: JSON.stringify(entry), withdrawn: past, ...(body === undefined ? {} : { body }) });
  if (!verdict.ok) {
    return verdict.code;
  }
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : []);
  const parts = await appPartsOf(seed, entry, withdrawn);
  if (typeof parts === "string") {
    return parts;
  }
  return {
    ...parts,
    ...standingOf(entry),
    listed: entry.listed !== false,
    id: entry.id as string,
    kind: soul ? "soul" : "app",
    version: entry.version as number,
    title: entry.title as string,
    subtitle: entry.subtitle as string,
    description: entry.description as string,
    reviewed: entry.reviewed as string,
    ...(body === undefined ? {} : { hash: entry.body as string, body }),
    abilities: list(entry.abilities),
    reaches: (Array.isArray(entry.reaches) ? entry.reaches : []).map((each: { what?: unknown; why?: unknown }) => ({
      what: String(each.what),
      why: String(each.why),
    })),
    never: list(entry.never),
    works: list(entry.works),
  };
}

/**
 * The code and the manifest of an app that runs from a bundle, each read by its hash (rule 3): an entry whose file is missing or withdrawn, whose
 * manifest does not read, or whose page says other than its manifest does, is left out (rules 14 and 27).
 */
async function isolateOf(
  seed: HubMaterial,
  entry: Record<string, unknown>,
  withdrawn: ReadonlySet<string>,
): Promise<NonNullable<HubOther["isolate"]> | string> {
  const { bundle, manifest } = entry;
  if (typeof bundle !== "string" || typeof manifest !== "string" || entry.app !== entry.id) {
    return "invalid_entry";
  }
  if (withdrawn.has(bundle) || withdrawn.has(manifest)) {
    return "withdrawn";
  }
  const code = await blobText(seed, bundle);
  const text = await blobText(seed, manifest);
  if (code === undefined || text === undefined) {
    return "hash_mismatch";
  }
  const read = readAppManifest(text);
  if (!read.ok || utf8Length(code) > MAX_BUNDLE_BYTES) {
    return "invalid_entry";
  }
  // The page is written from the manifest (rule 27): a page that says other than the manifest allows is not shown or run.
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(entry.abilities, abilitiesOfManifest(read.manifest)) || !same(entry.reaches, reachesOfManifest(read.manifest))) {
    return "invalid_entry";
  }
  return { bundle: { hash: bundle, text: code }, manifest: { hash: manifest, text, read: read.manifest } };
}

/**
 * The zip of a pod app, read by its hash (rule 3) and checked by the standard the person's Sylo installs by: an entry whose zip is missing, withdrawn or broken, whose manifest is
 * not an app, or whose id or version is not the entry's, is left out (rules 14 and 28).
 */
async function podOf(seed: HubMaterial, entry: Record<string, unknown>, withdrawn: ReadonlySet<string>): Promise<NonNullable<HubOther["pod"]> | string> {
  const hash = entry.pod;
  if (typeof hash !== "string" || entry.runtime !== undefined) {
    return "invalid_entry";
  }
  if (withdrawn.has(hash)) {
    return "withdrawn";
  }
  const bytes = await blobBytes(seed, hash);
  if (bytes === undefined) {
    return "hash_mismatch";
  }
  try {
    const checked = await checkBundle(await openZip(bytes));
    if (!checked.ok || checked.manifest.kind !== "app" || checked.manifest.id !== entry.app || checked.manifest.version !== entry.version) {
      return "invalid_entry";
    }
    return { hash, files: checked.files, manifest: checked.manifest };
  } catch {
    return "invalid_entry";
  }
}

async function skillOf(core: HubCore, seed: HubMaterial, entry: Record<string, unknown>, withdrawn: ReadonlySet<string>): Promise<HubSkill | string> {
  const past = (Array.isArray(entry.past) ? entry.past : []).filter((hash): hash is string => typeof hash === "string");
  const files = (Array.isArray(entry.files) ? entry.files : []) as HubFile[];
  // A withdrawn body or file makes the entry unreadable (rule 14); an earlier body that was withdrawn makes it invalid (rule 12), which the core judges.
  if ([entry.body, ...files.map((file) => file.hash)].some((hash) => typeof hash === "string" && withdrawn.has(hash))) {
    return "withdrawn";
  }
  const body = await blobText(seed, entry.body);
  if (body === undefined) {
    return "hash_mismatch";
  }
  const verdict = core.checkHubEntry({ entry: JSON.stringify(entry), withdrawn: past.filter((hash) => withdrawn.has(hash)), body });
  if (!verdict.ok) {
    return verdict.code;
  }
  const fileTexts: (HubFile & { text: string })[] = [];
  for (const file of files) {
    const text = await blobText(seed, file.hash);
    if (text === undefined) {
      return "hash_mismatch";
    }
    fileTexts.push({ name: file.name, hash: file.hash, about: file.about, text });
  }
  const earlier: { hash: string; body: string }[] = [];
  for (const hash of past) {
    // A past body this build does not carry is not read: a routine that keeps it cannot be run from here (rule 22).
    const text = withdrawn.has(hash) ? undefined : await blobText(seed, hash);
    if (text !== undefined) {
      earlier.push({ hash, body: text });
    }
  }
  return {
    ...standingOf(entry),
    id: entry.id as string,
    version: entry.version as number,
    title: entry.title as string,
    subtitle: entry.subtitle as string,
    description: entry.description as string,
    reviewed: entry.reviewed as string,
    rank: entry.rank as number,
    asks: entry.asks as string[],
    uses: entry.uses as string[],
    sites: entry.sites as string[],
    needs: entry.needs as string[],
    hash: entry.body as string,
    body,
    past: earlier,
    files: fileTexts,
  };
}

/** What an expired head allows (the hub spec, rule 8): everything while it stands, the person's saved skills and a routine's kept ones for 7 days after, nothing past that. */
export type Freshness = "fresh" | "kept_only" | "none";

export function freshness(head: HubSkills["head"], now: number): Freshness {
  if (now < head.expires) {
    return "fresh";
  }
  return now < head.expires + SEVEN_DAYS_MS ? "kept_only" : "none";
}

/** The apps the Hub withdrew as a whole (rule 28): an entry skipped for a withdrawn hash, or gone from the index while a withdrawal names it. */
export function withdrawnEntries(index: HubSkills): ReadonlySet<string> {
  const out = new Set(index.skipped.filter((each) => each.code === "withdrawn").map((each) => each.id));
  for (const each of index.withdrawn) {
    if (!index.others.some((other) => other.id === each.entry)) {
      out.add(each.entry);
    }
  }
  return out;
}
