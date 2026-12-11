// From sylo3-rs app/src/cache/core.ts + index.ts @ fe58b765 (the logic and the bounds), over a sealed shelf of Remote's own
/**
 * What Remote keeps of the person's sessions on this device, so a session opens from it at once and then reconciles with the Mac.
 *
 * The logic is RS's `cache/core.ts` (what is kept, under which key, how it stays small), run over a key-value adapter whose every value is one envelope of a
 * `SealedCache` the crypto core seals with this device's keys (crypto objects spec, rule 199). It has its own MMKV instance (`sylo-remote`), so the chat's 8 MiB
 * shelf is not shared; it opens when the app's cache opens, with the same seal, and is wiped with it. Nothing of a session lies on the disk in the clear.
 *
 *   t.<id>     one session's newest rows (the drawn transcript), with the cursor the stream resumes from
 *   sidebar    the sessions list as last loaded
 *   last       the session last open, reopened on a cold start
 *   idx        which sessions are kept, newest first, with their size: the LRU the bounds evict by
 *   outbox     messages sent and not yet landed, per session (resent with the same key on the next launch); never evicted, emptied as they land
 *
 * Bounds (RS, native): the newest `rows` rows of a session, each row's words clipped at `rowChars`, a session at `threadChars`, at most `threads` sessions and
 * `totalChars` in all (least recently saved go first). The shelf's own bounds sit above them: 24 MiB in all, a megabyte a slot.
 */
import { AppState, Platform } from "react-native";

import { onCacheSealer, onCacheWipe } from "@/core/cache/cache";
import { type CacheSealer, type CacheShelf, SealedCache } from "@/core/cache/sealed-cache";
import { prepareShelf, shelfNamed } from "@/core/cache/shelf";
import { benchStage } from "../bench";
import { makeBlobDisk } from "./blobDisk";
import { blobStore, sealedBlobStore, setBlobStore } from "./blobs";
import type { Row } from "./rows";
import type { Block, Cursor, StreamState } from "./wire";

/** The shelf key of the unsent messages; hyphenated so the web font subset check does not read it as a Material icon name. */
const OUTBOX_KEY = "outbox-rows";
/** The shelf key of the computers that spoke the data plane last time (a content-free flag, kept on this account's shelf so another account never gets it). */
const PLANES_KEY = "plane-hosts";

export type KV = {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
};

export type Limits = { threads: number; rows: number; rowChars: number; threadChars: number; totalChars: number };

export type SidebarItem = { key: string; hostId: string; session: string; title: string; folder: string; state: StreamState["state"]; at: number };
export type SidebarSnap = { items: SidebarItem[]; at: number };
export type ThreadSnap = { rows: Row[]; cursor?: Cursor; hasOlder: boolean; state?: StreamState; at: number };
export type LastOpen = { key: string };

type IndexEntry = { id: string; at: number; chars: number };

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** A row as kept: words clipped, nothing still in flight, no inline picture (a data url is big and the Mac sends it again). */
function keepRow(r: Row, rowChars: number): Row {
  if (r.kind === "user") {
    const { pending: _p, failed: _f, doubt: _d, ...rest } = r;
    const atts = rest.atts?.map(({ uri: _uri, ...a }) => a);
    return { ...rest, text: clip(rest.text, rowChars), ...(atts ? { atts } : null) };
  }
  if (r.kind === "assistant") {
    const { streaming: _s, ...rest } = r;
    return { ...rest, text: clip(rest.text, rowChars) };
  }
  if (r.kind === "peer") return { ...r, text: clip(r.text, rowChars) };
  if (r.kind === "steps") return { ...r, steps: r.steps.map(({ running: _run, ...st }) => ({ ...st, detail: clip(st.detail, 200) })) };
  return r;
}

/** Pure: the rows a session keeps (newest `rows`, clipped, under `threadChars`), and their JSON. Tested. */
export function trimRows(rows: readonly Row[], limits: Pick<Limits, "rows" | "rowChars" | "threadChars">): { rows: Row[]; json: string } {
  // never a row still in flight: those belong to the screen, not the record
  const settled = rows.filter((r) => !(r.kind === "user" && (r.pending || r.failed)));
  let kept = settled.slice(-limits.rows).map((r) => keepRow(r, limits.rowChars));
  let json = JSON.stringify(kept);
  while (json.length > limits.threadChars && kept.length > 1) {
    kept = kept.slice(Math.max(1, Math.ceil(kept.length / 8)));
    json = JSON.stringify(kept);
  }
  return { rows: kept, json };
}

function parse<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export type Cache = ReturnType<typeof makeCache>;

/** Parsed sessions held in memory beside the shelf: the few last opened (the one on show and the ones a switch comes back to), not every one ever read. */
export const MEMORY_THREADS = 3;

export function makeCache(kv: KV, limits: Limits) {
  // least recently used first (a Map keeps insertion order)
  const memory = new Map<string, ThreadSnap>();
  let planes: string[] | undefined;
  const hold = (id: string, snap: ThreadSnap): void => {
    memory.delete(id);
    memory.set(id, snap);
    while (memory.size > MEMORY_THREADS) {
      const oldest = memory.keys().next();
      if (oldest.done) break;
      memory.delete(oldest.value);
    }
  };

  const readIndex = (): IndexEntry[] => parse<IndexEntry[]>(kv.getString("idx")) ?? [];
  const writeIndex = (idx: IndexEntry[]) => kv.set("idx", JSON.stringify(idx));

  const set = (key: string, value: string): boolean => {
    try {
      kv.set(key, value);
      return true;
    } catch {
      return false;
    }
  };

  /** Drops the least recently saved sessions until one more session of `extra` chars fits the bounds. */
  const evict = (idx: IndexEntry[], extra: number): IndexEntry[] => {
    const out = [...idx];
    let total = out.reduce((n, e) => n + e.chars, 0) + extra;
    while (out.length > 0 && (out.length + 1 > limits.threads || total > limits.totalChars)) {
      const gone = out.pop();
      if (!gone) break;
      total -= gone.chars;
      kv.remove(`t.${gone.id}`);
      memory.delete(gone.id);
    }
    return out;
  };

  return {
    readSidebar: (): SidebarSnap | null => parse<SidebarSnap>(kv.getString("sidebar")),
    writeSidebar: (snap: SidebarSnap) => {
      // a cached "working" is a lie: the marks are dropped
      set("sidebar", JSON.stringify({ ...snap, items: snap.items.map((i) => ({ ...i, state: i.state === "ended" ? "ended" : "idle" })) }));
    },
    readLast: (): LastOpen | null => parse<LastOpen>(kv.getString("last")),
    writeLast: (last: LastOpen) => {
      set("last", JSON.stringify(last));
    },
    readThread: (id: string): ThreadSnap | null => {
      const hit = memory.get(id);
      if (hit) {
        hold(id, hit);
        return hit;
      }
      const snap = parse<ThreadSnap>(kv.getString(`t.${id}`));
      if (snap) hold(id, snap);
      return snap;
    },
    /** A session's rows read without touching the memory LRU: a search through many sessions must not push out the ones the person is working in. */
    peekThread: (id: string): ThreadSnap | null => memory.get(id) ?? parse<ThreadSnap>(kv.getString(`t.${id}`)),
    /**
     * Saves a session's rows; returns the JSON kept (for the caller's no-change check), or null when nothing was kept. A caller that has trimmed the rows already
     * passes them as `trimmed`, so the rows are not trimmed and written out twice.
     */
    writeThread: (
      id: string,
      rows: readonly Row[],
      extra: Pick<ThreadSnap, "cursor" | "hasOlder" | "state">,
      at = Date.now(),
      trimmed?: { rows: Row[]; json: string },
    ): string | null => {
      const { rows: kept, json } = trimmed ?? trimRows(rows, limits);
      if (kept.length === 0) return null;
      const snap: ThreadSnap = {
        rows: kept,
        hasOlder: extra.hasOlder,
        ...(extra.cursor ? { cursor: extra.cursor } : null),
        ...(extra.state ? { state: extra.state } : null),
        at,
      };
      // the rows' JSON is spliced in as it is: they are written out once, not again inside the snapshot
      const { rows: _rows, ...rest } = snap;
      const meta = JSON.stringify(rest);
      // `rest` always has `hasOlder` and `at`, so it is never `{}`
      const body = `{"rows":${json},${meta.slice(1)}`;
      let idx = evict(
        readIndex().filter((e) => e.id !== id),
        body.length,
      );
      if (!set(`t.${id}`, body)) {
        // the store is full: halve and try once more
        idx = evict(idx, limits.totalChars);
        if (!set(`t.${id}`, body)) return null;
      }
      hold(id, snap);
      writeIndex([{ id, at, chars: body.length }, ...idx]);
      return json;
    },
    forgetThread: (id: string) => {
      kv.remove(`t.${id}`);
      memory.delete(id);
      writeIndex(readIndex().filter((e) => e.id !== id));
    },
    /** One session's unconfirmed sends, oldest first (outbox.ts reads them back). */
    readOutbox: (id: string): unknown => {
      const all = parse<Record<string, unknown>>(kv.getString(OUTBOX_KEY)) ?? {};
      return all[id] ?? [];
    },
    /** Every session's unconfirmed sends, by cache id (a launch reads the first words of the sessions it started). */
    readOutboxes: (): Record<string, unknown> => parse<Record<string, unknown>>(kv.getString(OUTBOX_KEY)) ?? {},
    /** Keeps one session's unconfirmed sends (an empty list forgets the session); false when the store refused it. */
    writeOutbox: (id: string, record: unknown): boolean => {
      const all = parse<Record<string, unknown>>(kv.getString(OUTBOX_KEY)) ?? {};
      const sends = Array.isArray(record) ? record : ((record as { sends?: unknown[] } | null)?.sends ?? []);
      if (sends.length > 0) all[id] = record;
      else if (id in all) delete all[id];
      else return true;
      if (Object.keys(all).length === 0) {
        kv.remove(OUTBOX_KEY);
        return true;
      }
      return set(OUTBOX_KEY, JSON.stringify(all));
    },
    /** The computers that spoke the data plane the last time they were asked (ids only, no content). */
    readPlanes: (): string[] => {
      if (planes === undefined) {
        const all = parse<unknown>(kv.getString(PLANES_KEY));
        planes = Array.isArray(all) ? all.filter((x): x is string => typeof x === "string") : [];
      }
      return planes;
    },
    writePlanes: (hosts: readonly string[]): boolean => {
      planes = [...hosts];
      if (hosts.length === 0) {
        kv.remove(PLANES_KEY);
        return true;
      }
      return set(PLANES_KEY, JSON.stringify(hosts));
    },
    /** Everything (sign out). */
    clear: () => {
      for (const e of readIndex()) kv.remove(`t.${e.id}`);
      for (const k of ["idx", "sidebar", "last", OUTBOX_KEY, PLANES_KEY]) kv.remove(k);
      memory.clear();
      planes = undefined;
    },
    /** Sizes, for the report and the tests. */
    stats: () => {
      const idx = readIndex();
      return { threads: idx.length, chars: idx.reduce((n, e) => n + e.chars, 0), held: memory.size };
    },
  };
}

// RS's native bounds; the web keeps less (the shelf lies in IndexedDB there)
export const LIMITS: Limits =
  Platform.OS === "web"
    ? { threads: 25, rows: 120, rowChars: 12000, threadChars: 160_000, totalChars: 1_000_000 }
    : { threads: 60, rows: 160, rowChars: 20000, threadChars: 400_000, totalChars: 8_000_000 };

/** The shelf's own bounds: Remote's own, 24 MiB in all, a megabyte a slot. */
export const SHELF_LIMITS = { total: 24 * 1024 * 1024, slot: 1024 * 1024 } as const;
export const SHELF_ID = "sylo-remote";

/** FNV-1a: a short stable name for an id the shelf's slot names do not take. */
function short(id: string): string {
  let x = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    x ^= id.charCodeAt(i);
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x.toString(36);
}

/** A key's slot on the shelf: `t.<id>` is `remote-c:t:<id>` (an id the slot name refuses is made one), the rest `remote-c:<key>`. */
export function slotOfKey(key: string): string {
  const dot = key.indexOf(".");
  if (dot < 0) return `remote-c:${key}`;
  const id = key.slice(dot + 1);
  return `remote-c:${key.slice(0, dot)}:${/^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : `h${short(id)}${id.length}`}`;
}

const isHeld = (v: unknown): v is { v: string } => typeof v === "object" && v !== null && typeof (v as { v?: unknown }).v === "string";

/** The adapter RS's logic runs over: every value is one sealed slot. A write the shelf refuses throws, as a full store does. */
export function sealedKv(shelf: SealedCache): KV {
  return {
    getString: (key) => shelf.read(slotOfKey(key), isHeld)?.v,
    set: (key, value) => {
      if (!shelf.write(slotOfKey(key), { v: value })) throw new Error("not kept");
    },
    remove: (key) => shelf.drop(slotOfKey(key)),
  };
}

let current: Cache | undefined;
let shelf: SealedCache | undefined;
let owner: string | undefined;
const openListeners = new Set<() => void>();

/** The cache Remote keeps now, or undefined while the app's cache is not open (a cold launch before the device opens, or a device that keeps nothing). */
export function codeCache(): Cache | undefined {
  return current;
}

export function isCodeCacheOpen(): boolean {
  return current !== undefined;
}

const wipeListeners = new Set<() => void>();
/** Hears the cache closed with a wipe (sign-out, a test): what a module keeps in memory for the last owner goes too. */
export function onCodeCacheWipe(listener: () => void): () => void {
  wipeListeners.add(listener);
  return () => wipeListeners.delete(listener);
}

/** Hears Remote's cache open (or at once when it is). */
export function onCodeCacheOpen(listener: () => void): () => void {
  if (current !== undefined) listener();
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}

/** A shelf that lies in memory only: the web's, where the sealer the app's cache hands out seals nothing and the IndexedDB shelf's codec is not Remote's to use. */
function memoryOnlyShelf(): CacheShelf {
  const bytes = new Map<string, Uint8Array>();
  const text = new Map<string, string>();
  return {
    getBytes: (k) => bytes.get(k),
    setBytes: (k, v) => void bytes.set(k, v.slice()),
    getText: (k) => text.get(k),
    setText: (k, v) => void text.set(k, v),
    remove: (k) => {
      bytes.delete(k);
      text.delete(k);
    },
    clear: () => {
      bytes.clear();
      text.clear();
    },
  };
}

/** Opens Remote's cache over `given` (a shelf of its own) under the seal. Called when the app's cache opens; tests call it with a shelf of their own. */
export function openCodeCache(sealer: CacheSealer, given: ConstructorParameters<typeof SealedCache>[0]): boolean {
  if (current !== undefined && owner === sealer.owner) return true;
  // another owner without a wipe between: nothing of the last one's waits for, or was written by, this one
  if (owner !== undefined && owner !== sealer.owner) {
    queued.clear();
    written.clear();
  }
  try {
    shelf = new SealedCache(given, sealer, SHELF_LIMITS);
    current = makeCache(sealedKv(shelf), LIMITS);
    owner = sealer.owner;
  } catch {
    return false;
  }
  benchStage("cold", "cacheOpen");
  for (const l of openListeners) l();
  return true;
}

/** Forgets the open cache (the shelf stays, sealed); `wipe` clears it first. */
export function closeCodeCache(wipe: boolean): void {
  if (wipe) {
    try {
      current?.clear();
      shelf?.clear();
      shelfNamed(SHELF_ID)?.clear();
    } catch {
      // nothing to clear
    }
  }
  current = undefined;
  shelf = undefined;
  owner = undefined;
  blocksHeld.clear();
  // after a wipe nothing of the last owner may reach the next one's shelf
  if (wipe) {
    queued.clear();
    written.clear();
    for (const l of [...wipeListeners]) l();
  }
}

let bound = false;
/** Moves at every wipe: an open that began before it does not finish after it. */
let generation = 0;
/** Binds Remote's cache to the app's: it opens with the app's cache (same seal) and is wiped with it. Once. */
export function bindCodeCache(): void {
  if (bound) return;
  bound = true;
  onCacheSealer((sealer) => {
    const mine = generation;
    const disk = makeBlobDisk();
    if (disk !== undefined) setBlobStore(sealedBlobStore(disk, sealer));
    // The web's seal seals nothing (its at-rest codec belongs to the app's own shelf), so there Remote keeps its data in memory and never in IndexedDB.
    if (Platform.OS === "web") {
      openCodeCache(sealer, memoryOnlyShelf());
      return;
    }
    void prepareShelf(SHELF_ID).then(() => {
      // a wipe since the sealer came: it is the last owner's, and opens nothing
      if (mine !== generation) return;
      const where = shelfNamed(SHELF_ID);
      if (where !== undefined) openCodeCache(sealer, where);
    });
  });
  onCacheWipe(() => {
    generation += 1;
    blobStore()?.clear();
    setBlobStore(undefined);
    closeCodeCache(true);
  });
  AppState.addEventListener("change", (state) => {
    if (state !== "active") flushThreads();
  });
}

/** A session's name on the shelf: its computer, the session and, in a sub-agent's task, the task. */
export const cacheIdOf = (k: { hostId: string; session: string; task?: string | undefined }): string => `${k.hostId}.${k.session}${k.task ? `.${k.task}` : ""}`;

/**
 * The blocks behind the last few threads drawn or read ahead, in memory only (never on the shelf): a thread opened again holds them under its kept rows, so the
 * stream's answer from their cursor is folded in where it lands, in one round trip, where rows alone would have to be asked for whole again.
 */
export type HeldBlocks = { readonly blocks: readonly Block[]; readonly cursor: Cursor; readonly hasOlder: boolean };
/** How many sessions' blocks are held: the few last opened and the running ones read ahead (./prefetch.ts). */
export const BLOCKS_HELD = 6;
const blocksHeld = new Map<string, HeldBlocks>();

/** Holds a session's blocks and the cursor they reach (least recently kept go first). */
export function keepBlocks(id: string, held: HeldBlocks): void {
  blocksHeld.delete(id);
  if (held.blocks.length === 0) return;
  blocksHeld.set(id, held);
  while (blocksHeld.size > BLOCKS_HELD) {
    const oldest = blocksHeld.keys().next();
    if (oldest.done) break;
    blocksHeld.delete(oldest.value);
  }
}

/** A session's held blocks, if any; none while the cache is closed (signed out, or wiped). */
export function heldBlocks(id: string): HeldBlocks | undefined {
  return current === undefined ? undefined : blocksHeld.get(id);
}

/** A session's cached rows without making them the most recently used (for a search over many); none while the cache is closed. */
export function peekedThread(id: string): ThreadSnap | null {
  try {
    return current?.peekThread(id) ?? null;
  } catch {
    return null;
  }
}

/** A session's cached rows, if any (synchronous: the first frame can draw them). */
export function cachedThread(id: string): ThreadSnap | null {
  try {
    const snap = current?.readThread(id) ?? null;
    if (snap) benchStage("cold", "cacheRows");
    return snap;
  } catch {
    return null;
  }
}

/** Whether this computer spoke the data plane the last time it was asked, as this device's own shelf kept it. False while the cache is not open. */
export function planeKept(hostId: string): boolean {
  try {
    return current?.readPlanes().includes(hostId) ?? false;
  } catch {
    return false;
  }
}

/** Keeps that a computer speaks the data plane (or, once it answers `unsupported`, that it does not); writes only on a change. */
export function keepPlane(hostId: string, speaks: boolean): void {
  try {
    const c = current;
    if (!c) return;
    const now = c.readPlanes();
    if (now.includes(hostId) === speaks) return;
    c.writePlanes(speaks ? [...now, hostId] : now.filter((h) => h !== hostId));
  } catch {
    // not kept this time
  }
}

export function cachedOutbox(id: string): unknown {
  try {
    return current?.readOutbox(id) ?? [];
  } catch {
    return [];
  }
}

/** Every kept outbox by cache id: what is waiting to go, across sessions. */
export function cachedOutboxes(): Record<string, unknown> {
  try {
    return current?.readOutboxes() ?? {};
  } catch {
    return {};
  }
}

/** Keeps a session's unconfirmed sends at once (synchronous: the app can be killed the next moment). */
export function saveOutbox(id: string, record: unknown): void {
  try {
    current?.writeOutbox(id, record);
  } catch {
    // the shelf refused: the send is still in memory
  }
}

type Queued = { rows: readonly Row[]; extra: Pick<ThreadSnap, "cursor" | "hasOlder" | "state"> };
const queued = new Map<string, Queued>();
/** What was last kept of each session, as a length and a hash of its rows' JSON (not the JSON: up to 400k characters a session, held for the life of the process). Memory only, never logged. */
const written = new Map<string, string>();
/** Sizes of what is held, for the tests. */
export const heldSizes = () => ({ written: [...written.values()], queued: queued.size });

/** cyrb53: 53 bits of a string, enough to tell that a session's rows have not changed. */
function fingerprint(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}
let timer: ReturnType<typeof setTimeout> | null = null;
export const SAVE_AFTER_MS = 1500;

/** Saves a session's rows soon (at most every 1.5 s per session, and at once when the app goes to the background). */
export function saveThreadSoon(id: string, rows: readonly Row[], extra: Queued["extra"]): void {
  queued.set(id, { rows, extra });
  timer ??= setTimeout(flushThreads, SAVE_AFTER_MS);
}

export function flushThreads(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const c = current;
  if (!c) {
    queued.clear();
    return;
  }
  for (const [id, { rows, extra }] of queued) {
    try {
      const trimmed = trimRows(rows, LIMITS);
      const print = fingerprint(trimmed.json);
      if (written.get(id) === print) continue;
      if (c.writeThread(id, rows, extra, undefined, trimmed) !== null) written.set(id, print);
    } catch {
      // not kept this time
    }
  }
  queued.clear();
}
