// The thumbnails kept with the items, and the service that makes the missing ones: a list whose items carry references is drawn from two batched reads and no
// body; a stale one is drawn and replaced by exactly one put; a page in hand is made with no read; a second open reads nothing; the back-fill keeps its pace.
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { createPacer } from "../../../core/chat/pictures";
import type { ThumbItem, ThumbRead } from "../../../core/chat/thumb-wire";
import { itemFromFile } from "../stored";
import type { LibraryItem } from "../types";
import { THUMB_RENDERER } from "./host";
import { createThumbs, type PutOutcome, type Read } from "./service";
import { BATCH, createStoredThumbs, isCurrent, jpegSize, putOf } from "./stored-thumbs";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const JPEG_BYTES = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30, 0x03, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4];
const JPEG_URI = `data:image/jpeg;base64,${btoa(String.fromCharCode(...JPEG_BYTES))}`;
const STORED_DATA = "_9j_4AAQ";

const idOf = (n: number) => `F${String(n).padStart(21, "0")}`;
const file = (n: number, over: Partial<FileRef> = {}): FileRef =>
  ({
    id: idOf(n),
    name: `page${n}.html`,
    media: "text/html",
    size: 2000,
    path: undefined,
    sha256: `h${n}`,
    at: "2026-11-02T10:00:00.000Z",
    source: { kind: "output" },
    ...over,
  }) as unknown as FileRef;
const withRef = (n: number, r = THUMB_RENDERER, of = `h${n}`): LibraryItem =>
  itemFromFile(file(n, { thumb: { of, r, kind: "image", size: 900 } } as Partial<FileRef>));
const bare = (n: number): LibraryItem => itemFromFile(file(n));
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 0));
};

function rig(options: { cache?: Map<string, unknown>; foreground?: () => boolean; pace?: () => Promise<void>; put?: PutOutcome; canPut?: boolean } = {}) {
  const cache = options.cache ?? new Map<string, unknown>();
  const batches: ThumbItem[][] = [];
  const get = vi.fn(async (items: readonly ThumbItem[]): Promise<ThumbRead[]> => {
    batches.push([...items]);
    return items.map(() => ({ of: "x", r: THUMB_RENDERER, mime: "image/jpeg" as const, data: STORED_DATA }));
  });
  const stored = createStoredThumbs({
    get,
    keep: { read: (slot) => cache.get(slot), write: (slot, value) => (cache.set(slot, value), true), drop: (slot) => void cache.delete(slot) },
    now: () => Date.now(),
    after: (run, ms) => setTimeout(run, ms),
    clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  const reads: string[] = [];
  const read = vi.fn(async (spec: { from: { id: string } }): Promise<Read> => {
    reads.push(spec.from.id);
    return { kind: "bytes", bytes: new TextEncoder().encode("<h1>x</h1>") };
  });
  const put = vi.fn(async (_item: LibraryItem, _thumb: unknown): Promise<PutOutcome> => options.put ?? "done");
  const render = vi.fn(async () => JPEG_URI);
  const thumbs = createThumbs({
    stored,
    put,
    canPut: () => options.canPut !== false,
    read,
    renderer: () => render,
    pace: options.pace ?? (async () => undefined),
    ...(options.foreground ? { foreground: options.foreground } : {}),
    now: () => Date.now(),
    after: (run, ms) => setTimeout(run, ms),
    clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    base64: (bytes) => btoa(String.fromCharCode(...bytes)),
  });
  return { thumbs, stored, get, batches, read, reads, put, render, cache };
}

describe("a list whose items carry references", () => {
  it("is drawn from two batched reads (24 and 6) and reads no body", async () => {
    const r = rig();
    const items = Array.from({ length: 30 }, (_, i) => withRef(i + 1));
    for (const item of items) r.thumbs.want(item);
    await settle();
    expect(r.get).toHaveBeenCalledTimes(2);
    expect(r.batches.map((batch) => batch.length)).toEqual([BATCH, 6]);
    expect(r.read).not.toHaveBeenCalled();
    expect(r.put).not.toHaveBeenCalled();
    for (const item of items) expect(r.thumbs.peek(item)).toEqual({ t: "image", uri: "data:image/jpeg;base64,/9j/4AAQ" });
  });

  it("asks the tiles first wanted first, and not at all for a tile that left before its turn", async () => {
    const r = rig();
    const items = Array.from({ length: 3 }, (_, i) => withRef(i + 1));
    const letGo = items.map((item) => r.thumbs.want(item));
    letGo[1]?.();
    await settle();
    expect(r.batches[0]?.map((item) => item.id)).toEqual([idOf(1), idOf(3)]);
  });

  it("reads nothing on a second open: a new store over the same sealed cache draws them", async () => {
    const first = rig();
    const items = Array.from({ length: 5 }, (_, i) => withRef(i + 1));
    for (const item of items) first.thumbs.want(item);
    await settle();
    expect(first.get).toHaveBeenCalledTimes(1);
    const second = rig({ cache: first.cache });
    for (const item of items) second.thumbs.want(item);
    await settle();
    expect(second.get).not.toHaveBeenCalled();
    expect(second.read).not.toHaveBeenCalled();
    for (const item of items) expect(second.thumbs.peek(item)).toBeDefined();
  });

  it("does not use a sealed thumbnail kept for another reference", async () => {
    const first = rig();
    first.thumbs.want(withRef(1));
    await settle();
    const second = rig({ cache: first.cache });
    second.thumbs.want(withRef(1, THUMB_RENDERER + 1));
    await settle();
    expect(second.get).toHaveBeenCalledTimes(1);
  });
});

describe("a stale reference", () => {
  it("is drawn, then replaced by exactly one put of what this renderer makes", async () => {
    const r = rig();
    const old = withRef(1, THUMB_RENDERER - 1);
    expect(isCurrent(old)).toBe(false);
    r.thumbs.want(old);
    await settle();
    expect(r.get).toHaveBeenCalledTimes(1);
    expect(r.put).toHaveBeenCalledTimes(1);
    const [item, thumb] = r.put.mock.calls[0] as [LibraryItem, { mime: string; w: number; h: number }];
    expect(item.contentOf).toBe("h1");
    expect(thumb).toMatchObject({ mime: "image/jpeg", w: 48, h: 32 });
    // what this device made now stands in the place of the stale one
    expect(r.thumbs.peek(old)).toEqual({ t: "image", uri: JPEG_URI });
  });

  it("is also stale when its contents are not the item's now", async () => {
    expect(isCurrent(withRef(1, THUMB_RENDERER, "other"))).toBe(false);
    expect(isCurrent(withRef(1))).toBe(true);
  });

  it("drops the job when the put is refused as stale, and does not put again", async () => {
    const r = rig({ put: "stale" });
    r.thumbs.want(bare(1));
    await settle();
    expect(r.put).toHaveBeenCalledTimes(1);
    await new Promise((done) => setTimeout(done, 30));
    expect(r.put).toHaveBeenCalledTimes(1);
    expect(r.thumbs.waiting()).toBe(0);
  });
});

describe("a page in hand", () => {
  it("is made into its thumbnail with no body read and one put", async () => {
    const r = rig();
    const item = bare(7);
    r.thumbs.offer(item, "<h1>shown in a chat card</h1>");
    await settle();
    expect(r.read).not.toHaveBeenCalled();
    expect(r.render).toHaveBeenCalledTimes(1);
    expect(r.put).toHaveBeenCalledTimes(1);
    expect(r.thumbs.peek(item)).toEqual({ t: "image", uri: JPEG_URI });
  });

  it("is not made again when the item already has a current thumbnail", async () => {
    const r = rig();
    r.thumbs.offer(withRef(7), "<h1>x</h1>");
    await settle();
    expect(r.render).not.toHaveBeenCalled();
    expect(r.put).not.toHaveBeenCalled();
  });
});

describe("a connection that can not write", () => {
  it("still draws the tile it makes, and puts nothing", async () => {
    const r = rig({ canPut: false });
    const item = bare(1);
    r.thumbs.want(item);
    await settle();
    expect(r.put).not.toHaveBeenCalled();
    expect(r.thumbs.peek(item)).toEqual({ t: "image", uri: JPEG_URI });
  });

  it("is not asked again when a put is answered unwritable", async () => {
    const r = rig({ put: "unwritable" });
    r.thumbs.want(bare(1));
    await settle();
    await new Promise((done) => setTimeout(done, 30));
    expect(r.put).toHaveBeenCalledTimes(1);
  });
});

describe("a tile waiting for its thumbnail", () => {
  it("is pending until the back-fill makes it, and not once it has given up", async () => {
    let foreground = false;
    const r = rig({ foreground: () => foreground });
    const item = bare(1);
    expect(r.thumbs.pending(item)).toBe(true);
    r.thumbs.want(item);
    await settle();
    expect(r.thumbs.pending(item)).toBe(true);
    foreground = true;
    r.thumbs.renderersChanged();
    await settle();
    expect(r.thumbs.peek(item)).toBeDefined();
  });

  it("is not pending for an item that keeps its designed face", () => {
    const r = rig();
    const pdf = itemFromFile(file(9, { name: "a.pdf", media: "application/pdf" }));
    expect(r.thumbs.pending(pdf)).toBe(false);
  });
});

describe("the back-fill", () => {
  it("reads at most 10 bodies a minute, the tiles asked first first", async () => {
    let now = 1_000;
    const sleeps: (() => void)[] = [];
    const pace = createPacer({ limit: 10, windowMs: 60_000, now: () => now, sleep: () => new Promise<void>((done) => sleeps.push(done)) });
    const r = rig({ pace });
    for (let n = 1; n <= 15; n++) r.thumbs.want(bare(n));
    await settle();
    expect(r.reads).toEqual(Array.from({ length: 10 }, (_, i) => idOf(i + 1)));
    now += 60_001;
    for (const wake of sleeps.splice(0)) wake();
    await settle();
    expect(r.reads).toHaveLength(15);
    expect(r.reads[10]).toBe(idOf(11));
  });

  it("reads nothing while the app is in the background, and goes on in the foreground", async () => {
    let foreground = false;
    const r = rig({ foreground: () => foreground });
    r.thumbs.want(bare(1));
    await settle();
    expect(r.read).not.toHaveBeenCalled();
    foreground = true;
    r.thumbs.renderersChanged();
    await settle();
    expect(r.read).toHaveBeenCalledTimes(1);
    expect(r.put).toHaveBeenCalledTimes(1);
  });
});

describe("what is put and read", () => {
  it("measures a JPEG and refuses what a put would", () => {
    expect(jpegSize(new Uint8Array(JPEG_BYTES))).toEqual({ w: 48, h: 32 });
    expect(putOf({ t: "image", uri: JPEG_URI })).toMatchObject({ mime: "image/jpeg", w: 48, h: 32 });
    expect(putOf({ t: "image", uri: "data:image/png;base64,AAAA" })).toBeUndefined();
    expect(putOf({ t: "text", text: "a,b\n1,2" })).toMatchObject({ mime: "text/plain" });
    expect(putOf({ t: "text", text: "x".repeat(701) })).toBeUndefined();
  });
});
