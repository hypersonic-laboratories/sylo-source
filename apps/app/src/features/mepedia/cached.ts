/**
 * What Mepedia keeps for its next launch (core/cache): the notes, the list of pages your Sylo keeps with the articles of the latest changed,
 * and the pictures. A launch draws the front, the index and the pages it opens from these at once, with no bones and no wait for the network,
 * and your Sylo's answers then take their place, quietly. Four slots, sealed, 1.6 MB at the most between them (the lane's budget is 2 MB):
 *
 *   mepedia         the notes (./noted/source `NotedLine`), newest first: everything a page, the globe and the index are worked out from  (<= 700 KB)
 *   mepedia-list    the pages your Sylo as listed: who and what each is, no article                                               (<= 80 KB)
 *   mepedia-pages   the articles of the latest changed pages, whole, as your Sylo sent them                                              (<= 400 KB)
 *   mepedia-pics    the pictures your Sylo holds for the pages: small square JPEGs, as data addresses                                      (<= 450 KB)
 *
 * The slots' names are content-free (a kind, never a title or a word). The notes and the pages are overlaid on the live sources by
 * ./cached-noted `KeptNoted` and ./cached-articles `KeptArticles`, which stand in for `LiveNoted` and `LivePages`
 * (./noted/live-link) and give way the moment their own read is whole; the pictures are restored into their store by `keepPictures` below.
 *
 * WHAT IS NEVER KEPT
 * - Sample data: the sample-data build (`MOCK`) never mounts the session bridge that opens the cache, so the cache is closed there and nothing is
 *   written or restored; the sample store (./store, ./mock) and the sample sources (./noted/sample, ./pages/sample) are not wired to it at all.
 * - A state that is only a wait: a list that hasn't been read, or that stopped part-way, never replaces what is kept. Nothing empty is written
 *   at all; a list your Sylo itself says is whole and empty (the person forgot everything) drops the slot, so the next launch can't bring it back.
 * - Anything this device was only doing: a picture chosen and not yet sent, an edit on its way, a draft.
 * - Pictures from public web addresses: those stay with expo-image's own disk cache (`cachePolicy`), as before. Mepedia has none of its own.
 */
import type { ListedPage } from "@sylo/protocol/client/frames";
import type { PageRead } from "@sylo/protocol/client/pages";

import { keepInCache } from "../../core/cache/cache";

import type { NotedLine } from "./noted/source";
import { usePictures } from "./pictures";

export const NOTES_SLOT = "mepedia";
export const LIST_SLOT = "mepedia-list";
export const PAGES_SLOT = "mepedia-pages";
export const PICTURES_SLOT = "mepedia-pics";
export const KEPT_VERSION = 1;

/** The most JSON bytes each slot holds: together under 1.7 MB, so Mepedia stays inside its 2 MB of the cache. */
export const BUDGET = { notes: 700_000, list: 80_000, pages: 400_000, pictures: 450_000, article: 40_000 } as const;

const encoder = new TextEncoder();
/** The size a value takes once written: its JSON, in bytes. */
export const sizeOf = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isStringMap = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every(isString);

// ───────────────────────────────────────────── the notes

export interface KeptNotes {
  readonly v: typeof KEPT_VERSION;
  /** Newest first, as the list holds them. */
  readonly lines: readonly NotedLine[];
  /** How many notes your Sylo as it last said. */
  readonly total?: number;
  /** Notes were left out to fit (the oldest): the kept list is not the whole one. */
  readonly truncated: boolean;
  /** The sources' quotes were left out to fit. */
  readonly bare: boolean;
}

function isLine(value: unknown): value is NotedLine {
  if (!isRecord(value) || !isString(value.id) || !isString(value.text) || !isNumber(value.at)) return false;
  if (value.by !== "sylo" && value.by !== "you" && value.by !== "import") return false;
  const { about, sources } = value;
  if (about !== undefined && !(Array.isArray(about) && about.every((each) => isRecord(each) && isString(each.name) && isString(each.kind)))) return false;
  return (
    sources === undefined ||
    (Array.isArray(sources) && sources.every((each) => isRecord(each) && isString(each.source) && (each.quote === undefined || isString(each.quote))))
  );
}

/** Whether a value read back is the kept notes of this version. */
export function isKeptNotes(value: unknown): value is KeptNotes {
  return (
    isRecord(value) &&
    value.v === KEPT_VERSION &&
    Array.isArray(value.lines) &&
    value.lines.every(isLine) &&
    (value.total === undefined || isNumber(value.total)) &&
    typeof value.truncated === "boolean" &&
    typeof value.bare === "boolean"
  );
}

/** The most items of `n` that `fits` (a prefix that fits makes every shorter one fit): found in log n tries rather than n, each a full measure. */
function largestFit(n: number, fits: (count: number) => boolean): number {
  let step = 1;
  while (step * 2 <= n) step *= 2;
  let fitting = 0;
  for (; step >= 1; step = Math.floor(step / 2)) {
    if (fitting + step <= n && fits(fitting + step)) fitting += step;
  }
  return fitting;
}

const withoutQuotes = (line: NotedLine): NotedLine =>
  line.sources?.some((each) => each.quote !== undefined) === true ? { ...line, sources: line.sources.map(({ source }) => ({ source })) } : line;

/**
 * The notes as they are kept, within `budget` bytes: all of them whole, else without their sources' quotes (the biggest part of a note, read
 * again with the live list), else the newest that fit. A faded note stays: the globe leaves it out but the list's count of them is a thing a
 * screen draws.
 */
export function keptNotes(all: readonly NotedLine[], total: number | undefined, budget: number = BUDGET.notes): KeptNotes {
  // the quotes of a sensitive note are never shown, so they are not kept at rest either
  const lines = all.map((line) => (line.sensitive === true ? withoutQuotes(line) : line));
  const make = (held: readonly NotedLine[], truncated: boolean, bare: boolean): KeptNotes => ({
    v: KEPT_VERSION,
    lines: held,
    ...(total === undefined ? {} : { total }),
    truncated,
    bare,
  });
  const whole = make(lines, false, false);
  if (sizeOf(whole) <= budget) return whole;
  const bare = lines.map(withoutQuotes);
  const unquoted = make(bare, false, true);
  if (sizeOf(unquoted) <= budget) return unquoted;
  // the newest that fit
  const fitting = largestFit(bare.length, (count) => sizeOf(make(bare.slice(0, count), true, true)) <= budget);
  return make(bare.slice(0, fitting), true, true);
}

// ───────────────────────────────────────────── the list of pages and their articles

export interface KeptList {
  readonly v: typeof KEPT_VERSION;
  /** The marker of the store the pages were read under: an article kept under another is no article of this list. */
  readonly store: string;
  readonly total?: number;
  /** Most recently changed first, as your Sylo listed them. */
  readonly pages: readonly ListedPage[];
}

export interface KeptPages {
  readonly v: typeof KEPT_VERSION;
  readonly store: string;
  /** Articles, the latest changed page first. */
  readonly reads: readonly PageRead[];
}

function isListed(value: unknown): value is ListedPage {
  return (
    isRecord(value) &&
    isString(value.page) &&
    isString(value.address) &&
    isString(value.title) &&
    isNumber(value.version) &&
    isString(value.by) &&
    isNumber(value.at) &&
    isNumber(value.size) &&
    (value.importance === undefined || isNumber(value.importance)) &&
    (value.importanceBy === undefined || value.importanceBy === "you")
  );
}

function isRead(value: unknown): value is PageRead {
  return (
    isRecord(value) &&
    isString(value.store) &&
    isString(value.page) &&
    isString(value.address) &&
    isString(value.title) &&
    isString(value.article) &&
    isNumber(value.version) &&
    isString(value.by) &&
    isNumber(value.at) &&
    isNumber(value.pins) &&
    isNumber(value.conflicts)
  );
}

export function isKeptList(value: unknown): value is KeptList {
  return (
    isRecord(value) &&
    value.v === KEPT_VERSION &&
    isString(value.store) &&
    (value.total === undefined || isNumber(value.total)) &&
    Array.isArray(value.pages) &&
    value.pages.every(isListed)
  );
}

export function isKeptPages(value: unknown): value is KeptPages {
  return isRecord(value) && value.v === KEPT_VERSION && isString(value.store) && Array.isArray(value.reads) && value.reads.every(isRead);
}

/** The pages as they are kept: the newest that fit `budget`. */
export function keptList(store: string, pages: readonly ListedPage[], total: number | undefined, budget: number = BUDGET.list): KeptList {
  const make = (held: readonly ListedPage[]): KeptList => ({ v: KEPT_VERSION, store, ...(total === undefined ? {} : { total }), pages: held });
  const whole = make(pages);
  if (sizeOf(whole) <= budget) return whole;
  const fitting = largestFit(pages.length, (count) => sizeOf(make(pages.slice(0, count))) <= budget);
  return make(pages.slice(0, fitting));
}

/**
 * The articles as they are kept: of the pages in `order` (the latest changed first), those held, each no longer than `BUDGET.article`, until
 * `budget` is used. The list is a prefix of what could be kept, so what is on the globe and at the head of the index is what is there.
 */
export function keptPages(store: string, order: readonly string[], held: (page: string) => PageRead | undefined, budget: number = BUDGET.pages): KeptPages {
  const reads: PageRead[] = [];
  let used = sizeOf({ v: KEPT_VERSION, store, reads: [] });
  for (const page of order) {
    const read = held(page);
    if (read === undefined || read.store !== store) continue;
    const size = sizeOf(read);
    if (size > BUDGET.article || used + size + 1 > budget) continue;
    reads.push(read);
    used += size + 1;
  }
  return { v: KEPT_VERSION, store, reads };
}

// ───────────────────────────────────────────── the pictures

export interface KeptPictures {
  readonly v: typeof KEPT_VERSION;
  /** What your Sylo holds, by page key, as data addresses. */
  readonly held: Readonly<Record<string, string>>;
  /** The version of each, by page key: the next sync asks only for those another device changed. */
  readonly versions: Readonly<Record<string, number>>;
}

export function isKeptPictures(value: unknown): value is KeptPictures {
  return (
    isRecord(value) &&
    value.v === KEPT_VERSION &&
    isStringMap(value.held) &&
    isRecord(value.versions) &&
    Object.values(value.versions).every(isNumber) &&
    Object.values(value.held).every((uri) => uri.startsWith("data:image/jpeg;base64,"))
  );
}

/** The pictures as they are kept within `budget` bytes: the person's own and your Sylo's first, then the rest as they came. */
export function keptPictures(
  held: Readonly<Record<string, string>>,
  versions: Readonly<Record<string, number>>,
  budget: number = BUDGET.pictures,
): KeptPictures {
  const first = ["you", "sylo"];
  const keys = [...first.filter((key) => held[key] !== undefined), ...Object.keys(held).filter((key) => !first.includes(key))];
  const kept: Record<string, string> = {};
  const keptVersions: Record<string, number> = {};
  let used = sizeOf({ v: KEPT_VERSION, held: {}, versions: {} });
  for (const key of keys) {
    const uri = held[key];
    if (uri === undefined) continue;
    const size = sizeOf(uri) + sizeOf(key) + 16;
    if (used + size > budget) continue;
    used += size;
    kept[key] = uri;
    const version = versions[key];
    if (version !== undefined) keptVersions[key] = version;
  }
  return { v: KEPT_VERSION, held: kept, versions: keptVersions };
}

const picked = new WeakMap<object, { versions: object; out: KeptPictures }>();

/** What a change of the pictures store keeps: the same value while the pictures are the same ones, so unrelated changes write nothing. */
export function pickPictures(state: { held: Readonly<Record<string, string>>; versions: Readonly<Record<string, number>> }): KeptPictures {
  const known = picked.get(state.held);
  if (known !== undefined && known.versions === state.versions) return known.out;
  const out = keptPictures(state.held, state.versions);
  picked.set(state.held, { versions: state.versions, out });
  return out;
}

/**
 * Keeps the pictures your Sylo holds in the cache: restored when the cache opens, unless your Sylo's sync has already brought some, and written a
 * moment after they change. The sync (./pictures `linkPictures`) then asks only for those this device lacks or holds another version of.
 */
export function keepPictures(): () => void {
  return keepInCache(usePictures, PICTURES_SLOT, {
    pick: pickPictures,
    isValue: isKeptPictures,
    restore: (kept) => usePictures.setState({ held: kept.held, versions: kept.versions }),
    hasLive: (state) => Object.keys(state.held).length > 0,
  });
}

keepPictures();
