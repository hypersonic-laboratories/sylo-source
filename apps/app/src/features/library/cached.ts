/**
 * What the Library keeps for its next launch (core/cache), in one slot:
 *
 *   library   the items list as the grid and its filters need it: each item's kind, title, who put it there, when, where it came from, its file's
 *             name, type and size, and the small structured facts of its kind (a receipt's total and status, a photo's size, a link's domain).
 *             About 0.8 KB an item, so 200 items (the most a person keeps) are about 160 KB; KEEP_BYTES stops it at 400 KB.
 *
 * NOT kept: a file's contents (a document's or email's body: the viewer reads it from your Sylo when it opens) and a picture's bytes. A photo keeps
 * the address of its thumbnail, as your Sylo gave it. The thumbnails themselves (sealed blobs) are not kept yet: see "Thumbnails" below.
 *
 * Only a list your Sylo has sent is kept (`receive` in ./store.ts). The sample build's list, and the items a person keeps from Chat onto a
 * sample list, never are: the cache holds the person's own things or nothing.
 *
 * Thumbnails. The Library's, Tasks' and to-dos' budget is 1 MB of sealed slots. This list uses at most 400 KB (typically 100 to 160 KB) and the
 * to-dos about 2 KB, which leaves some 600 KB: room for ~100 thumbnails of 6 KB each (a 256 px JPEG), the newest photos first, one slot each
 * (`library-thumb:<item id>`, written when a thumbnail is first drawn). Nothing in the app fetches a pod thumbnail yet (a photo's image is a
 * bundled sample), so none is kept; the slot names and sizes are the plan for when something does.
 */
import { keepInCache } from "../../core/cache/cache.ts";

import type { DriveFolder } from "./drive-tree";
import type { LibraryItem, LibrarySource } from "./types";

export const LIBRARY_SLOT = "library";
/** 2: a list kept by version 1 holds titles an earlier Sylo cut mid-word (core/chat/shown-refs.ts cleans them on the way in); it is read again instead of restored. */
export const KEPT_VERSION = 2;

/** The most items kept (a person keeps 200 at most), the newest first, and fewer when they come to more than KEEP_BYTES. */
export const KEEP_ITEMS = 200;
export const KEEP_BYTES = 400_000;
/** The most folders kept (a folder is about 100 bytes). */
export const KEEP_FOLDERS = 1_000;
/** The longest a kept excerpt, quote or reply is. */
const KEEP_TEXT = 400;

export interface KeptLibrary {
  readonly v: typeof KEPT_VERSION;
  readonly items: readonly LibraryItem[];
  /** The person's folders (a list kept before they existed has none, and is read as it was). */
  readonly folders?: readonly DriveFolder[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const isFile = (value: unknown): boolean => isRecord(value) && isString(value.name) && isString(value.mime) && isString(value.path) && isNumber(value.bytes);

/**
 * What each source and each kind of item must hold to be drawn. A Record over the types' own kinds, so a kind added to ./types.ts that is not named here
 * does not compile: the list was once refused whole because the `stored` source (every file and document your Sylo sends) was not known to it.
 */
type Fields = Record<string, unknown>;
const SOURCE_FIELDS: Record<LibrarySource["kind"], (value: Fields) => boolean> = {
  stored: (value) => isString(value.line),
  errand: (value) => isString(value.thingId) && isString(value.errand),
  chat: (value) => isString(value.quote),
};

function isSource(value: unknown): boolean {
  if (!isRecord(value) || !isNumber(value.at) || !isString(value.kind) || !Object.hasOwn(SOURCE_FIELDS, value.kind)) return false;
  return SOURCE_FIELDS[value.kind as LibrarySource["kind"]](value);
}

const ITEM_FIELDS: Record<LibraryItem["kind"], (value: Fields) => boolean> = {
  document: (value) =>
    isFile(value.file) && isRecord(value.document) && isString(value.document.excerpt) && isNumber(value.document.pages) && isString(value.document.format),
  email: (value) => isFile(value.file) && isRecord(value.email) && isString(value.email.subject) && isString(value.email.from) && isNumber(value.email.sentAt),
  // a picture is an address: a bundled sample's module id is not a thing a launch could find again
  photo: (value) => {
    const photo = value.photo;
    return isFile(value.file) && isRecord(photo) && isRecord(photo.image) && isString(photo.image.uri) && isNumber(photo.width) && isNumber(photo.height);
  },
  receipt: (value) =>
    isFile(value.file) && isRecord(value.receipt) && isString(value.receipt.merchant) && isRecord(value.receipt.total) && isNumber(value.receipt.date),
  link: (value) => isRecord(value.link) && isString(value.link.url) && isString(value.link.domain),
};

/** Whether a value read back is an item of the list: the fields every tile, row and filter reads, of the types they read them as. */
export function isKeptItem(value: unknown): value is LibraryItem {
  if (!isRecord(value) || !isString(value.id) || !isString(value.title) || !isNumber(value.addedAt) || !isSource(value.source)) return false;
  if (value.by !== "sylo" && value.by !== "you") return false;
  // what the delete is sent to: a kind and an id, or nothing
  if (
    value.remote !== undefined &&
    !(isRecord(value.remote) && (value.remote.kind === "file" || value.remote.kind === "document") && isString(value.remote.id))
  ) {
    return false;
  }
  if (value.thumb !== undefined && !isRecord(value.thumb)) return false;
  if (!isString(value.kind) || !Object.hasOwn(ITEM_FIELDS, value.kind)) return false;
  return ITEM_FIELDS[value.kind as LibraryItem["kind"]](value);
}

const isKeptFolder = (value: unknown): value is DriveFolder =>
  isRecord(value) &&
  isString(value.id) &&
  isString(value.name) &&
  (value.parent === undefined || isString(value.parent)) &&
  (value.at === undefined || isNumber(value.at)) &&
  (value.changed === undefined || isNumber(value.changed));

export function isKeptLibrary(value: unknown): value is KeptLibrary {
  return isRecord(value) && value.v === KEPT_VERSION && Array.isArray(value.items) && value.items.every(isKeptItem);
}

/** A slot of this version whose items are not yet checked: the restore keeps the items it can draw, so one it can't costs that item, not the list. */
type KeptShell = { readonly v: typeof KEPT_VERSION; readonly items: readonly unknown[]; readonly folders?: unknown };
const isKeptShell = (value: unknown): value is KeptShell => isRecord(value) && value.v === KEPT_VERSION && Array.isArray(value.items);

/**
 * What the store holds once the kept list is back: the items that already arrived (a file your Sylo kept while the cache was opening) stay on top,
 * and the kept ones that are not among them follow. Undefined when the list had items and none could be read: nothing is restored, the bones stay
 * until your Sylo answers, rather than a Library that says it is empty.
 */
export function restoredItems(held: readonly LibraryItem[], kept: KeptShell, isGone: (id: string) => boolean = () => false): LibraryItem[] | undefined {
  const readable = kept.items.filter(isKeptItem);
  if (readable.length === 0 && kept.items.length > 0) return undefined;
  // what left while the cache was opening (deleted here or on another device) stays gone, and what comes back is cleaned as it was before it was kept
  const back = readable.filter((item) => !isGone(item.id)).flatMap((item) => tidy(item) ?? []);
  // every kept item went: the bones stay until your Sylo answers, rather than a Library that says it is empty
  if (back.length === 0 && kept.items.length > 0) return undefined;
  if (held.length === 0) return back;
  const have = new Set(held.map((item) => item.id));
  return [...held, ...back.filter((item) => !have.has(item.id))].sort((a, b) => b.addedAt - a.addedAt);
}

const cut = (text: string): string => (text.length > KEEP_TEXT ? `${text.slice(0, KEEP_TEXT)}…` : text);

function lighten(item: LibraryItem): LibraryItem | undefined {
  const source =
    item.source.kind === "chat"
      ? { ...item.source, quote: cut(item.source.quote), reply: item.source.reply === undefined ? undefined : cut(item.source.reply) }
      : item.source;
  switch (item.kind) {
    case "document":
      // the contents are read from your Sylo when the item opens; the excerpt is what its face shows
      return { ...item, source, document: { ...item.document, excerpt: cut(item.document.excerpt), body: "" } };
    case "email":
      return { ...item, source, email: { ...item.email, body: "" } };
    case "photo":
      // only a picture that has an address: a bundled sample (a number) is not the person's
      return typeof item.photo.image === "number" ? undefined : { ...item, source };
    default:
      return { ...item, source };
  }
}

/**
 * An item read back is cleaned the way it was before it was kept (no body), and a kept value never decides who may run a page's script: `origin` is
 * dropped, so a page drawn from the kept list runs none until the live read brings the item back with the origin your Sylo gives it.
 */
function tidy(item: LibraryItem): LibraryItem | undefined {
  const light = lighten(item);
  if (light === undefined || !("file" in light) || light.file === undefined) return light;
  const { origin: _origin, ...file } = light.file;
  return { ...light, file } as LibraryItem;
}

/** The items as kept: the first KEEP_ITEMS, lightened, and fewer when they come to more than KEEP_BYTES. */
export function libraryToKeep(items: readonly LibraryItem[], folders: readonly DriveFolder[] = []): KeptLibrary {
  let kept = items.slice(0, KEEP_ITEMS).flatMap((item) => lighten(item) ?? []);
  while (kept.length > 0 && JSON.stringify(kept).length > KEEP_BYTES) kept = kept.slice(0, Math.max(0, Math.floor(kept.length * 0.8) - 1));
  return { v: KEPT_VERSION, items: kept, ...(folders.length ? { folders: folders.slice(0, KEEP_FOLDERS) } : {}) };
}

type LibraryKeptState = { readonly items: LibraryItem[]; readonly live: boolean; readonly folders?: readonly DriveFolder[] };

/** What the Library's store is, as far as keeping its list goes (./store.ts `useLibrary`). */
export interface LibraryLike {
  getState(): { readonly items: LibraryItem[]; readonly live: boolean; readonly folders?: readonly DriveFolder[] };
  /** Whether an item left for good while the cache was opening (./library-store.ts); none when the store cannot tell. */
  isGone?(id: string): boolean;
  setState(partial: { items: LibraryItem[]; live: boolean; loading?: boolean; folders?: readonly DriveFolder[] }): void;
  subscribe(listener: (state: LibraryKeptState, previous: LibraryKeptState) => void): () => void;
}

const NOT_YOURS: KeptLibrary = { v: KEPT_VERSION, items: [] };

/**
 * Keeps the list in its slot: restored when the cache opens, unless your Sylo's list is here already; written a moment after each change to a
 * list that is your Sylo's. The grid draws the restored items at once and no bones, and `receive` replaces them.
 */
export function keepLibrary(store: LibraryLike): () => void {
  const wrapped = new WeakMap<readonly LibraryItem[], { folders: readonly DriveFolder[] | undefined; kept: KeptLibrary }>();
  return keepInCache<LibraryKeptState, KeptShell>(store, LIBRARY_SLOT, {
    pick: (state): KeptLibrary => {
      // a list that is not your Sylo's (the samples) costs nothing here and is never kept
      if (!state.live) return NOT_YOURS;
      let made = wrapped.get(state.items);
      if (made === undefined || made.folders !== state.folders) {
        made = { folders: state.folders, kept: libraryToKeep(state.items, state.folders) };
        wrapped.set(state.items, made);
      }
      return made.kept;
    },
    isValue: isKeptShell,
    restore: (kept) => {
      const items = restoredItems(store.getState().items, kept, (id) => store.isGone?.(id) === true);
      if (items === undefined) return;
      const folders = Array.isArray(kept.folders) ? kept.folders.filter(isKeptFolder) : [];
      // folders that arrived while the cache was opening are your Sylo's and stay
      const held = store.getState().folders ?? [];
      store.setState({ items, live: false, loading: false, ...(held.length || !folders.length ? {} : { folders }) });
    },
    hasLive: (state) => state.live,
    // a sample list, or a list that was not sent by your Sylo, is not the person's; an emptied one (before the first read) never replaces a kept one
    worth: (value) => value !== NOT_YOURS,
  });
}
