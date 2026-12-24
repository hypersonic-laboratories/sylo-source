/**
 * The thumbnails your Sylo keeps with the items (client protocol, rules 1002 to 1009): what a tile is drawn from when its item carries a reference. A list
 * of items carries the references; this asks for the small pictures (or text heads) in batches of 24, the tiles that are on screen first, and never reads a
 * body. They are held in memory and, where the device keeps a sealed cache, there too, by what they were made of (`of`, `r`): a second open reads nothing.
 *
 *   const stored = createStoredThumbs(deps);
 *   stored.peek(item)                // the thumbnail held for the item, or undefined; a stale one (older contents or renderer) is drawn until it is replaced
 *   stored.want(item)                // asks for it if the item has a reference; returns how to let go (a tile that leaves the screen before its turn is dropped)
 *   stored.isCurrent(item)           // whether the reference is of the item's contents and of this renderer or a later one: nothing need be made
 *   stored.note(item, of, r, thumb)  // a thumbnail this device made and put: held and kept like one read
 *   stored.subscribe(listener)       // hears one held or let go
 *   stored.drop(id) / stored.forget()
 */
import { decodeBase64url } from "@sylo/protocol/base64url";

import type { ThumbItem, ThumbRead } from "../../../core/chat/thumb-wire";
import type { LibraryItem } from "../types";
import { THUMB_RENDERER } from "./host";

/** What a tile is drawn from. */
/** `ms`: a video's length, carried only by one this device made (a read one has it in its item's reference). */
export type Thumb = { t: "image"; uri: string; ms?: number } | { t: "text"; text: string };

/** The most items one read names (rule 1005). */
export const BATCH = 24;
/** Asked again after a passing failure (busy, no keys, no answer): 5 s, 30 s, 2 min, then not until the tile is shown again. */
export const RETRY_MS: readonly number[] = [5_000, 30_000, 120_000];

const SLOT_VERSION = 1;
const SLOT_MAX_CHARS = 150_000;
const slotOf = (id: string) => `sthumb:${id}`;

export type StoredDeps = {
  /** One `library_thumbs_get`: an answer per item in order, or undefined when it could not be asked or got no answer. */
  get: (items: readonly ThumbItem[]) => Promise<ThumbRead[] | undefined>;
  /** The sealed cache, where there is one. */
  keep?: { read: (slot: string) => unknown; write: (slot: string, value: unknown) => boolean; drop?: (slot: string) => void };
  now: () => number;
  after: (run: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
  /** Characters of thumbnails held in memory. */
  keepChars?: number;
};

type Held = { of: string; r: number; thumb: Thumb; chars: number };
/** What a stored thumbnail is asked for by: a Library item, or anything else that carries a file's reference (a song's cover). */
export type ThumbOwner = Pick<LibraryItem, "id" | "remote" | "thumb">;
type Entry = { item: ThumbOwner; ref: string; wanted: number; tries: number; due: number; final: boolean; flying: boolean };

const charsOf = (thumb: Thumb): number => (thumb.t === "image" ? thumb.uri.length : thumb.text.length);

const refKey = (item: ThumbOwner): string => (item.thumb === undefined ? "" : `${item.thumb.of}|${item.thumb.r}`);

/** base64url to the base64 an address wants. */
export function base64Of(data: string): string {
  const std = data.replaceAll("-", "+").replaceAll("_", "/");
  return std + "=".repeat((4 - (std.length % 4)) % 4);
}

/** A thumbnail as read: a picture is an address, a text its words. Undefined for data that does not decode. */
export function thumbOfRead(read: { mime: string; data: string }): Thumb | undefined {
  if (read.mime === "text/plain") {
    try {
      const bytes = decodeBase64url(read.data);
      return bytes === undefined ? undefined : { t: "text", text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      return undefined;
    }
  }
  return read.mime === "image/jpeg" || read.mime === "image/webp" ? { t: "image", uri: `data:${read.mime};base64,${base64Of(read.data)}` } : undefined;
}

function isSlot(value: unknown): value is { v: number; of: string; r: number; thumb: Thumb } {
  if (typeof value !== "object" || value === null) return false;
  const slot = value as { v?: unknown; of?: unknown; r?: unknown; thumb?: { t?: unknown; uri?: unknown; text?: unknown } };
  if (slot.v !== SLOT_VERSION || typeof slot.of !== "string" || typeof slot.r !== "number" || typeof slot.thumb !== "object" || slot.thumb === null)
    return false;
  return (
    (slot.thumb.t === "image" && typeof slot.thumb.uri === "string" && slot.thumb.uri.startsWith("data:image/")) ||
    (slot.thumb.t === "text" && typeof slot.thumb.text === "string")
  );
}

/** Whether the reference is of what the item is now, drawn by this renderer or a later one. */
export function isCurrent(item: LibraryItem, renderer = THUMB_RENDERER): boolean {
  return item.thumb !== undefined && item.thumb.of === item.contentOf && item.thumb.r >= renderer;
}

export function createStoredThumbs(deps: StoredDeps) {
  const keepChars = deps.keepChars ?? 6_000_000;
  const held = new Map<string, Held>();
  let heldChars = 0;
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let timer: unknown;
  let flying = false;
  let epoch = 0;

  const tell = () => {
    for (const listener of [...listeners]) listener();
  };

  function hold(id: string, entry: Held): void {
    const old = held.get(id);
    if (old) heldChars -= old.chars;
    held.delete(id);
    held.set(id, entry);
    heldChars += entry.chars;
    for (const [oldest, value] of held) {
      if (heldChars <= keepChars || held.size <= 1) break;
      held.delete(oldest);
      heldChars -= value.chars;
    }
  }

  function keepSealed(id: string, of: string, r: number, thumb: Thumb): void {
    if (charsOf(thumb) <= SLOT_MAX_CHARS) deps.keep?.write(slotOf(id), { v: SLOT_VERSION, of, r, thumb });
  }

  const hasRef = (item: ThumbOwner): boolean => {
    const have = held.get(item.id);
    return have !== undefined && item.thumb !== undefined && have.of === item.thumb.of && have.r === item.thumb.r;
  };

  function restore(item: ThumbOwner): boolean {
    if (item.thumb === undefined) return false;
    const kept = deps.keep?.read(slotOf(item.id));
    if (!isSlot(kept) || kept.of !== item.thumb.of || kept.r !== item.thumb.r) return false;
    hold(item.id, { of: kept.of, r: kept.r, thumb: kept.thumb, chars: charsOf(kept.thumb) });
    return true;
  }

  function candidates(): Entry[] {
    const now = deps.now();
    const out: Entry[] = [];
    for (const entry of entries.values()) {
      if (entry.wanted > 0 && !entry.final && !entry.flying && entry.due <= now) out.push(entry);
      if (out.length >= BATCH) break;
    }
    return out;
  }

  function schedule(): void {
    if (timer !== undefined || flying) return;
    timer = deps.after(() => {
      timer = undefined;
      void batch();
    }, 0);
  }

  async function batch(): Promise<void> {
    if (flying) return;
    const mine = epoch;
    const chosen = candidates();
    if (chosen.length === 0) {
      const waiting = [...entries.values()].filter((entry) => entry.wanted > 0 && !entry.final && !entry.flying);
      if (waiting.length > 0) {
        const soonest = Math.min(...waiting.map((entry) => entry.due));
        timer = deps.after(
          () => {
            timer = undefined;
            void batch();
          },
          Math.max(0, soonest - deps.now()) + 1,
        );
      }
      return;
    }
    flying = true;
    for (const entry of chosen) entry.flying = true;
    let answers: ThumbRead[] | undefined;
    try {
      const items: ThumbItem[] = chosen.map((entry) => ({ kind: entry.item.remote?.kind ?? "file", id: entry.item.remote?.id ?? "" }));
      answers = await deps.get(items);
    } catch {
      answers = undefined;
    }
    if (mine !== epoch) return;
    flying = false;
    chosen.forEach((entry, at) => {
      entry.flying = false;
      const answer = answers?.[at];
      if (answer !== undefined && !("code" in answer)) {
        const thumb = thumbOfRead(answer);
        if (thumb === undefined) {
          entry.final = true;
          return;
        }
        entries.delete(entry.item.id);
        // kept under the reference the list gave, so the next open finds it by the same (of, r)
        const of = entry.item.thumb?.of ?? answer.of;
        const r = entry.item.thumb?.r ?? answer.r;
        hold(entry.item.id, { of, r, thumb, chars: charsOf(thumb) });
        keepSealed(entry.item.id, of, r, thumb);
        return;
      }
      if (answer?.code === "none") {
        // a reference with nothing behind it (the item changed since): the renderer's turn, not another ask
        entry.final = true;
        return;
      }
      entry.tries += 1;
      if (entry.tries > RETRY_MS.length) entry.final = true;
      else entry.due = deps.now() + (RETRY_MS[entry.tries - 1] ?? 120_000);
    });
    tell();
    schedule();
  }

  function want(item: ThumbOwner): () => void {
    if (item.thumb === undefined || item.remote === undefined) return () => undefined;
    if (hasRef(item) || restore(item)) {
      tell();
      return () => undefined;
    }
    const ref = refKey(item);
    let entry = entries.get(item.id);
    if (entry === undefined || entry.ref !== ref) {
      entry = { item, ref, wanted: 0, tries: 0, due: 0, final: false, flying: false };
      entries.set(item.id, entry);
    }
    entry.wanted += 1;
    if (entry.final && entry.wanted === 1) {
      entry.final = false;
      entry.tries = 0;
      entry.due = 0;
    }
    schedule();
    let released = false;
    const mine = entry;
    return () => {
      if (released) return;
      released = true;
      mine.wanted -= 1;
      if (mine.wanted <= 0 && !mine.flying && entries.get(item.id) === mine) entries.delete(item.id);
    };
  }

  return {
    peek: (item: ThumbOwner): Thumb | undefined => held.get(item.id)?.thumb,
    want,
    isCurrent: (item: LibraryItem): boolean => isCurrent(item),
    /** Whether the fetch of the item's thumbnail was given up on (nothing behind the reference, or asked and refused too often). */
    gaveUp: (item: LibraryItem): boolean => entries.get(item.id)?.final === true,
    /** Whether the thumbnail of the item is on its way: asked for, or waiting to be, and not given up on. */
    pending(item: LibraryItem): boolean {
      const entry = entries.get(item.id);
      return entry !== undefined && !entry.final;
    },
    note(item: Pick<LibraryItem, "id">, of: string, r: number, thumb: Thumb): void {
      hold(item.id, { of, r, thumb, chars: charsOf(thumb) });
      keepSealed(item.id, of, r, thumb);
      tell();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    drop(id: string): void {
      const old = held.get(id);
      if (old) heldChars -= old.chars;
      held.delete(id);
      entries.delete(id);
      deps.keep?.drop?.(slotOf(id));
      tell();
    },
    forget(): void {
      epoch += 1;
      flying = false;
      held.clear();
      heldChars = 0;
      entries.clear();
      if (timer !== undefined) deps.clear(timer);
      timer = undefined;
      tell();
    },
    /** For tests. */
    waiting: () => entries.size,
  };
}

export type StoredThumbs = ReturnType<typeof createStoredThumbs>;

/** The width and height of a JPEG, read from its start-of-frame marker; undefined when the bytes are no JPEG. */
export function jpegSize(bytes: Uint8Array): { w: number; h: number } | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const h = ((bytes[at + 5] ?? 0) << 8) | (bytes[at + 6] ?? 0);
      const w = ((bytes[at + 7] ?? 0) << 8) | (bytes[at + 8] ?? 0);
      return w > 0 && h > 0 ? { w, h } : undefined;
    }
    if (length < 2) return undefined;
    at += 2 + length;
  }
  return undefined;
}

/** The base64url data, type and size a put carries for a thumbnail this device made; undefined for one that is not a JPEG or WebP under the limit. */
export function putOf(thumb: Thumb): { mime: "image/jpeg" | "text/plain"; data: string; w: number; h: number; ms?: number } | undefined {
  const url = (value: string) => value.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  if (thumb.t === "text") {
    const bytes = new TextEncoder().encode(thumb.text);
    if (bytes.length < 1 || bytes.length > 49_152 || [...thumb.text].length > 700) return undefined;
    return { mime: "text/plain", data: url(btoa(String.fromCharCode(...bytes))), w: 1, h: 1 };
  }
  const match = /^data:image\/jpeg;base64,(.+)$/u.exec(thumb.uri);
  if (match?.[1] === undefined) return undefined;
  const data = url(match[1]);
  if ((data.length * 3) / 4 > 49_152) return undefined;
  const bytes = decodeBase64url(data);
  const size = bytes === undefined ? undefined : jpegSize(bytes);
  return size === undefined || size.w > 512 || size.h > 512
    ? undefined
    : { mime: "image/jpeg", data, ...size, ...(thumb.ms === undefined ? {} : { ms: thumb.ms }) };
}
