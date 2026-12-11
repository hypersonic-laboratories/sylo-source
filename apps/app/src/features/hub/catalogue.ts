/**
 * The Hub's catalogue as this build reads it (hub spec, rules 3 to 16 and 19): the build's seed, checked as a first launch checks it. The head and the index by the
 * verifier (apps-host/bundle.ts): the head by the crypto core's `verify_head` against the keys this build pins (a seed's head may have run out, rule 19: it is then
 * read at the moment it was issued, the catalogue says it may be out of date, and no app of it runs), the index by its hash and by `check_index`; then every entry by
 * `check_entry`, every body and picture by its name.
 * An entry whose files fail any of these is left out and the rest are read (rule 16); a head or index that fails leaves the Hub with no catalogue.
 *
 * Pure but for the core: the seed, the clock and the core come in, so a test drives every refusal. Nothing here fetches (the screens read a seed only).
 */
import type { SyloCrypto } from "@sylo/crypto";
import { type AppManifest, MAX_BUNDLE_BYTES, readAppManifest, readAppPast, utf8Length } from "@sylo/protocol/client/hub-app";

import { type HeadFloor, hubCore, mintHubBundle, type SignedIndex, type SignedSeed, type VerifiedBundle, verifyHubSeed } from "@/features/apps-host/bundle";
import { plainCopy } from "@/features/apps-host/plain";
import { isReviewed } from "@/features/apps-host/surface";

import { decodeBase64 } from "./base64";
import { sha256Hex } from "./hash";
import { REPORT_PREFIX } from "./source";

/**
 * The bundle a build carries (apps/hub `pnpm bundle`): the keys it was signed under, the head, the index as text and every blob in base64. The keys here are only what the seed
 * says of itself: the reader trusts the ones the build pins (./pinned-keys.ts) and refuses a seed that names any other, so a seed that arrives some other way than in the build
 * cannot certify itself.
 */
export interface SeedBundle extends SignedSeed {
  readonly env: "production" | "staging";
  readonly keys: readonly { readonly generation: number; readonly publicKey: string }[];
  /** When the head was issued, so a head that has run out can be read as it was (rule 19). */
  readonly issued: number;
  readonly head: string;
  readonly index: { readonly hash: string; readonly text: string };
  readonly blobs: Readonly<Record<string, string>>;
}

/** How an entry was reviewed (rule 10): a person at Sylo read every line, a maintainer merged it, or the automatic checks passed. */
export type Review = "sylo" | "maintainer" | "checked";

interface Base {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  /**
   * The day a person at Sylo last read every line (rule 10), as the entry's signed text says it (the crypto core checked the entry). It is a day to show, not what lets an app run:
   * that is the entry's `isolate.run`, which carries this day together with the code it vouches for (apps-host/bundle.ts).
   */
  readonly reviewed: string;
  readonly rank: number;
  /** The picture, as a `data:` address the screens draw. */
  readonly picture: string;
  /** The picture file's hash, for the page's Details. */
  readonly pictureHash: string;
  /** Where the entry's text can be read in full (rule 10). */
  readonly source: string;
  /** False for an entry kept off every list (rule 29): found by its id alone. */
  readonly listed?: boolean;
  /** For an entry that came from the community (hub spec, rule 10, from 1.10): who made it, how it was reviewed and where its public report is read. Absent on Sylo's own. */
  readonly author?: string;
  readonly review?: Review;
  readonly report?: string;
  /** The entry's card at the top of the Hub (rule 26), when it has one: the kicker over the headline, and the card's art as a `data:` address. */
  readonly story?: { readonly kicker: string; readonly title: string; readonly subtitle?: string; readonly picture: string };
}

export interface SoulEntry extends Base {
  readonly kind: "soul";
  readonly tone: string;
  readonly sample: readonly { readonly from: "person" | "sylo"; readonly text: string }[];
  /** The body, exactly: what Use sends as the personality (client protocol, rule 840), and its hash. */
  readonly body: string;
  readonly hash: string;
}

/** One of a skill's further files (rule 12), its text checked against its hash. */
export interface SkillFile {
  readonly name: string;
  readonly about: string;
  readonly hash: string;
  readonly text: string;
}

export interface SkillEntry extends Base {
  readonly kind: "skill";
  readonly asks: readonly string[];
  readonly uses: readonly string[];
  readonly sites: readonly string[];
  readonly needs: readonly string[];
  readonly hash: string;
  /** The body, exactly as signed (Markdown), and the further files it lists with their text, read by hash like the body: what "What's inside" shows. */
  readonly body: string;
  readonly files: readonly SkillFile[];
  /** What its page calls the sites it looks at ("Booking sites"), and what it says of the browser it opens (rule 26). */
  readonly sitesTitle?: string;
  readonly browserNote?: string;
}

/** One version of a Hub tool app: its number and what it was made of, each read by its hash. */
export interface AppVersion {
  readonly version: number;
  readonly manifest: AppManifest;
  readonly manifestHash: string;
  readonly code: string;
  readonly codeHash: string;
}

/** What a Hub tool app is made of, read for its audit: the manifest it was checked against and the code that runs (the hub spec, rule 27). */
export interface IsolateParts {
  readonly manifest: AppManifest;
  readonly manifestText: string;
  readonly manifestHash: string;
  readonly code: string;
  readonly codeHash: string;
  /** The code's size in bytes. */
  readonly bytes: number;
  /**
   * What AppHost runs: made by the verifier (apps-host/bundle.ts, `mintHubBundle`) from the signed index, so its code, manifest and reviewed day are the ones the head's
   * signature covers. It is not the `code` above and cannot be made from it. Absent when the head had run out: the page is read, the app does not run.
   */
  readonly run?: VerifiedBundle;
  /** The earlier versions the Hub still serves, newest first (the hub spec, rule 27); empty for an app with one version. */
  readonly past: readonly AppVersion[];
}

export interface AppPageEntry extends Base {
  readonly kind: "app";
  readonly app: string;
  /** An app that installs on a person's Sylo as a pod app (rule 29): its page is here, its code is the edge's. */
  readonly pod?: boolean;
  /** Present for an app that runs in a sandbox on the person's Sylo, from the Hub; absent for one this build ships. */
  readonly isolate?: IsolateParts;
  readonly abilities: readonly string[];
  readonly reaches: readonly { readonly what: string; readonly why: string }[];
  readonly never: readonly string[];
  readonly works: readonly string[];
  /** The screenshots, as `data:` addresses (rule 13). */
  readonly pictures: readonly string[];
  /** The store's category word ("Productivity"), and one clay picture of the app's own set for each ability, in their order (rule 26). */
  readonly category?: string;
  readonly icons: readonly string[];
}

export type HubEntry = SoulEntry | SkillEntry | AppPageEntry;

/** The one test of whether an entry goes on a shelf, in a story, a search or a list: an unlisted entry (rule 29) is found by its id alone. */
export const browsable = (entry: HubEntry): boolean => entry.listed !== false;

export interface Catalogue {
  readonly souls: readonly SoulEntry[];
  readonly skills: readonly SkillEntry[];
  /** Every app page that checked out; whether this build has that app (rule 13) is for the screen that lists them, which knows its own registry. */
  readonly apps: readonly AppPageEntry[];
  /** The head had run out when it was read: the screens say the catalogue may be out of date (rule 8), and no app of it runs (its `isolate.run` is absent). `isStale` asks again at a later time. */
  readonly stale: boolean;
  /** The head's generation and `seq` (the floor of rule 6 for whatever is read next), and when it was issued and runs out. */
  readonly head: { readonly generation: number; readonly seq: number; readonly issued: number; readonly expires: number };
  /** The entries the head withdrew whole (rule 28): the Hub has no page for them, and says why when asked for one. */
  readonly withdrawn: readonly { readonly id: string; readonly kind: string; readonly title?: string; readonly author?: string }[];
  /** Entries left out, with the code: for the log, never a screen. */
  readonly skipped: readonly { readonly id: string; readonly code: string }[];
}

/** Why the Hub has no catalogue: the code of the first check that refused it. */
export type CatalogueRefusal = { readonly ok: false; readonly code: string };

const HASH = /^[0-9a-f]{64}$/;

function utf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function blobOf(seed: SeedBundle, hash: unknown): Uint8Array | undefined {
  if (typeof hash !== "string" || !HASH.test(hash) || !Object.hasOwn(seed.blobs, hash)) {
    return undefined;
  }
  const bytes = decodeBase64(seed.blobs[hash] ?? "");
  // Named by its hash, and read only if it is that file (rule 3).
  return bytes !== undefined && sha256Hex(bytes) === hash ? bytes : undefined;
}

/** Every hash an entry names, which must all be served and all stand (rule 14). */
export function hashesOf(entry: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const name of ["picture", "body", "bundle", "manifest"]) {
    if (typeof entry[name] === "string") out.push(entry[name]);
  }
  const story = entry.story as { picture?: unknown } | null | undefined;
  if (typeof story === "object" && story !== null && typeof story.picture === "string") out.push(story.picture);
  for (const each of Array.isArray(entry.files) ? entry.files : []) out.push(String((each as { hash?: unknown } | null)?.hash));
  for (const each of Array.isArray(entry.pictures) ? entry.pictures : []) out.push(each as string);
  return out;
}

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,58}[A-Za-z0-9])?$/u;

/** The members of rule 10 from 1.10, drawn only as the signed entry carries them: an author that is not a login, a review of another word or a report outside the mirror is left out. */
function communityOf(entry: Record<string, unknown>): Pick<Base, "author" | "review" | "report"> {
  const author = typeof entry.author === "string" && GITHUB_LOGIN.test(entry.author) ? entry.author : undefined;
  const review = entry.review === "sylo" || entry.review === "maintainer" || entry.review === "checked" ? entry.review : undefined;
  const report = typeof entry.report === "string" && entry.report.length <= 2048 && entry.report.startsWith(REPORT_PREFIX) ? entry.report : undefined;
  return { ...(author === undefined ? {} : { author }), ...(review === undefined ? {} : { review }), ...(report === undefined ? {} : { report }) };
}

/** One line of text as rule 9 means it, judged here as far as a screen needs: no control, format or private-use character, nothing at either end. */
function lineOf(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || value.length === 0 || [...value].length > max || value !== value.trim()) return undefined;
  // the same characters the build holds out (apps/hub, isPlainText): the invisible fillers and variation selectors as well as the classes
  if (/[\p{C}\p{Zl}\p{Zp}\u2028\u2029\u200e\u200f\u061c]/u.test(value)) return undefined;
  return /\u034f|\u115f|\u1160|\u17b4|\u17b5|[\u180b-\u180f]|\u3164|[\ufe00-\ufe0f]|\uffa0/u.test(value) ? undefined : value;
}

/** The most a picture of hub 1.1 may weigh, and the file it must be (rule 26): the build holds to both, and a reader holds the files it draws to them too. */
const PICTURE_MAX = 524_288;
function isWebp(bytes: Uint8Array): boolean {
  const at = (from: number, text: string) => [...text].every((char, i) => bytes[from + i] === char.charCodeAt(0));
  return bytes.length <= PICTURE_MAX && bytes.length >= 12 && at(0, "RIFF") && at(8, "WEBP");
}

/** The members of hub 1.1 (rule 26) are only for drawing: one that is wrong is left out and the entry is read all the same. */
function storyOf(entry: Record<string, unknown>, seed: SeedBundle, files: ReadonlyMap<string, Uint8Array>): Base["story"] {
  const value = entry.story as { kicker?: unknown; title?: unknown; subtitle?: unknown; picture?: unknown } | null | undefined;
  if (typeof value !== "object" || value === null) return undefined;
  const kicker = lineOf(value.kicker, 24);
  const title = lineOf(value.title, 60);
  const subtitle = lineOf(value.subtitle, 120);
  const hash = typeof value.picture === "string" ? value.picture : undefined;
  const picture = hash === undefined ? undefined : files.get(hash);
  if (kicker === undefined || title === undefined || picture === undefined || hash === undefined || !isWebp(picture)) return undefined;
  return { kicker, title, ...(subtitle === undefined ? {} : { subtitle }), picture: `data:image/webp;base64,${seed.blobs[hash]}` };
}

/** Whether the catalogue's head has run out at `now`, which a screen asks when it draws, not once per launch (rule 8). */
export function isStale(catalogue: Catalogue, now: number): boolean {
  return catalogue.stale || now >= catalogue.head.expires;
}

/**
 * Reads `seed` as a first launch would, for the environment this build is for: a bundle of another environment is refused before anything in it
 * is read, so its own `env` is never what decides which environment's head is accepted.
 *
 * The seed is read once: it is copied into plain data on entry (apps-host/plain.ts), and the verifier and every page below read that copy, so what is shown is the index the
 * head signed, never another text a getter or proxy would answer later. The head and the index are the verifier's (apps-host/bundle.ts, `verifyHubSeed`): it checks the head
 * against the keys this build pins, never against keys the seed carries, with its own crypto core and its own clock, and takes neither from here. What it hands back, the
 * `SignedIndex`, is the one thing a Hub app's bundle is made from (`mintHubBundle`, in `entryOf`).
 */
export async function readSeed(given: SeedBundle, env: SeedBundle["env"], floor?: HeadFloor): Promise<Catalogue | CatalogueRefusal> {
  let seed: SeedBundle;
  try {
    seed = plainCopy(given);
  } catch {
    return { ok: false, code: "invalid_object" };
  }
  const verified = await verifyHubSeed(seed, env, floor);
  if (!verified.ok) return { ok: false, code: verified.code };
  const crypto = await hubCore(env);
  const { index: signed, stale, head } = verified;

  const index = JSON.parse(seed.index.text) as { entries: Record<string, unknown>[]; withdrawn: { hash: string }[] };
  const withdrawn = new Set(index.withdrawn.map((each) => each.hash));
  const readIds = new Set(verified.entries);
  const skipped = [...verified.skipped];
  const souls: SoulEntry[] = [];
  const skills: SkillEntry[] = [];
  const apps: AppPageEntry[] = [];
  for (const entry of index.entries) {
    const id = String(entry.id);
    // Entries of a kind this version does not know are in neither list (rule 15); `check_index` does not count them in its duplicate check.
    if (!readIds.has(id) || (entry.kind !== "soul" && entry.kind !== "skill" && entry.kind !== "app")) continue;
    let made: HubEntry | string;
    try {
      made = entryOf(crypto, seed, entry, withdrawn, stale ? undefined : signed);
    } catch {
      made = "invalid_entry";
    }
    if (typeof made === "string") {
      skipped.push({ id, code: made });
    } else if (made.kind === "soul") {
      souls.push(made);
    } else if (made.kind === "skill") {
      skills.push(made);
    } else {
      apps.push(made);
    }
  }
  const byRank = (a: Base, b: Base) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    souls: souls.sort(byRank),
    skills: skills.sort(byRank),
    apps: apps.sort(byRank),
    stale,
    head,
    withdrawn: index.entries
      .filter((each) => [...hashesOf(each), each.pod].some((hash) => typeof hash === "string" && withdrawn.has(hash)))
      .map((each) => ({
        id: String(each.id),
        kind: String(each.kind),
        ...(typeof each.title === "string" && each.title !== "" ? { title: each.title.slice(0, 80) } : {}),
        ...(communityOf(each).author === undefined ? {} : { author: communityOf(each).author }),
      })),
    skipped,
  };
}

/**
 * The earlier versions of an app (the hub spec, rule 27), each from files checked by their hashes. They only fill the page's history, so a list that is wrong
 * is no history, and a version whose file is missing, withdrawn or does not read is left out: none of these takes the app off the Hub.
 */
export function pastOf(seed: SeedBundle, entry: Record<string, unknown>, withdrawn: ReadonlySet<string>): AppVersion[] {
  const listed = readAppPast(entry.past, entry.version as number);
  if (!listed.ok) return [];
  const out: AppVersion[] = [];
  for (const each of listed.past) {
    if (withdrawn.has(each.bundle) || withdrawn.has(each.manifest)) continue;
    const codeBytes = blobOf(seed, each.bundle);
    const manifestBytes = blobOf(seed, each.manifest);
    const code = codeBytes === undefined ? undefined : utf8(codeBytes);
    const text = manifestBytes === undefined ? undefined : utf8(manifestBytes);
    const manifest = text === undefined ? undefined : readAppManifest(text);
    if (code === undefined || manifest === undefined || !manifest.ok || utf8Length(code) > MAX_BUNDLE_BYTES) continue;
    out.push({ version: each.version, manifest: manifest.manifest, manifestHash: each.manifest, code, codeHash: each.bundle });
  }
  return out;
}

/** One entry made from its files, or the code it is left out for. */
function entryOf(
  crypto: SyloCrypto,
  seed: SeedBundle,
  entry: Record<string, unknown>,
  withdrawn: ReadonlySet<string>,
  signed: SignedIndex | undefined,
): HubEntry | string {
  const named = hashesOf(entry);
  if (named.some((hash) => withdrawn.has(hash))) return "withdrawn";
  const files = new Map<string, Uint8Array>();
  for (const hash of named) {
    const bytes = blobOf(seed, hash);
    if (bytes === undefined) return "hash_mismatch";
    files.set(hash, bytes);
  }
  // An earlier body of a skill that was withdrawn makes the entry invalid (rule 12); the core is told only the hashes this entry names.
  const pastHits = (Array.isArray(entry.past) ? entry.past : []).filter((hash): hash is string => typeof hash === "string" && withdrawn.has(hash));
  const bodyBytes = typeof entry.body === "string" ? files.get(entry.body) : undefined;
  const body = bodyBytes === undefined ? undefined : utf8(bodyBytes);
  if (bodyBytes !== undefined && body === undefined) return "invalid_entry";
  const verdict = crypto.checkHubEntry({ entry: JSON.stringify(entry), withdrawn: pastHits, ...(body === undefined ? {} : { body }) });
  if (!verdict.ok) return verdict.code;
  const pictureBytes = files.get(entry.picture as string);
  if (pictureBytes === undefined || typeof entry.reviewed !== "string" || !isReviewed(entry.reviewed)) return "invalid_entry";
  // the core accepted this entry (above), so the day it carries is one that was signed
  const reviewed = entry.reviewed;
  const story = storyOf(entry, seed, files);
  const base: Base = {
    id: entry.id as string,
    version: entry.version as number,
    title: entry.title as string,
    subtitle: entry.subtitle as string,
    description: entry.description as string,
    reviewed,
    rank: entry.rank as number,
    picture: `data:image/webp;base64,${seed.blobs[entry.picture as string]}`,
    pictureHash: entry.picture as string,
    source: entry.source as string,
    listed: entry.listed !== false,
    ...communityOf(entry),
    ...(story === undefined ? {} : { story }),
  };
  if (entry.kind === "soul" && body !== undefined) {
    return { ...base, kind: "soul", tone: entry.tone as string, sample: entry.sample as SoulEntry["sample"], body, hash: entry.body as string };
  }
  if (entry.kind === "skill") {
    const sitesTitle = lineOf(entry.sitesTitle, 24);
    const browserNote = lineOf(entry.browserNote, 80);
    const listed = (Array.isArray(entry.files) ? entry.files : []) as { name: string; hash: string; about: string }[];
    const texts: SkillFile[] = [];
    for (const file of listed) {
      const text = utf8(files.get(file.hash) ?? new Uint8Array());
      if (text === undefined) return "invalid_entry";
      texts.push({ name: file.name, about: file.about, hash: file.hash, text });
    }
    if (body === undefined) return "invalid_entry";
    return {
      ...base,
      kind: "skill",
      body,
      files: texts,
      asks: entry.asks as string[],
      uses: entry.uses as string[],
      sites: entry.sites as string[],
      needs: entry.needs as string[],
      hash: entry.body as string,
      ...(sitesTitle === undefined ? {} : { sitesTitle }),
      ...(browserNote === undefined ? {} : { browserNote }),
    };
  }
  if (entry.kind === "app") {
    const category = lineOf(entry.category, 24);
    const abilities = entry.abilities as string[];
    const icons = entry.icons;
    // one picture for each ability, in their order, or none (rule 26)
    const iconsOk =
      Array.isArray(icons) && icons.length === abilities.length && icons.every((name) => typeof name === "string" && lineOf(name, 24) !== undefined);
    const shots = entry.pictures as string[];
    let isolate: IsolateParts | undefined;
    if (entry.runtime === "isolate") {
      const manifestText = utf8(files.get(entry.manifest as string) ?? new Uint8Array());
      const code = utf8(files.get(entry.bundle as string) ?? new Uint8Array());
      const manifest = manifestText === undefined ? undefined : readAppManifest(manifestText);
      if (code === undefined || manifestText === undefined || manifest === undefined || !manifest.ok) return "invalid_entry";
      // What a host runs is made by the verifier from the signed index itself: it reads the code's and the manifest's hashes and the reviewed day from the entry the head
      // vouches for, so these files are only what it checks. Under a head that has run out there is none: the page shows, the app does not run.
      let run: VerifiedBundle | undefined;
      if (signed !== undefined) {
        try {
          run = mintHubBundle(signed, entry.id as string, { code, manifest: manifestText });
        } catch {
          return "hash_mismatch";
        }
      }
      isolate = {
        ...(run === undefined ? {} : { run }),
        manifest: manifest.manifest,
        manifestText,
        manifestHash: entry.manifest as string,
        code,
        codeHash: entry.bundle as string,
        bytes: utf8Length(code),
        past: pastOf(seed, entry, withdrawn),
      };
    }
    return {
      ...base,
      ...(isolate === undefined ? {} : { isolate }),
      kind: "app",
      app: entry.app as string,
      // the zip itself is not in this build's seed: only the edge installs from it
      pod: typeof entry.pod === "string",
      abilities: entry.abilities as string[],
      reaches: entry.reaches as AppPageEntry["reaches"],
      never: entry.never as string[],
      works: entry.works as string[],
      pictures: shots.filter((hash) => isWebp(files.get(hash) ?? new Uint8Array())).map((hash) => `data:image/webp;base64,${seed.blobs[hash]}`),
      ...(category === undefined ? {} : { category }),
      icons: iconsOk ? (icons as string[]) : [],
    };
  }
  return "invalid_entry";
}
