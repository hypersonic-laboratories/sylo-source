/**
 * Where the person was, kept on the device across a restart (a new build installed, an update, a relaunch): the address of the screen under the tabs
 * and the reading place of each list they were reading. Written as the router settles and as lists come to rest, read once when the app starts.
 *
 * Content-free by construction: an address is kept only as route names and opaque ids (`sanitizePath`), a reading place only as a row's id and a
 * number of px (`sanitizePlace`); a title, a name or any text of the person's is never a part of either, and what does not look like an id is cut off
 * (the address stops at the screen before it, a place is not kept). Pure but for the one store it is handed, so every rule is tested as it is.
 */
import type { ReadingPlace } from "@/ui/list-place/place-keeper";

/** The routes whose last segment is one thing's opaque id (a Code session, a pod app): the only dynamic segments an address keeps. */
const ID_ROUTES: ReadonlySet<string> = new Set(["code", "apps"]);
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const STATIC = /^[a-z0-9-]{1,40}$/;
/** How long a list's place counts: a list read yesterday opens at its top. */
export const SCROLL_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_LISTS = 30;
/** How long a chat's place counts: its anchor is a message's id, which a restart does not change, so it holds longer than a list's row. */
export const CHAT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CHATS = 20;
const MAX_NEAR = 6;
const VERSION = 1;
export const KEPT_PLACE_KEY = "sylo.kept-place";

export interface KeptScroll {
  place: ReadingPlace;
  at: number;
}
/** Where a chat was left part way up (the chat's own `Place`, features/chat/retain-place.ts), as ids and numbers only: the message at the top and px, the last message then, its neighbours. */
export interface KeptChat {
  id: string;
  offset: number;
  last?: string;
  begins?: { id: string; offset: number };
  /** Ids of the messages around `id`, nearest first: where to land when `id` is no longer held. */
  near: string[];
  at: number;
}
export interface Kept {
  /** An address under the tabs (`/code/<id>`), or none. */
  path: string | null;
  scrolls: Record<string, KeptScroll>;
  /** The main chat ("main") and each side chat, by thread id. */
  chats: Record<string, KeptChat>;
}

export interface PlaceStore {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): unknown;
}

/**
 * The part of an address that is safe to keep, or null for none. `segments` is the router's (`useSegments`, groups included), `pathname` its address:
 * the address is cut before any segment that is not a plain route name, or an id under a route that takes one.
 */
export function sanitizePath(segments: readonly string[], pathname: string): string | null {
  if (segments[0] !== "(app)" || segments.length < 2 || !pathname.startsWith("/")) return null;
  const pattern = segments.filter((s) => !(s.startsWith("(") && s.endsWith(")")));
  const parts = pathname.split("/").filter((s) => s.length > 0);
  if (pattern.length !== parts.length) return null;
  const kept: string[] = [];
  for (const [i, part] of parts.entries()) {
    const shape = pattern[i] ?? "";
    const isId = shape === "[id]" && ID_ROUTES.has(parts[i - 1] ?? "") && ID.test(part);
    if (!isId && !(shape === part && STATIC.test(part))) break;
    kept.push(part);
  }
  return kept.length === 0 ? null : `/${kept.join("/")}`;
}

/** A reading place as it is kept: a row's id and px, the top's px, or the end; never more of a row than that. Null for a place that is not content-free. */
export function sanitizePlace(place: ReadingPlace | null): ReadingPlace | null {
  if (place === null) return null;
  if (place.kind === "end") return { kind: "end" };
  if (place.kind === "top") return Number.isFinite(place.offset) ? { kind: "top", offset: Math.round(place.offset) } : null;
  if (!ID.test(place.key) || !Number.isFinite(place.into)) return null;
  return {
    kind: "row",
    key: place.key,
    into: Math.round(place.into),
    ...(place.size !== undefined && Number.isFinite(place.size) ? { size: Math.round(place.size) } : {}),
  };
}

/** A chat's place as it is kept: ids and numbers only, each id of the shape of an id; null when it is not content-free. */
export function sanitizeChat(chat: Omit<KeptChat, "at"> | null | undefined): Omit<KeptChat, "at"> | null {
  if (!chat || typeof chat.id !== "string" || !ID.test(chat.id) || !Number.isFinite(chat.offset)) return null;
  const last = typeof chat.last === "string" && ID.test(chat.last) ? chat.last : undefined;
  const b = chat.begins;
  const begins = b && typeof b.id === "string" && ID.test(b.id) && Number.isFinite(b.offset) ? { id: b.id, offset: Math.round(b.offset) } : undefined;
  const near = (Array.isArray(chat.near) ? chat.near : []).filter((n): n is string => typeof n === "string" && ID.test(n)).slice(0, MAX_NEAR);
  return { id: chat.id, offset: Math.round(chat.offset), ...(last === undefined ? {} : { last }), ...(begins === undefined ? {} : { begins }), near };
}

function parse(raw: string | undefined, now: number): Kept {
  const none: Kept = { path: null, scrolls: {}, chats: {} };
  if (raw === undefined) return none;
  try {
    const value = JSON.parse(raw) as {
      v?: number;
      path?: unknown;
      scrolls?: Record<string, { place?: ReadingPlace; at?: number }>;
      chats?: Record<string, KeptChat>;
    };
    if (value.v !== VERSION) return none;
    const scrolls: Record<string, KeptScroll> = {};
    for (const [id, entry] of Object.entries(value.scrolls ?? {})) {
      const place = sanitizePlace(entry?.place ?? null);
      if (STATIC.test(id) && place !== null && typeof entry.at === "number" && now - entry.at < SCROLL_TTL_MS) scrolls[id] = { place, at: entry.at };
    }
    const chats: Record<string, KeptChat> = {};
    for (const [id, entry] of Object.entries(value.chats ?? {})) {
      const chat = sanitizeChat(entry);
      if (ID.test(id) && chat !== null && typeof entry.at === "number" && now - entry.at < CHAT_TTL_MS) chats[id] = { ...chat, at: entry.at };
    }
    // the address is read back through the same rule: a value that was edited, or kept by another build, is cut like any other
    const path = typeof value.path === "string" && /^\/[a-z0-9/_.:-]*$/.test(value.path) ? value.path : null;
    return { path, scrolls, chats };
  } catch {
    return none;
  }
}

export interface KeptPlaces {
  /** What the device kept, read once. */
  kept(): Kept;
  keepPath(segments: readonly string[], pathname: string): void;
  keepScroll(list: string, place: ReadingPlace | null): void;
  /** Where a chat was left (a thread id, or "main"); null: it was left at its end, nothing is kept. */
  keepChat(thread: string, place: Omit<KeptChat, "at"> | null): void;
  /** Writes now what is waiting to be written (the app goes to the background, the page unloads). */
  flush(): void;
  /** The person left the app: nothing is kept for whoever opens it next. */
  forget(): void;
}

export function createKeptPlaces(store: PlaceStore, now: () => number = Date.now, schedule: (write: () => void) => void = (write) => write()): KeptPlaces {
  let state: Kept | null = null;
  let dirty = false;
  let queued = false;
  const current = (): Kept => {
    state ??= parse(store.getString(KEPT_PLACE_KEY), now());
    return state;
  };
  const write = (): void => {
    queued = false;
    if (!dirty || state === null) return;
    dirty = false;
    store.set(KEPT_PLACE_KEY, JSON.stringify({ v: VERSION, path: state.path, scrolls: state.scrolls, chats: state.chats }));
  };
  const touch = (): void => {
    dirty = true;
    if (queued) return;
    queued = true;
    schedule(write);
  };
  return {
    kept: current,
    keepPath(segments, pathname) {
      const path = sanitizePath(segments, pathname);
      const s = current();
      if (path === null || path === s.path) return;
      s.path = path;
      touch();
    },
    keepScroll(list, place) {
      const clean = sanitizePlace(place);
      if (clean === null || !STATIC.test(list)) return;
      const s = current();
      s.scrolls[list] = { place: clean, at: now() };
      const ids = Object.keys(s.scrolls);
      if (ids.length > MAX_LISTS) {
        const oldest = ids.sort((a, b) => (s.scrolls[a]?.at ?? 0) - (s.scrolls[b]?.at ?? 0))[0];
        if (oldest !== undefined) delete s.scrolls[oldest];
      }
      touch();
    },
    keepChat(thread, place) {
      if (!ID.test(thread)) return;
      const s = current();
      const clean = place === null ? null : sanitizeChat(place);
      if (clean === null) {
        if (s.chats[thread] === undefined) return;
        delete s.chats[thread];
      } else {
        s.chats[thread] = { ...clean, at: now() };
        const ids = Object.keys(s.chats);
        if (ids.length > MAX_CHATS) {
          const oldest = ids.sort((a, b) => (s.chats[a]?.at ?? 0) - (s.chats[b]?.at ?? 0))[0];
          if (oldest !== undefined) delete s.chats[oldest];
        }
      }
      touch();
    },
    flush: write,
    forget() {
      state = { path: null, scrolls: {}, chats: {} };
      dirty = false;
      store.remove(KEPT_PLACE_KEY);
    },
  };
}
