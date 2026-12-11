import type { FeedWirePost } from "@sylo/protocol/client/feed";
import type { FeedView } from "@sylo/protocol/client/feed-held";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, readCached, WRITE_AFTER_MS, writeCached } from "../../core/cache/cache";
import type { CacheSealer, CacheShelf } from "../../core/cache/sealed-cache";
import {
  FEED_SLOT,
  forgetKeptFeed,
  isFeedSlot,
  isPictureSlot,
  KEEP_POSTS,
  noteEdition,
  PICTURE_SLOTS,
  type PictureSlot,
  pictureSlot,
  placePictures,
  SLOT_CHARS,
  slotOf,
  useKeptFeed,
} from "./cached";
import type { Kept } from "./edition";
import { bind, dataAddress, hear, reset, usePictureStore } from "./media-store";
import { memory } from "./memory";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

/** A shelf in memory, and a seal that changes nothing. */
function shelf(): CacheShelf & { entries: Map<string, Uint8Array | string> } {
  const entries = new Map<string, Uint8Array | string>();
  return {
    entries,
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}
const sealer: CacheSealer = { owner: "me", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

const ULID = (n: number) => `01HZZZZZZZZZZZZZZZZZZZ${String(n).padStart(4, "0")}`;
const post = (n: number, media = 0): FeedWirePost =>
  ({
    id: ULID(n),
    edition: { id: "e1", kind: "daily", localDate: "2026-10-16" },
    topic: { label: "Rail", icon: "transport" },
    title: `Post ${n}`,
    body: "Words.",
    sources: [{ url: "https://example.com/a", title: "A page", site: "Example" }],
    media: Array.from({ length: media }, (_, i) => ({ id: ULID(900 + n * 10 + i), source: 0, w: 600, h: 400, alt: "A picture" })),
    why: { text: "You follow rail.", basis: [{ kind: "brief" }] },
    createdAt: "2026-10-16T07:04:00.000Z",
  }) as FeedWirePost;
const edition = (posts: FeedWirePost[], owner = "me"): Kept => ({
  owner,
  store: "store-1",
  posts,
  more: false,
  brief: { text: "Trains", edited: true, at: "2026-10-16T07:00:00.000Z" },
});
const view = (status: FeedView["status"], posts: FeedWirePost[] = []): Pick<FeedView, "status" | "posts"> => ({ status, posts });

let disk: ReturnType<typeof shelf>;

/** The app starts over: nothing in memory, the device's cache still holds what it held. */
function relaunch(): void {
  closeCache({ wipe: false });
  memory.kept = undefined;
  reset();
  forgetKeptFeed();
  openCache(sealer, disk);
}

beforeEach(() => {
  vi.useFakeTimers();
  disk = shelf();
  memory.kept = undefined;
  reset();
  forgetKeptFeed();
  openCache(sealer, disk);
});
afterEach(() => {
  closeCache({ wipe: false });
  closeCache({ wipe: true });
  memory.kept = undefined;
  reset();
  forgetKeptFeed();
  vi.useRealTimers();
});

const settleWrites = () => vi.advanceTimersByTime(WRITE_AFTER_MS + 1);

describe("the edition kept for the next launch", () => {
  it("is put back before anything live, as the edition the feed draws", () => {
    noteEdition(edition([post(1), post(2)]), view("ready", [post(1), post(2)]));
    settleWrites();
    relaunch();
    expect(memory.kept?.posts.map((each) => each.id)).toEqual([ULID(1), ULID(2)]);
    expect(memory.kept?.owner).toBe("me");
    expect(memory.kept?.brief?.text).toBe("Trains");
    // a screen drawn before the cache opened draws again
    expect(useKeptFeed.getState().restoredAt).toBe(1);
  });

  it("is not put back when the feed already holds an edition (your Sylo answered first)", () => {
    noteEdition(edition([post(1)]), view("ready", [post(1)]));
    settleWrites();
    closeCache({ wipe: false });
    memory.kept = edition([post(7)]);
    forgetKeptFeed();
    openCache(sealer, disk);
    expect(memory.kept.posts.map((each) => each.id)).toEqual([ULID(7)]);
    expect(useKeptFeed.getState().restoredAt).toBe(0);
  });

  it("drops a value of a bad shape and keeps nothing of it", () => {
    const good = slotOf(edition([post(1)]));
    expect(isFeedSlot(good)).toBe(true);
    expect(isFeedSlot({ ...good, posts: [{ id: "x" }] })).toBe(false);
    expect(isFeedSlot({ ...good, v: 2 })).toBe(false);
    expect(isFeedSlot({ ...good, owner: 3 })).toBe(false);
    expect(isFeedSlot({ ...good, brief: { text: 1 } })).toBe(false);
    expect(isPictureSlot({ v: 1, id: "a", mime: "text/html", data: "AA" })).toBe(false);
    expect(isPictureSlot({ v: 1, id: "a", mime: "image/webp", data: "has space" })).toBe(false);
    expect(isPictureSlot({ v: 1, id: "a", mime: "image/webp", data: "AA_-" })).toBe(true);
    // through the cache: a stored value that fails is dropped, not restored
    expect(writeCached(FEED_SLOT, { ...good, posts: [{ id: "x" }] })).toBe(true);
    relaunch();
    expect(memory.kept).toBeUndefined();
    expect(useKeptFeed.getState().restoredAt).toBe(0);
    expect(readCached(FEED_SLOT, isFeedSlot)).toBeUndefined();
  });

  it("never writes an unready or empty list over a kept edition, and a current empty list clears it", () => {
    noteEdition(edition([post(1)]), view("ready", [post(1)]));
    settleWrites();
    const kept = useKeptFeed.getState().slot;
    // nothing held yet, an offline connection, a list on its way: none of it is the person's feed
    noteEdition(undefined, view("idle"));
    noteEdition(undefined, view("loading"));
    noteEdition(undefined, view("offline"));
    noteEdition(undefined, view("stale"));
    settleWrites();
    expect(useKeptFeed.getState().slot).toBe(kept);
    relaunch();
    expect(memory.kept?.posts).toHaveLength(1);
    // a list your Sylo says is current and holds nothing: the person deleted what they had
    noteEdition(undefined, view("ready"));
    settleWrites();
    relaunch();
    expect(memory.kept).toBeUndefined();
  });

  it("keeps the newest posts only, within its byte budget", () => {
    const many = Array.from({ length: KEEP_POSTS + 20 }, (_, i) => post(i + 1));
    const slot = slotOf(edition(many));
    expect(slot?.posts).toHaveLength(KEEP_POSTS);
    expect(slot?.more).toBe(true);
    expect(JSON.stringify(slot).length).toBeLessThanOrEqual(SLOT_CHARS);
    const long = Array.from({ length: KEEP_POSTS }, (_, i) => ({ ...post(i + 1), body: "x".repeat(600), why: { text: "y".repeat(280), basis: [] } }));
    expect(JSON.stringify(slotOf(edition(long))).length).toBeLessThanOrEqual(SLOT_CHARS);
    expect(slotOf(edition([]))).toBeUndefined();
  });
});

describe("the pictures of the newest posts", () => {
  const bytes = (data = "AAEC_-8") => ({ kind: "feed_media" as const, mime: "image/webp" as const, data });

  it("are kept sealed when your Sylo sends them, and drawn from the first frame of the next launch", () => {
    const posts = [post(1, 2), post(2, 1)];
    noteEdition(edition(posts), view("ready", posts));
    const [first] = posts[0].media;
    hear({ ...bytes(), id: first.id });
    // a picture of no post kept is not kept
    hear({ ...bytes(), id: ULID(5000) });
    settleWrites();
    relaunch();
    expect(usePictureStore.getState().pictures[first.id]).toEqual({ status: "ready", source: { uri: dataAddress("image/webp", "AAEC_-8") } });
    expect(usePictureStore.getState().pictures[ULID(5000)]).toBeUndefined();
  });

  it("stay across a new connection while the edition kept still has them, and go with it", () => {
    const posts = [post(1, 1)];
    noteEdition(edition(posts), view("ready", posts));
    hear({ ...bytes(), id: posts[0].media[0].id });
    settleWrites();
    relaunch();
    expect(usePictureStore.getState().pictures[posts[0].media[0].id]?.status).toBe("ready");
    const unbind = bind({ requestFeedMedia: () => undefined });
    expect(usePictureStore.getState().pictures[posts[0].media[0].id]?.status).toBe("ready");
    memory.kept = undefined;
    unbind();
    expect(usePictureStore.getState().pictures[posts[0].media[0].id]).toBeUndefined();
  });

  it("fill eight slots at most, each at most the protocol's picture, the first drawn first", () => {
    const posts = Array.from({ length: 12 }, (_, i) => post(i + 1, 1));
    noteEdition(edition(posts), view("ready", posts));
    for (const each of [...posts].reverse()) hear({ ...bytes(), id: each.media[0].id });
    settleWrites();
    const stored = Array.from({ length: PICTURE_SLOTS + 2 }, (_, i) => readCached(pictureSlot(i), isPictureSlot)).filter((slot) => slot !== undefined);
    expect(stored).toHaveLength(PICTURE_SLOTS);
    const total = [...disk.entries.values()].reduce((sum: number, value) => sum + (typeof value === "string" ? 0 : value.byteLength), 0);
    expect(total).toBeLessThan(2 * 1024 * 1024);
    expect(isPictureSlot({ v: 1, id: "a", mime: "image/webp", data: "A".repeat(218_455) })).toBe(false);
  });

  it("are placed where they are already, and a new one takes a free slot or one no longer wanted", () => {
    const pic = (id: string): PictureSlot => ({ v: 1, id, mime: "image/webp", data: "AA" });
    const known = new Map(["a", "b", "c"].map((id) => [id, pic(id)]));
    const empty = [null, null];
    const first = placePictures(empty, ["a", "b", "c"], (id) => known.get(id));
    expect(first.map((slot) => slot?.id)).toEqual(["a", "b"]);
    expect(placePictures(first, ["a", "b", "c"], (id) => known.get(id))).toBe(first);
    expect(placePictures(first, ["c", "a", "b"], (id) => known.get(id)).map((slot) => slot?.id)).toEqual(["a", "c"]);
    // an id with no bytes yet is not placed, and nothing moves
    expect(placePictures(first, ["x", "a"], (id) => known.get(id))).toBe(first);
  });
});
