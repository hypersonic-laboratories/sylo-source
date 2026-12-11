/**
 * The Feed this device keeps for its next launch (core/cache): the newest posts of the last edition, with their words, sources and reasons, and the
 * pictures of the first few. A launch draws them at once, before the connection opens, as the last edition drawn (./edition.ts `settle`) stands
 * in for a list not held yet; your Sylo's list then replaces them, the way it replaces an edition kept in memory, so nothing is redrawn that did
 * not change. Nothing of a sample build is ever kept: only the live feed (./live.ts) tells this module what to keep.
 *
 * Slots, in all well under 2 MB of the cache's 8:
 *   `feed`          the newest `KEEP_POSTS` posts, their brief and who they belong to; at most `SLOT_CHARS` of JSON (about 60 KB for 40 posts).
 *   `feedpic:0..7`  one picture each, the newest posts' (the ring below); a picture is at most 160 KiB, so 8 hold at most 1.75 MB, sealed.
 *
 * Pictures here are the person's own, sent by their Sylo over the connection (client protocol rule 484) and drawn from a data address, so they are
 * kept sealed in these slots and nowhere else. Nothing about the feed uses expo-image's disk cache: no post picture is a web address.
 */
import { type FeedWirePost, feedBriefWireSchema, feedWirePostSchema } from "@sylo/protocol/client/feed";
import type { FeedView } from "@sylo/protocol/client/feed-held";
import { create } from "zustand";

import { keepInCache } from "../../core/cache/cache";
import type { Kept } from "./edition";
import { dataAddress, keepRestored, seedRestored } from "./media-store";
import { memory } from "./memory";

export const FEED_SLOT = "feed";
export const FEED_VERSION = 1;
/** How many of the newest posts are kept: more than a screen, so the first paint has rows below it to scroll into. */
export const KEEP_POSTS = 40;
/** The most JSON the posts' slot holds: past it the oldest of the kept posts go. */
export const SLOT_CHARS = 150_000;
/** The pictures kept: one slot each, the first posts' in the order drawn. */
export const PICTURE_SLOTS = 8;
/** The longest picture text a slot takes: the protocol's own limit for a `feed_media` (base64url of 160 KiB). */
export const PICTURE_CHARS = 218_454;
export const pictureSlot = (index: number): string => `feedpic:${index}`;

/** What is kept of an edition. `posts` is empty only in the marker of a feed found empty, which restores nothing. */
export interface FeedSlot {
  readonly v: typeof FEED_VERSION;
  /** The account the posts belong to (the same text the Feed compares to the signed-in account). */
  readonly owner: string;
  readonly store: string | null;
  readonly more: boolean;
  readonly brief: FeedView["brief"] | null;
  readonly posts: readonly FeedWirePost[];
}

/** One picture of a post, as your Sylo sent it. */
export interface PictureSlot {
  readonly v: typeof FEED_VERSION;
  readonly id: string;
  readonly mime: string;
  readonly data: string;
}

const EMPTY: FeedSlot = { v: FEED_VERSION, owner: "", store: null, more: false, brief: null, posts: [] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Whether a value read back is a kept edition of this version: its posts must each be a post the protocol's schema takes. */
export function isFeedSlot(value: unknown): value is FeedSlot {
  if (!isObject(value) || value.v !== FEED_VERSION) return false;
  const { owner, store, more, brief, posts } = value;
  return (
    typeof owner === "string" &&
    (store === null || typeof store === "string") &&
    typeof more === "boolean" &&
    (brief === null || feedBriefWireSchema.safeParse(brief).success) &&
    Array.isArray(posts) &&
    posts.length <= KEEP_POSTS &&
    posts.every((post) => feedWirePostSchema.safeParse(post).success)
  );
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const MIME = /^image\/[a-z0-9.+-]{1,40}$/;

/** Whether a value read back is a kept picture: an id, a media type of an image and base64url bytes within the protocol's limit. */
export function isPictureSlot(value: unknown): value is PictureSlot {
  if (!isObject(value) || value.v !== FEED_VERSION) return false;
  const { id, mime, data } = value;
  return (
    typeof id === "string" &&
    id.length <= 64 &&
    BASE64URL.test(id) &&
    typeof mime === "string" &&
    MIME.test(mime) &&
    typeof data === "string" &&
    data.length > 0 &&
    data.length <= PICTURE_CHARS &&
    BASE64URL.test(data)
  );
}

/** The slot for an edition: the newest posts, fewer while their JSON is over `SLOT_CHARS`; undefined where nothing can be kept (no posts, no account). */
export function slotOf(kept: Kept): FeedSlot | undefined {
  if (typeof kept.owner !== "string" || kept.posts.length === 0) return undefined;
  const base = { v: FEED_VERSION, owner: kept.owner, store: kept.store ?? null, more: kept.more, brief: kept.brief ?? null } as const;
  let count = Math.min(KEEP_POSTS, kept.posts.length);
  for (;;) {
    const slot: FeedSlot = { ...base, more: kept.more || count < kept.posts.length, posts: kept.posts.slice(0, count) };
    if (count <= 1 || JSON.stringify(slot).length <= SLOT_CHARS) return slot;
    count -= 1;
  }
}

/** The edition a kept slot stands for, or undefined when it holds nothing to show. */
export function editionOf(slot: FeedSlot): Kept | undefined {
  if (slot.posts.length === 0) return undefined;
  return { owner: slot.owner, store: slot.store ?? undefined, posts: slot.posts, more: slot.more, brief: slot.brief ?? undefined };
}

/** The ids of the pictures of an edition's posts, in the order drawn: the first post's first, and so on. */
export function pictureIds(posts: readonly Pick<FeedWirePost, "media">[]): string[] {
  return posts.flatMap((post) => post.media.map((each) => each.id));
}

/**
 * Where the pictures sit in the ring after `heard` ones came in: the first `PICTURE_SLOTS` of the ids wanted that have bytes, each in a slot of
 * its own, kept where it already is, a new one taking an empty slot or one that holds a picture no longer wanted. The array it was given
 * when nothing moves.
 */
export function placePictures(
  slots: readonly (PictureSlot | null)[],
  wanted: readonly string[],
  bytesOf: (id: string) => PictureSlot | undefined,
): readonly (PictureSlot | null)[] {
  const target = wanted.filter((id) => bytesOf(id) !== undefined).slice(0, slots.length);
  const targetSet = new Set(target);
  const next = [...slots];
  let moved = false;
  for (const id of target) {
    if (next.some((slot) => slot?.id === id)) continue;
    const picture = bytesOf(id);
    let at = next.indexOf(null);
    if (at < 0) at = next.findIndex((slot) => slot !== null && !targetSet.has(slot.id));
    if (picture === undefined || at < 0) continue;
    next[at] = picture;
    moved = true;
  }
  return moved ? next : slots;
}

type KeptFeed = {
  /** What the cache holds, or will: null before anything is known. */
  slot: FeedSlot | null;
  /** Counts the restores, so a screen drawn before the cache opened draws again with what came back. */
  restoredAt: number;
};

export const useKeptFeed = create<KeptFeed>()(() => ({ slot: null, restoredAt: 0 }));

/** A screen reads this to draw again when an edition is put back from the cache after it was first drawn. */
export const useRestoredEdition = (): number => useKeptFeed((s) => s.restoredAt);

const sameSlot = (a: FeedSlot | null, b: FeedSlot): boolean => a !== null && (a === b || JSON.stringify(a) === JSON.stringify(b));

/** Whose the pictures held for keeping are: the account of the edition they came with. */
let ringOwner: string | undefined;

/** The ids whose pictures are kept, in the order drawn: those of the edition kept now. */
let wanted: readonly string[] = [];
const wantedSet = (): ReadonlySet<string> => new Set(wanted);

/**
 * The Feed has drawn `view`, and `kept` is the edition it keeps in memory after it (./edition.ts `keep`). Whatever has posts is kept for the next launch; a
 * list your Sylo says is current and holds nothing clears what was kept; anything else (a list still on its way, an offline one) changes nothing.
 */
export function noteEdition(kept: Kept | undefined, view: Pick<FeedView, "status" | "posts">): void {
  const slot = kept === undefined ? undefined : slotOf(kept);
  if (slot !== undefined) {
    // another account's posts (a sign-in that did not pass through Log out): the last one's pictures go from memory
    if (ringOwner !== undefined && ringOwner !== slot.owner) forgetPictures();
    ringOwner = slot.owner;
    wanted = pictureIds(slot.posts);
    place();
    if (!sameSlot(useKeptFeed.getState().slot, slot)) useKeptFeed.setState({ slot });
    return;
  }
  if (view.status === "ready" && view.posts.length === 0) {
    wanted = [];
    if (useKeptFeed.getState().slot !== EMPTY) useKeptFeed.setState({ slot: EMPTY });
  }
}

keepInCache<KeptFeed, FeedSlot | null>(useKeptFeed, FEED_SLOT, {
  pick: (s) => s.slot,
  isValue: (value): value is FeedSlot | null => isFeedSlot(value),
  // the edition in memory is the one the Feed draws: when it holds one (your Sylo's, or put back already) nothing is put back over it
  hasLive: () => memory.kept !== undefined,
  worth: (slot) => slot !== null,
  restore: (slot) => {
    useKeptFeed.setState({ slot });
    const edition = slot === null ? undefined : editionOf(slot);
    if (edition === undefined || memory.kept !== undefined) return;
    memory.kept = edition;
    ringOwner = slot?.owner;
    wanted = pictureIds(edition.posts);
    useKeptFeed.setState((s) => ({ restoredAt: s.restoredAt + 1 }));
  },
});

// ---- the pictures ----

type Ring = { slots: readonly (PictureSlot | null)[] };
const useRing = create<Ring>()(() => ({ slots: Array.from({ length: PICTURE_SLOTS }, () => null) }));
/** The bytes known for the pictures of the edition kept: those put back, and those heard. */
const bytes = new Map<string, PictureSlot>();

function place(): void {
  const slots = useRing.getState().slots;
  const next = placePictures(slots, wanted, (id) => bytes.get(id));
  if (next !== slots) useRing.setState({ slots: next });
}

/** Everything held for keeping goes from memory (a process starting over, in the tests): the device's cache is not touched. */
export function forgetKeptFeed(): void {
  useKeptFeed.setState({ slot: null, restoredAt: 0 });
  wanted = [];
  ringOwner = undefined;
  forgetPictures();
}

function forgetPictures(): void {
  bytes.clear();
  useRing.setState({ slots: Array.from({ length: PICTURE_SLOTS }, () => null) });
}

/** Your Sylo sent a picture: kept for the next launch when a post kept has it. */
function heard(id: string, mime: string, data: string): void {
  if (!wantedSet().has(id)) return;
  const picture: PictureSlot = { v: FEED_VERSION, id, mime, data };
  if (!isPictureSlot(picture)) return;
  bytes.set(id, picture);
  place();
}

for (let index = 0; index < PICTURE_SLOTS; index += 1) {
  keepInCache<Ring, PictureSlot | null>(useRing, pictureSlot(index), {
    pick: (s) => s.slots[index] ?? null,
    isValue: (value): value is PictureSlot | null => isPictureSlot(value),
    hasLive: (s) => s.slots[index] !== null && s.slots[index] !== undefined,
    worth: (picture) => picture !== null,
    restore: (picture) => {
      if (picture === null) return;
      useRing.setState((s) => ({ slots: s.slots.map((each, at) => (at === index ? picture : each)) }));
      bytes.set(picture.id, picture);
      seedRestored(picture.id, { uri: dataAddress(picture.mime, picture.data) });
    },
  });
}

// the pictures put back stay across a new connection while the edition kept still has them
keepRestored(
  (id) => memory.kept !== undefined && wantedSet().has(id),
  (id, mime, data) => heard(id, mime, data),
);
