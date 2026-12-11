// The Hub's build (the hub spec, rule 17): reads what was written, checks every rule of the spec through the crypto core, checks the entries
// against the command catalogue, writes what the catalogue knows (an app's abilities), and makes the index and the blobs. It fails on any entry
// the reader would skip, so nothing published is skipped. Signing the index it makes is a separate, offline step (SIGNING.md).

import { createHash } from "node:crypto";
import { HELP_LINE } from "@sylo/cli/skills";
import type { SyloCrypto } from "@sylo/crypto";
import {
  abilitiesOfManifest,
  MAX_BUNDLE_BYTES,
  neverOfManifest,
  reachesOfManifest,
  readAppManifest,
  readAppPast,
  utf8Length,
} from "@sylo/protocol/client/hub-app";
import { hubNameKey } from "@sylo/protocol/client/hub-item";
import { auditBundle, auditMessages } from "./app-audit.ts";
import { type Catalogue, has } from "./catalogue.ts";
import type { Folder, Source } from "./content.ts";
import { mirrorAddress } from "./mirror-address.ts";
import { abilitiesOfPod, type PodOpened, reachesOfPod } from "./pod.ts";

const KIND: Readonly<Record<Folder, "soul" | "skill" | "app">> = { souls: "soul", skills: "skill", apps: "app" };
const BODY_FILE: Readonly<Record<"soul" | "skill", string>> = { soul: "body.txt", skill: "body.md" };

// What of a namespace a skill needs of the person for it to work (the hub spec, rule 12): a skill's `needs` is exactly these, for the
// namespaces its `uses` reach. A namespace that isn't here needs nothing of them.
const NEEDS_OF_NAMESPACE: Readonly<Record<string, string>> = { browser: "browser", mail: "mail", calendar: "calendar", remote: "remote" };

// An app entry's namespace (the apps spec, rule 1); an app that isn't here has none. The registry itself is in the app.
const APP_NAMESPACE: Readonly<Record<string, string>> = { remote: "remote", music: "music" };

const PICTURE_MAX = 262_144;
const SCREENSHOT_MAX = 524_288;
const ABILITIES_MAX = 12;

const COMMON = ["id", "kind", "version", "title", "subtitle", "description", "reviewed", "rank", "waitsFor", "story"];
const AUTHORED: Readonly<Record<"soul" | "skill" | "app", readonly string[]>> = {
  soul: [...COMMON, "tone", "sample"],
  skill: [...COMMON, "asks", "uses", "sites", "needs", "files", "sitesTitle", "browserNote"],
  app: [...COMMON, "app", "pictures", "reaches", "never", "works", "category", "icons", "runtime", "bundle", "manifest", "past", "pod", "listed"],
};

// What the build writes for an app that runs from a bundle (the hub spec, rule 27): its page's abilities, reaches and never come from its manifest, so
// the page can't promise less or more than the manifest allows. Written by hand, they are refused.
const WRITTEN_FOR_ISOLATE = ["reaches", "never", "icons"];

// The members of hub 1.1 (the spec's rule 26): how the Hub draws an entry, never what it lets a Sylo do, so a reader that doesn't know them reads the
// entry all the same (rule 15). Their limits are the spec's.
const AUTHOR_MAX = 60;
const STORY_PICTURE_MAX = 524_288;
const KICKER_MAX = 24;
/** An app of `community/` is its zip, which is at most the bundle standard's archive limit of 128 KiB (the hub spec, rule 17), so source and archive are the same bytes. */
const COMMUNITY_ZIP_MAX = 131_072;
// What the build writes for an entry of `community/`, never the author (the hub spec, rule 10): refused when the entry.json carries one.
const COMMUNITY_SET_BY_BUILD = ["reviewed", "story", "source"];
const STORY_TITLE_MAX = 60;
const STORY_SUBTITLE_MAX = 120;
const CATEGORY_MAX = 24;
const SITES_TITLE_MAX = 24;
const BROWSER_NOTE_MAX = 80;

/** Text as the spec's rule 9 means it: one line, no control, format, private-use or unassigned character, nothing at either end. */
export function isPlainText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    [...value].length >= 1 &&
    [...value].length <= max &&
    value === value.trim() &&
    !/[\p{C}\p{Zl}\p{Zp}\u2028\u2029\u200e\u200f\u061c]/u.test(value) &&
    !/\u034f|\u115f|\u1160|\u17b4|\u17b5|[\u180b-\u180f]|\u3164|[\ufe00-\ufe0f]|\uffa0/u.test(value)
  );
}

export interface Withdrawal {
  readonly hash: string;
  readonly entry: string;
  readonly why: string;
}

export interface Held {
  readonly id: string;
  readonly waitsFor: readonly string[];
}

export interface Built {
  /** The index as it is published. */
  readonly index: string;
  readonly indexHash: string;
  /** Every body and picture the index names, by hash. */
  readonly blobs: ReadonlyMap<string, Uint8Array>;
  /** The ids of the entries in the index. */
  readonly entries: readonly string[];
  /** Entries left out until the catalogue has the namespaces they wait for. */
  readonly held: readonly Held[];
}

export type Outcome = ({ readonly ok: true } & Built) | { readonly ok: false; readonly problems: readonly string[] };

export interface BuildInput {
  readonly sources: readonly Source[];
  readonly withdrawn: unknown;
  readonly catalogue: Catalogue;
  readonly crypto: SyloCrypto;
  /** The names of the app's clay pictures (apps/app/assets/clay), which an app page's `icons` may name. */
  readonly clay?: readonly string[];
  /** The zip of each pod entry, opened and checked beforehand (`openPods`), by the entry's name: opening a zip is asynchronous and `build` is not. */
  readonly pods?: ReadonlyMap<string, PodOpened>;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** UTF-8 text that is refused rather than repaired: a malformed byte is an error, and a byte order mark stays in the text, for the core to refuse. */
export function utf8(bytes: Uint8Array): string {
  // biome-ignore lint/style/useNamingConvention: the name of TextDecoder's option
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

type Json = { [member: string]: unknown };

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((each) => typeof each === "string");

/** One entry on its way to the index: what it has found wrong so far, the files it has used, the blobs it keeps. */
class Draft {
  readonly problems: string[] = [];
  readonly used = new Set<string>();
  readonly source: Source;
  readonly blobs: Map<string, Uint8Array>;
  readonly withdrawn: ReadonlySet<string>;

  constructor(source: Source, blobs: Map<string, Uint8Array>, withdrawn: ReadonlySet<string>) {
    this.source = source;
    this.blobs = blobs;
    this.withdrawn = withdrawn;
  }

  fail(message: string): void {
    this.problems.push(`${this.source.folder}/${this.source.name}: ${message}`);
  }

  /** A file beside the entry: its bytes, or nothing after saying what is wrong with it. */
  file(name: string, limit: number | undefined, webp: boolean): Uint8Array | undefined {
    const found = this.source.files.get(name);
    this.used.add(name);
    if (found === undefined) {
      this.fail(`${name} is missing`);
    } else if (webp && !(found.length >= 12 && ascii(found, 0, 4) === "RIFF" && ascii(found, 8, 12) === "WEBP")) {
      this.fail(`${name} isn't a WebP image`);
    } else if (limit !== undefined && found.length > limit) {
      this.fail(`${name} is ${found.length} bytes, over the ${limit} a picture may be`);
    } else {
      return found;
    }
    return undefined;
  }

  /** Keeps a file's bytes to be served by their hash, and returns the hash. */
  keep(content: Uint8Array): string {
    const hash = sha256(content);
    if (this.withdrawn.has(hash)) {
      this.fail(`${hash} is withdrawn: a fixed file is a new file`);
    }
    this.blobs.set(hash, content);
    return hash;
  }

  /** A text file the entry names by hash: its text, and its hash. A part that is wrong is left out, after saying so. */
  text(name: string): { text: string | undefined; hash: string | undefined } {
    const content = this.file(name, undefined, false);
    if (content === undefined) {
      return { text: undefined, hash: undefined };
    }
    const hash = this.keep(content);
    try {
      return { text: utf8(content), hash };
    } catch {
      this.fail(`${name} isn't UTF-8`);
      return { text: undefined, hash };
    }
  }
}

interface Drafted {
  readonly entry: Json;
  readonly body: string | undefined;
  /** Further files of a skill, each Markdown as its body is (the hub spec, rule 12). */
  readonly files: readonly { readonly name: string; readonly text: string }[];
  readonly waiting: readonly string[];
}

/**
 * A title is the name a person reads, and every screen draws a reference over a message by it alone, so two entries never share one (compared as words in one case,
 * `hubNameKey`), and none ends in the " (skill: id)" that a reference carries after the name, which a screen would take for the key and not draw.
 */
const LEGACY_SUFFIX = / \((?:skill|soul|app): [a-z0-9][a-z0-9-]*\)$/u;
function titleProblems(entries: readonly { id: string; json: Json }[]): string[] {
  const found: string[] = [];
  const named = new Map<string, string>();
  for (const { id, json } of entries) {
    const title = (json as { title?: unknown }).title;
    if (typeof title !== "string") {
      continue;
    }
    if (LEGACY_SUFFIX.test(title)) {
      found.push(`${id}: the title ends in a kind and an id, which a reference reads as another item's id`);
    }
    const key = hubNameKey(title);
    const other = named.get(key);
    if (other !== undefined) {
      found.push(`${id}: the title is ${other}'s too (a reference names an item by its title, so each is its own)`);
    } else {
      named.set(key, id);
    }
  }
  return found;
}

export function build(input: BuildInput): Outcome {
  const problems: string[] = [];
  const blobs = new Map<string, Uint8Array>();
  const entries: { id: string; json: Json }[] = [];
  const held: Held[] = [];
  const withdrawn = readWithdrawn(input.withdrawn, problems);
  const withdrawnHashes = new Set(withdrawn.map((each) => each.hash));

  for (const source of input.sources) {
    const draft = new Draft(source, blobs, withdrawnHashes);
    const drafted = draftEntry(draft, input);
    if (drafted !== undefined && drafted.waiting.length > 0) {
      held.push({ id: source.name, waitsFor: drafted.waiting });
    }
    if (drafted !== undefined && draft.problems.length === 0 && !(drafted.waiting.length > 0 && drafted.entry.kind === "app")) {
      refusedByCore(draft, input.crypto, drafted, [...withdrawnHashes]);
    }
    problems.push(...draft.problems);
    if (drafted !== undefined && draft.problems.length === 0 && drafted.waiting.length === 0) {
      entries.push({ id: source.name, json: drafted.entry });
    }
  }
  problems.push(...titleProblems(entries));
  problems.push(...duplicatePods(entries));
  if (problems.length > 0) {
    return { ok: false, problems };
  }
  entries.sort((a, b) => a.id.localeCompare(b.id, "en"));
  held.sort((a, b) => a.id.localeCompare(b.id, "en"));
  return publishable(input.crypto, entries, withdrawn, blobs, held);
}

function refusedByCore(draft: Draft, crypto: SyloCrypto, drafted: Drafted, withdrawn: readonly string[]): void {
  const entry = JSON.stringify(drafted.entry);
  const verdict = crypto.checkHubEntry({ entry, ...(drafted.body === undefined ? {} : { body: drafted.body }), withdrawn });
  if (!verdict.ok) {
    draft.fail(`the core refuses it: ${verdict.code}`);
  }
  // A further file is Markdown as the body is: the same entry, read with the file's text for its body, meets the body's rule.
  for (const file of drafted.files) {
    const again = crypto.checkHubEntry({ entry, body: file.text });
    if (!again.ok) {
      draft.fail(`the core refuses ${file.name}: ${again.code}`);
    }
  }
}

/** The index the entries make, checked as a reader would read it. */
function publishable(
  crypto: SyloCrypto,
  entries: readonly { id: string; json: Json }[],
  withdrawn: readonly Withdrawal[],
  blobs: ReadonlyMap<string, Uint8Array>,
  held: readonly Held[],
): Outcome {
  const index = JSON.stringify({ hub: 1, entries: entries.map((each) => each.json), withdrawn });
  const read = crypto.checkHubIndex(index);
  if (!read.ok) {
    return { ok: false, problems: [`the index: the core refuses it: ${read.code}`] };
  }
  if (read.skipped.length > 0) {
    return { ok: false, problems: read.skipped.map((each) => `the index: ${each.id} would be skipped: ${each.code}`) };
  }
  const named = new Set(entries.flatMap((each) => hashesOf(each.json)));
  return {
    ok: true,
    index,
    indexHash: sha256(new TextEncoder().encode(index)),
    blobs: new Map([...blobs].filter(([hash]) => named.has(hash))),
    entries: entries.map((each) => each.id),
    held,
  };
}

/** The members written by hand, checked in their shape: the names they wait for, or nothing after saying what is wrong. */
function checkAuthored(draft: Draft, authored: unknown, kind: "soul" | "skill" | "app"): { authored: Json; waitsFor: string[] } | undefined {
  if (!isObject(authored)) {
    draft.fail("entry.json isn't an object");
    return undefined;
  }
  if (authored.kind !== kind) {
    draft.fail(`kind is ${JSON.stringify(authored.kind)}, but a folder of ${draft.source.folder} holds "${kind}"`);
    return undefined;
  }
  const unknown = Object.keys(authored).filter((name) => !AUTHORED[kind].includes(name));
  if (unknown.length > 0) {
    draft.fail(`${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not written by hand for a ${kind}: a typo, or something the build writes`);
    return undefined;
  }
  const waitsFor = authored.waitsFor === undefined ? [] : authored.waitsFor;
  if (!strings(waitsFor)) {
    draft.fail("waitsFor is not a list of namespaces");
    return undefined;
  }
  if (authored.id !== draft.source.name) {
    draft.fail(`id is ${JSON.stringify(authored.id)}, and the folder is named ${draft.source.name}`);
  }
  return { authored, waitsFor };
}

/**
 * An entry of `community/` is written by its author for the members the spec lets an author set; the version, the date and the address of its source are the signer's. A member the
 * build writes is refused when the author wrote it, and an app must be a pod app whose zip fits the limit.
 */
function withCommunity(draft: Draft, authored: Json, kind: "soul" | "skill" | "app"): Json {
  const meta = draft.source.community;
  if (meta === undefined) {
    return authored;
  }
  for (const name of COMMUNITY_SET_BY_BUILD) {
    if (authored[name] !== undefined) {
      draft.fail(`${name} is not written by the author of a community entry: the build writes it`);
    }
  }
  if (authored.version !== undefined && authored.version !== meta.version) {
    draft.fail(`version is ${JSON.stringify(authored.version)} and the folder is v${meta.version}`);
  }
  if (kind === "app" && typeof authored.pod !== "string") {
    draft.fail("a community app runs from a pod bundle (pod names its zip)");
  }
  if (kind === "app" && typeof authored.pod === "string" && (draft.source.files.get(authored.pod)?.length ?? 0) > COMMUNITY_ZIP_MAX) {
    draft.fail(`${authored.pod} is over the ${COMMUNITY_ZIP_MAX} bytes an app of community/ may be`);
  }
  return { ...authored, version: meta.version, reviewed: meta.reviewed };
}

/** The members of hub 1.10 (the spec, rule 10): who wrote an entry of `community/`, how it was reviewed, and where its report is. `by` stays `Sylo`. */
function addCommunity(draft: Draft, entry: Json): void {
  const meta = draft.source.community;
  if (meta === undefined) {
    return;
  }
  if (!isPlainText(meta.author, AUTHOR_MAX)) {
    draft.fail(`the author is not 1 to ${AUTHOR_MAX} plain characters`);
  }
  if (!/^https:\/\/[^\s]{1,2040}$/u.test(meta.report)) {
    draft.fail("the report is not an https address of at most 2048 characters");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(meta.reviewed)) {
    draft.fail("the date the checks passed is not YYYY-MM-DD");
  }
  Object.assign(entry, { author: meta.author, review: meta.review, report: meta.report });
}

/** The entry as the index will hold it, from what was written and what the build writes. Everything it finds wrong goes to the draft. */
function draftEntry(draft: Draft, input: BuildInput): Drafted | undefined {
  const kind = KIND[draft.source.folder];
  const shape = checkAuthored(draft, draft.source.authored, kind);
  if (shape === undefined) {
    return undefined;
  }
  const authored = withCommunity(draft, shape.authored, kind);
  const waiting = shape.waitsFor.filter((namespace) => !input.catalogue.has(namespace));
  const picture = draft.file("picture.webp", PICTURE_MAX, true);
  const entry: Json = {
    id: authored.id,
    kind,
    version: authored.version,
    title: authored.title,
    subtitle: authored.subtitle,
    description: authored.description,
    by: "Sylo",
    reviewed: authored.reviewed,
    // Where its text can be read in full (the hub spec, rule 10): the public mirror's folder of this version, or for a community entry its folder in the public
    // repository, which holds the bytes the hashes below cover.
    source: draft.source.community?.source ?? (typeof authored.version === "number" ? mirrorAddress(kind, draft.source.name, authored.version) : undefined),
    picture: picture === undefined ? undefined : draft.keep(picture),
    rank: authored.rank,
  };
  addCommunity(draft, entry);
  addStory(draft, entry, authored.story);
  const body = kind === "app" ? undefined : addBody(draft, entry, kind);
  const files: { name: string; text: string }[] = [];
  if (kind === "soul") {
    Object.assign(entry, { tone: authored.tone, sample: authored.sample });
  } else if (kind === "skill") {
    files.push(...addSkill(draft, entry, authored, input.catalogue, waiting, body));
  } else {
    addApp(draft, entry, authored, input.catalogue, waiting, input.clay ?? [], input.pods?.get(draft.source.name));
  }
  for (const name of draft.source.files.keys()) {
    if (!draft.used.has(name)) {
      draft.fail(`${name} is not used by the entry`);
    }
  }
  return { entry, body, files, waiting };
}

function addBody(draft: Draft, entry: Json, kind: "soul" | "skill"): string | undefined {
  const { text, hash } = draft.text(BODY_FILE[kind]);
  if (hash !== undefined) {
    entry.body = hash;
  }
  return text;
}

function addSkill(
  draft: Draft,
  entry: Json,
  authored: Json,
  catalogue: Catalogue,
  waiting: readonly string[],
  body: string | undefined,
): { name: string; text: string }[] {
  Object.assign(entry, { asks: authored.asks, uses: authored.uses, sites: authored.sites, needs: authored.needs });
  optionalText(draft, entry, authored, "sitesTitle", SITES_TITLE_MAX);
  optionalText(draft, entry, authored, "browserNote", BROWSER_NOTE_MAX);
  checkSkill(authored, catalogue, waiting, (message) => draft.fail(message));
  const texts: { name: string; text: string }[] = [];
  if (authored.files !== undefined) {
    entry.files = (Array.isArray(authored.files) ? authored.files : []).map((each: unknown) => {
      const item = isObject(each) ? each : {};
      const name = typeof item.name === "string" ? item.name : "";
      const { text, hash } = draft.text(name);
      if (text !== undefined) {
        texts.push({ name, text });
      }
      return { name, hash, about: item.about };
    });
  }
  for (const text of [...(body === undefined ? [] : [{ name: "its body", text: body }]), ...texts]) {
    checkMentions(text.text, text.name, authored, (message) => draft.fail(message));
    checkFlags(text.text, text.name, authored, catalogue, (message) => draft.fail(message));
    checkForged(text.text, text.name, (message) => draft.fail(message));
  }
  return texts;
}

/** An optional member that is one line of text, copied as written; one that is written wrong is a problem, not a repair. */
function optionalText(draft: Draft, entry: Json, authored: Json, name: string, max: number): void {
  if (authored[name] === undefined) {
    return;
  }
  if (isPlainText(authored[name], max)) {
    entry[name] = authored[name];
  } else {
    draft.fail(`${name} is not one line of 1 to ${max} characters`);
  }
}

/** The entry's card at the top of the Hub (rule 26): a kicker, a headline and a picture, which is a WebP beside the entry. */
function addStory(draft: Draft, entry: Json, story: unknown): void {
  if (story === undefined) {
    return;
  }
  if (!isObject(story) || Object.keys(story).some((name) => !["kicker", "title", "subtitle", "picture"].includes(name))) {
    draft.fail("story is { kicker, title, subtitle, picture } and nothing else");
    return;
  }
  if (!isPlainText(story.kicker, KICKER_MAX) || !isPlainText(story.title, STORY_TITLE_MAX)) {
    draft.fail(`a story's kicker is 1 to ${KICKER_MAX} characters and its title 1 to ${STORY_TITLE_MAX}, each one line`);
  }
  if (story.subtitle !== undefined && !isPlainText(story.subtitle, STORY_SUBTITLE_MAX)) {
    draft.fail(`a story's subtitle is 1 to ${STORY_SUBTITLE_MAX} characters, one line`);
  }
  const picture = typeof story.picture === "string" ? draft.file(story.picture, STORY_PICTURE_MAX, true) : undefined;
  if (typeof story.picture !== "string") {
    draft.fail("a story's picture names a WebP file beside the entry");
  }
  if (picture !== undefined) {
    entry.story = {
      kicker: story.kicker,
      title: story.title,
      ...(story.subtitle === undefined ? {} : { subtitle: story.subtitle }),
      picture: draft.keep(picture),
    };
  }
}

function addApp(
  draft: Draft,
  entry: Json,
  authored: Json,
  catalogue: Catalogue,
  waiting: readonly string[],
  clay: readonly string[],
  opened: PodOpened | undefined,
): void {
  entry.app = authored.app;
  if (authored.pod !== undefined) {
    addPodApp(draft, entry, authored, opened, catalogue);
    return;
  }
  if (authored.listed !== undefined) {
    draft.fail("listed is for an app that runs from a pod bundle");
  }
  if (authored.runtime !== undefined) {
    addIsolateApp(draft, entry, authored, catalogue);
    return;
  }
  if (authored.past !== undefined) {
    draft.fail("past is for an app that runs from a bundle");
  }
  optionalText(draft, entry, authored, "category", CATEGORY_MAX);
  entry.pictures = (Array.isArray(authored.pictures) ? authored.pictures : []).map((name: unknown) => {
    const content = typeof name === "string" ? draft.file(name, SCREENSHOT_MAX, true) : undefined;
    return content === undefined ? undefined : draft.keep(content);
  });
  if (waiting.length === 0) {
    entry.abilities = abilitiesOf(authored.app, catalogue, (message) => draft.fail(message));
  }
  Object.assign(entry, { reaches: authored.reaches, never: authored.never, works: authored.works });
  addIcons(draft, entry, authored, waiting, clay);
}

// An unlisted entry (the hub spec, rule 29) is found by its id alone, which carries ten random characters so it is not guessed; hidden, not secret.
const UNLISTED_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*-[a-z0-9]{10}$/u;
/** Where a pod blob is served (the hub spec, rule 1): an unlisted entry is not in the public mirror, so its `source` names its blob. */
const blobAddress = (hash: string): string => `https://hub.sylo.im/v1/blob/${hash}`;

/**
 * An app that runs as a pod app (the hub spec, rule 29): its `.sylo` zip is served by hash, and its page is written from its manifest. The manifest's version and id are the
 * entry's, so what a person is shown is the bundle that installs.
 */
function addPodApp(draft: Draft, entry: Json, authored: Json, opened: PodOpened | undefined, catalogue: Catalogue): void {
  for (const name of [...WRITTEN_FOR_ISOLATE, "pictures", "past", "runtime", "bundle", "manifest"]) {
    if (authored[name] !== undefined) {
      draft.fail(`${name} is not written for an app that runs from a pod bundle`);
    }
  }
  const zip = typeof authored.pod === "string" ? draft.file(authored.pod, undefined, false) : undefined;
  const hash = zip === undefined ? undefined : draft.keep(zip);
  if (typeof authored.app === "string" && catalogue.has(authored.app)) {
    draft.fail(`${authored.app} is a namespace of the catalogue already`);
  }
  addPodPage(draft, entry, authored, opened);
  Object.assign(entry, { pod: hash, pictures: [], never: [], works: authored.works });
  optionalText(draft, entry, authored, "category", CATEGORY_MAX);
  if (authored.listed !== undefined) {
    addUnlisted(draft, entry, authored, hash);
  }
}

/** The page of a pod app written from its manifest, which must be the entry's own version and app. */
function addPodPage(draft: Draft, entry: Json, authored: Json, opened: PodOpened | undefined): void {
  if (opened === undefined || !opened.ok) {
    draft.fail(opened === undefined ? "the pod bundle was not opened" : opened.problem);
    return;
  }
  if (opened.manifest.version !== authored.version) {
    draft.fail(`the bundle is version ${opened.manifest.version} and the entry says ${String(authored.version)}`);
  }
  if (opened.manifest.id !== authored.app) {
    draft.fail(`the bundle's id is ${opened.manifest.id} and the entry's app is ${String(authored.app)}`);
  }
  entry.abilities = abilitiesOfPod(opened.manifest, (message) => draft.fail(message));
  entry.reaches = reachesOfPod(opened.manifest, (message) => draft.fail(message));
}

function addUnlisted(draft: Draft, entry: Json, authored: Json, hash: string | undefined): void {
  if (authored.listed !== false) {
    draft.fail("listed is false, or not written");
    return;
  }
  if (typeof authored.id !== "string" || !UNLISTED_ID.test(authored.id)) {
    draft.fail("an unlisted entry's id ends in a hyphen and ten random characters of a to z and 0 to 9");
  }
  if (authored.story !== undefined) {
    draft.fail("an unlisted entry has no story: it is on no shelf");
  }
  entry.listed = false;
  if (hash !== undefined) {
    entry.source = blobAddress(hash);
  }
}

/** Two pod entries that install one app id would each overwrite the other's app. */
function duplicatePods(entries: readonly { id: string; json: Json }[]): string[] {
  const seen = new Map<string, string>();
  const found: string[] = [];
  for (const { id, json } of entries) {
    if (typeof json.pod !== "string" || typeof json.app !== "string") {
      continue;
    }
    const other = seen.get(json.app);
    if (other === undefined) {
      seen.set(json.app, id);
    } else {
      found.push(`${id}: installs the app ${json.app} that ${other} installs too`);
    }
  }
  return found;
}

/**
 * The automated check of an app's code (./appAudit.ts), run on every bundle the build publishes, the current one and each earlier version: a finding fails the build,
 * so `build`, `check` and `sign` (which builds first) refuse the app. A weak filter that finds the honest mistake, not a wall: the reviewer who signs reads the rest.
 */
function auditCode(draft: Draft, name: string, text: string): void {
  for (const message of auditMessages(name, auditBundle(text))) {
    draft.fail(message);
  }
}

/** The code and the manifest of an app that runs from a bundle, served by hash, and the page written from the manifest. */
function addIsolateFiles(draft: Draft, entry: Json, authored: Json): void {
  const bundle = typeof authored.bundle === "string" ? draft.text(authored.bundle) : undefined;
  const manifest = typeof authored.manifest === "string" ? draft.text(authored.manifest) : undefined;
  if (bundle === undefined || manifest === undefined) {
    draft.fail("bundle and manifest each name a file beside the entry");
    return;
  }
  if (bundle.hash !== undefined) {
    entry.bundle = bundle.hash;
  }
  if (manifest.hash !== undefined) {
    entry.manifest = manifest.hash;
  }
  if (bundle.text !== undefined && utf8Length(bundle.text) > MAX_BUNDLE_BYTES) {
    draft.fail(`the bundle is over ${MAX_BUNDLE_BYTES} bytes`);
  }
  if (bundle.text !== undefined) {
    auditCode(draft, String(authored.bundle), bundle.text);
  }
  if (manifest.text !== undefined) {
    const read = readAppManifest(manifest.text);
    if (!read.ok) {
      draft.fail(read.problem);
      return;
    }
    entry.abilities = abilitiesOfManifest(read.manifest);
    entry.reaches = reachesOfManifest(read.manifest);
    entry.never = neverOfManifest(read.manifest);
  }
}

/**
 * The earlier versions of an app that runs from a bundle (the hub spec, rule 27): each names its code and its manifest as files beside the entry, which are served
 * by hash like the current ones so a reader can show what changed. One that a reader would not show, or whose file is withdrawn, fails the build.
 */
function addIsolatePast(draft: Draft, entry: Json, authored: Json): void {
  if (authored.past === undefined) {
    return;
  }
  if (!Array.isArray(authored.past)) {
    draft.fail("past is a list of earlier versions");
    return;
  }
  const named = (authored.past as unknown[]).map((each) => pastFiles(draft, isObject(each) ? each : {}));
  const read = readAppPast(named, typeof entry.version === "number" ? entry.version : 0);
  if (read.ok) {
    entry.past = read.past;
  } else {
    draft.fail(read.problem);
  }
}

/** One earlier version's two files beside the entry, kept to be served, as the member the entry will hold (its own extra members are kept to be refused). */
function pastFiles(draft: Draft, item: Json): Json {
  const bundle = typeof item.bundle === "string" ? draft.text(item.bundle) : undefined;
  const manifest = typeof item.manifest === "string" ? draft.text(item.manifest) : undefined;
  if (bundle === undefined || manifest === undefined) {
    draft.fail("each earlier version names its code and its manifest as files beside the entry");
  }
  if (bundle?.text !== undefined && utf8Length(bundle.text) > MAX_BUNDLE_BYTES) {
    draft.fail(`the code of version ${String(item.version)} is over ${MAX_BUNDLE_BYTES} bytes`);
  }
  if (bundle?.text !== undefined) {
    auditCode(draft, `version ${String(item.version)}'s ${String(item.bundle)}`, bundle.text);
  }
  const read = manifest?.text === undefined ? undefined : readAppManifest(manifest.text);
  if (read?.ok === false) {
    draft.fail(`the manifest of version ${String(item.version)}: ${read.problem}`);
  }
  const { bundle: _code, manifest: _manifest, ...rest } = item;
  return { ...rest, bundle: bundle?.hash, manifest: manifest?.hash };
}

/**
 * An app that runs from a bundle (the hub spec, rule 27): its code and its manifest are served by hash, and the page is written from the manifest. The
 * app's id is the namespace its tools take, so it may not be one the catalogue already has.
 */
function addIsolateApp(draft: Draft, entry: Json, authored: Json, catalogue: Catalogue): void {
  if (authored.runtime !== "isolate") {
    draft.fail('runtime is not "isolate"');
    return;
  }
  for (const name of WRITTEN_FOR_ISOLATE) {
    if (authored[name] !== undefined) {
      draft.fail(`${name} is written from the manifest for an app that runs from a bundle`);
    }
  }
  if (authored.app !== authored.id) {
    draft.fail("the app of an app that runs from a bundle is its id: its tools take that namespace");
  }
  if (typeof authored.app === "string" && catalogue.has(authored.app)) {
    draft.fail(`${authored.app} is a namespace of the catalogue already`);
  }
  entry.runtime = "isolate";
  entry.pictures = [];
  addIsolateFiles(draft, entry, authored);
  addIsolatePast(draft, entry, authored);
  Object.assign(entry, { works: authored.works });
  optionalText(draft, entry, authored, "category", CATEGORY_MAX);
}

/** One clay picture of the app's own set for each ability, in the abilities' order, so a page draws each beside its line (rule 26). */
function addIcons(draft: Draft, entry: Json, authored: Json, waiting: readonly string[], clay: readonly string[]): void {
  if (authored.icons === undefined) {
    return;
  }
  const icons = authored.icons;
  if (!strings(icons) || !icons.every((name) => clay.includes(name))) {
    draft.fail("icons names a picture the app's clay set doesn't have");
    return;
  }
  const abilities = Array.isArray(entry.abilities) ? entry.abilities.length : undefined;
  if (waiting.length === 0 && abilities !== undefined && icons.length !== abilities) {
    draft.fail(`icons has ${icons.length} names, and the app has ${abilities} abilities: one each, in their order`);
    return;
  }
  entry.icons = icons;
}

function ascii(bytes: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...bytes.subarray(from, to));
}

/** An app's earlier versions (rule 27): their code and manifests are served, so a reader can show what changed. */
function pastHashes(entry: Json): string[] {
  const list = Array.isArray(entry.past) ? entry.past : [];
  return list.filter(isObject).flatMap((each) => [each.bundle as string, each.manifest as string]);
}

export function hashesOf(entry: Json): string[] {
  const out: string[] = [];
  for (const name of ["picture", "body", "bundle", "manifest", "pod"]) {
    if (typeof entry[name] === "string") {
      out.push(entry[name]);
    }
  }
  if (isObject(entry.story) && typeof entry.story.picture === "string") {
    out.push(entry.story.picture);
  }
  for (const each of Array.isArray(entry.files) ? entry.files : []) {
    out.push((each as Json).hash as string);
  }
  for (const each of Array.isArray(entry.pictures) ? entry.pictures : []) {
    out.push(each as string);
  }
  return [...out, ...pastHashes(entry)];
}

function readWithdrawn(value: unknown, problems: string[]): Withdrawal[] {
  if (!Array.isArray(value)) {
    problems.push("withdrawn.json isn't a list");
    return [];
  }
  const out: Withdrawal[] = [];
  for (const each of value) {
    if (!isObject(each) || typeof each.hash !== "string" || typeof each.entry !== "string" || typeof each.why !== "string") {
      problems.push("withdrawn.json holds an item that isn't { hash, entry, why }");
    } else {
      out.push({ hash: each.hash, entry: each.entry, why: each.why });
    }
  }
  return out;
}

/** The rules a skill's `uses`, `sites` and `needs` meet against the catalogue (the hub spec, rules 12 and 17). */
function checkSkill(authored: Json, catalogue: Catalogue, waiting: readonly string[], fail: (message: string) => void): void {
  const uses = strings(authored.uses) ? authored.uses : [];
  const sites = strings(authored.sites) ? authored.sites : [];
  const needs = strings(authored.needs) ? authored.needs : [];
  for (const command of uses) {
    const [namespace] = command.split(" ");
    if (!has(catalogue, command) && !(namespace !== undefined && waiting.includes(namespace))) {
      fail(`"${command}" is not a command of the catalogue`);
    }
  }
  const derived = [...new Set(uses.flatMap((command) => NEEDS_OF_NAMESPACE[command.split(" ")[0] ?? ""] ?? []))];
  const written = [...needs].sort();
  if (written.join(",") !== [...derived].sort().join(",")) {
    fail(`needs is [${needs.join(", ")}], and what its commands need is [${derived.join(", ")}]`);
  }
  // A skill says the job, never where to do it: a list of sites reads as a limit to the run that follows it (the commands spec, rule 184, 1.95
  // made it shown only, and a model still reads "the sites it is for" as the sites it may use), so the Hub's own skills list none.
  if (sites.length > 0) {
    fail("it lists sites, and a skill is not for any one site: say the job and let the run go where it must");
  }
}

// What a restricted run may call besides a skill's `uses` (the commands spec, rule 184).
const ALWAYS_ALLOWED: readonly string[] = ["help", "skill search", "ui", "time", "about"];

/** A skill's body names only commands its run may call: one it names that the restriction would refuse (the commands spec, rule 184) makes the
 * run fail at the step the person is waiting on. */
function checkMentions(body: string, where: string, authored: Json, fail: (message: string) => void): void {
  const uses = strings(authored.uses) ? authored.uses : [];
  for (const [, namespace, action] of body.matchAll(/`sylo ([a-z][a-z0-9-]*)(?: ([a-z][a-z0-9-]*))?/g)) {
    const named = action === undefined ? (namespace as string) : `${namespace} ${action}`;
    if (!uses.includes(named) && !ALWAYS_ALLOWED.includes(named) && !ALWAYS_ALLOWED.includes(namespace as string)) {
      fail(`${where} tells the model to run \`sylo ${named}\`, which its uses don't list`);
    }
  }
}

/**
 * A skill names the flags of its own commands only. A body that writes `--flag` for a flag that none of the commands it uses (nor the ones every
 * run may call) takes is a stale instruction waiting to happen: a command that is renamed or changed would leave the skill telling the model a form
 * that no longer exists, so the build refuses it. A skill says the job; the command's own help, which `sylo skill read` prints after the body, says
 * how.
 */
function checkFlags(text: string, where: string, authored: Json, catalogue: Catalogue, fail: (message: string) => void): void {
  const known = flagsOf(strings(authored.uses) ? authored.uses : [], catalogue);
  if (known === undefined) {
    return;
  }
  const named = new Set([...text.matchAll(/(?<![\w-])--([a-z][a-z0-9]*(?:-[a-z0-9]+)*)/g)].map((found) => found[1] as string));
  for (const flag of named) {
    if (!known.has(flag)) {
      fail(`${where} names --${flag}, which none of the commands it uses takes`);
    }
  }
}

/** The flags of the commands in `uses` and of those every run may call; undefined when a command's namespace is not in the catalogue yet (a skill that waits for it). */
function flagsOf(uses: readonly string[], catalogue: Catalogue): Set<string> | undefined {
  if (uses.some((command) => !catalogue.has(command.split(" ")[0] ?? ""))) {
    return undefined;
  }
  const known = new Set<string>(["help"]);
  for (const command of [...uses, ...ALWAYS_ALLOWED]) {
    const [namespace, action] = command.split(" ");
    for (const each of (catalogue.get(namespace ?? "") ?? []).filter((one) => action === undefined || one.name === action)) {
      for (const flag of each.flags) {
        known.add(flag);
      }
    }
  }
  return known;
}

/**
 * What `sylo skill read` puts after a body is ours: the line that says the help is right and the pages of the commands. A body or further file that carries
 * that line, or a line that opens as a help page does (`sylo remind add: ...`), could pass for it where no real page follows, so the build refuses it.
 */
function checkForged(text: string, where: string, fail: (message: string) => void): void {
  if (text.includes(HELP_LINE) || /^[\s>*-]*sylo [a-z][a-z0-9-]* [a-z][a-z0-9-]*: /m.test(text)) {
    fail(`${where} carries the line or a page that sylo skill read puts after the body`);
  }
}

/** An app's abilities, written from the `says` of its namespace's actions (the hub spec, rule 17), so a page can't promise what the tools don't do. */
function abilitiesOf(app: unknown, catalogue: Catalogue, fail: (message: string) => void): string[] {
  const namespace = typeof app === "string" ? APP_NAMESPACE[app] : undefined;
  if (namespace === undefined) {
    fail(`${JSON.stringify(app)} is not an app with a namespace, so it has no abilities to write`);
    return [];
  }
  const says: string[] = [];
  for (const action of catalogue.get(namespace) ?? []) {
    if (action.says === undefined) {
      fail(`${namespace} ${action.name} carries no says`);
    } else if (!says.includes(action.says)) {
      says.push(action.says);
    }
  }
  if (says.length > ABILITIES_MAX) {
    fail(`${says.length} distinct says, and an app lists at most ${ABILITIES_MAX} abilities`);
  }
  return says;
}
