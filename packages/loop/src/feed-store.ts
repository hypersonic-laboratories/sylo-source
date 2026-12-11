// Where the person's feed is kept: the posts your Sylo writes them, and the one record of the feed's state. Every store implements it
// (the sealed one for an account, the plaintext one for local development), so the edition's runner and the wire read and write one shape.
// A post and the state are checked here, on the way in: a store keeps only what these schemas accept, and reads back only what they do.

import {
  FEED_BRIEF_MAX,
  FEED_DEFAULT_BRIEF,
  FEED_KEEP_DAYS,
  FEED_KEEP_POSTS,
  FEED_TOMBSTONE_DAYS,
  type FeedPost,
  type FeedState,
  feedPostSchema,
  feedStateSchema,
} from "@sylo/protocol/client/feed";

export type { FeedPost, FeedState };

/** The days a picture is kept, whatever its post does. */
export const FEED_MEDIA_KEEP_DAYS = 30;
/** The most bytes of one stored picture. */
export const FEED_MEDIA_BYTES_MAX = 160 * 1024;

/**
 * A picture of a post: the bytes of a still WebP, sealed in the object's storage under the post's id. The post does not name it yet; a store
 * keeps it by `post` and `at` and answers it by `id`, and it goes with the post.
 */
export interface FeedMedia {
  readonly v: 1;
  /** A ulid. */
  readonly id: string;
  /** The ulid of the post it belongs to. */
  readonly post: string;
  readonly type: "image/webp";
  readonly bytes: Uint8Array;
  /** When it was kept, ISO 8601. */
  readonly at: string;
}

/**
 * A post's position in the list: by place and then id, each lower than the one before (client protocol, rules 328 and 481); by `createdAt`
 * and then id in the legacy order a connection before places is served.
 */
export interface FeedCursor {
  /** The place, or `createdAt` in the legacy order, as milliseconds since the epoch. Used only for a post that is no longer kept. */
  readonly at: number;
  readonly id: string;
}

export interface FeedPage {
  readonly limit: number;
  /** Start after this post: its own position when it is kept, else `at`. */
  readonly before?: FeedCursor;
  /** `place`, the default: the person's order. `time`: newest written first, ignoring moves, for a client that knows no places. */
  readonly order?: "place" | "time";
  /** Tombstones too, which a sync needs and a screen does not. */
  readonly withDeleted?: boolean;
}

export interface FeedStore {
  /** The feed's state; undefined before one is kept. */
  state(): Promise<FeedState | undefined>;
  /**
   * Reads the state (a new person's, `newFeedState`, before one is kept) and writes what `apply` makes of it, in one step; undefined leaves it
   * as it is. Throws `FeedRefused` for a state the schema refuses, writing nothing. Answers the state as it stands.
   */
  updateState(apply: (state: FeedState) => FeedState | undefined, now: string): Promise<FeedState>;
  /** Keeps a post, new or changed, by its id. Throws `FeedRefused` for one the schema refuses. */
  put(post: FeedPost): Promise<void>;
  get(id: string): Promise<FeedPost | undefined>;
  /** Reads a post and writes what `apply` makes of it, in one step; undefined leaves it. Answers the post as it stands, or undefined if none. */
  update(id: string, apply: (post: FeedPost) => FeedPost | undefined): Promise<FeedPost | undefined>;
  /** In the person's order, or newest first. A post that can't be read is passed over. Each post comes with its `place`. */
  list(page: FeedPage): Promise<readonly FeedPost[]>;
  /**
   * Moves a post in the person's order (rule 482), among the posts that are not deleted, in one step. `missing`: no such post, or it is deleted.
   * `unchanged`: it is already where it was sent. `moved` names the posts whose place changed. Needs no key: only the places in the clear change.
   */
  move(id: string, how: FeedMove): Promise<{ readonly outcome: "missing" | "unchanged" } | { readonly outcome: "moved"; readonly posts: readonly string[] }>;
  /** How many posts are kept and not deleted. */
  count(): Promise<number>;
  /**
   * Removes what retention lets go and answers how many posts it removed: posts by `releasedIds`, and pictures of a post that is gone, of a
   * tombstone, or kept longer than `FEED_MEDIA_KEEP_DAYS`.
   */
  prune(now: number): Promise<number>;
  /** Keeps a picture. Throws `FeedRefused` for one that is not a ulid-named, webp-typed, non-empty record of at most `FEED_MEDIA_BYTES_MAX` bytes. */
  putMedia(media: FeedMedia): Promise<void>;
  getMedia(id: string): Promise<FeedMedia | undefined>;
  /** The id of the post a picture belongs to, from the clear column and without opening the picture; undefined for none. */
  mediaPost(id: string): Promise<string | undefined>;
  /** The pictures of a post, oldest first. One that can't be read is passed over. */
  listMedia(post: string): Promise<readonly FeedMedia[]>;
  /** Removes every picture of a post and answers how many. */
  removeMedia(post: string): Promise<number>;
  /** How many pictures were kept at or after `since` (milliseconds): the day's count of pictures made. */
  countMedia(since: number): Promise<number>;
}

export type FeedMove = "up" | "down" | "top";

export type FeedRefusal = "invalid_post" | "invalid_state" | "invalid_media";

export class FeedRefused extends Error {
  readonly code: FeedRefusal;

  constructor(code: FeedRefusal) {
    super(`the feed refused the record: ${code}`);
    this.name = "FeedRefused";
    this.code = code;
  }
}

const DAY_MS = 24 * 60 * 60_000;

/** A new person's feed state: the starting brief, nothing seen, nothing learned, no routine. */
export function newFeedState(now: string): FeedState {
  return {
    v: 1,
    brief: { text: FEED_DEFAULT_BRIEF, edited: false, updatedAt: now },
    refreshesToday: 0,
    spentTodayUsd: 0,
    seen: { urls: [], stories: [] },
    taste: [],
  };
}

/** Checks a post before it is kept, and returns it as the schema reads it. */
export function checkedPost(post: unknown): FeedPost {
  const read = feedPostSchema.safeParse(post);
  if (!read.success) {
    throw new FeedRefused("invalid_post");
  }
  return read.data;
}

/** Checks the state before it is kept, and returns it as the schema reads it. */
export function checkedState(state: unknown): FeedState {
  const read = feedStateSchema.safeParse(state);
  if (!read.success || [...read.data.brief.text].length > FEED_BRIEF_MAX) {
    throw new FeedRefused("invalid_state");
  }
  return read.data;
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/u;

/** Checks a picture before it is kept: ids that are ulids, the one type, 1 byte to `FEED_MEDIA_BYTES_MAX` that begin as a WebP, a time. */
export function checkedMedia(media: FeedMedia): FeedMedia {
  const webp =
    media.bytes.length > 12 && String.fromCharCode(...media.bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...media.bytes.subarray(8, 12)) === "WEBP";
  if (
    media.v !== 1 ||
    !ULID.test(media.id) ||
    !ULID.test(media.post) ||
    media.type !== "image/webp" ||
    !webp ||
    media.bytes.length > FEED_MEDIA_BYTES_MAX ||
    Number.isNaN(Date.parse(media.at))
  ) {
    throw new FeedRefused("invalid_media");
  }
  return media;
}

/**
 * The ids of the pictures retention lets go at `now`, given the pictures' places and the posts' (`released` has the posts that go now): those
 * of a post that is not kept, and those kept `FEED_MEDIA_KEEP_DAYS` ago or longer. A tombstone keeps its post's pictures while they are within
 * their own days and it lives (`FEED_TOMBSTONE_DAYS`), so an Undo brings the post back with them; they go at 30 days or with the post, whichever
 * is first.
 */
export function releasedMedia(
  media: readonly { readonly id: string; readonly post: string; readonly at: number }[],
  posts: readonly FeedPlace[],
  released: ReadonlySet<string>,
  now: number,
): string[] {
  const kept = new Map(posts.filter((place) => !released.has(place.id)).map((place) => [place.id, place]));
  return media
    .filter((each) => {
      const place = kept.get(each.post);
      return place === undefined || now - each.at >= FEED_MEDIA_KEEP_DAYS * DAY_MS;
    })
    .map((each) => each.id);
}

/** A post as the clear columns of a store know it: when it was written and whether it was deleted, as milliseconds. */
export interface FeedPlace {
  readonly id: string;
  readonly at: number;
  readonly gone: number | undefined;
}

/** A post's place in the person's order, as a store's clear column keeps it. Places are unique among a store's posts, deleted ones included. */
export interface FeedSlot {
  readonly id: string;
  readonly place: number;
  readonly gone: boolean;
}

/**
 * What a move changes (rule 482): `up` swaps the post's place with the next one towards the newest among those not deleted, `down` with the
 * next towards the oldest, `top` gives it a place above every other. The places are unique, so a swap changes the order and nothing else. The
 * pairs are the new places; undefined when the post is missing or deleted; none when it is already there.
 */
export function plannedMove(slots: readonly FeedSlot[], id: string, how: FeedMove): readonly { readonly id: string; readonly place: number }[] | undefined {
  const live = slots.filter((slot) => !slot.gone).sort((one, other) => other.place - one.place || (one.id < other.id ? 1 : -1));
  const at = live.findIndex((slot) => slot.id === id);
  const moved = live[at];
  if (moved === undefined) {
    return undefined;
  }
  if (how === "top") {
    return at === 0 ? [] : [{ id, place: Math.max(...slots.map((slot) => slot.place)) + 1 }];
  }
  const next = live[how === "up" ? at - 1 : at + 1];
  return next === undefined
    ? []
    : [
        { id, place: next.place },
        { id: next.id, place: moved.place },
      ];
}

/** The nearest place at or above `wanted` that `taken` does not hold: a new post's, so that no two posts share one. */
export function freePlace(wanted: number, taken: (place: number) => boolean): number {
  let place = wanted;
  while (taken(place)) {
    place += 1;
  }
  return place;
}

/**
 * Posts kept before places had a column have none: each gets its `at`, and a run of equal ones is spread downwards in the order it already
 * had, so the places are unique. The pairs are those that change.
 */
export function backfilledPlaces(
  rows: readonly { readonly id: string; readonly at: number; readonly place: number | undefined }[],
): { readonly id: string; readonly place: number }[] {
  const ordered = rows
    .map((row) => ({ id: row.id, place: row.place ?? row.at, held: row.place }))
    .sort((one, other) => other.place - one.place || (one.id < other.id ? 1 : -1));
  const changes: { id: string; place: number }[] = [];
  let above = Number.POSITIVE_INFINITY;
  for (const row of ordered) {
    const place = Math.min(row.place, above - 1);
    if (place !== row.held) {
      changes.push({ id: row.id, place });
    }
    above = place;
  }
  return changes;
}

/**
 * The ids retention lets go at `now`: a tombstone after `FEED_TOMBSTONE_DAYS` from its deletion, a post after `FEED_KEEP_DAYS` from its
 * writing, and, of the posts left, those past the newest `FEED_KEEP_POSTS`.
 */
export function releasedIds(places: readonly FeedPlace[], now: number): string[] {
  const released = new Set<string>();
  const live: FeedPlace[] = [];
  for (const place of places) {
    if (place.gone !== undefined ? now - place.gone >= FEED_TOMBSTONE_DAYS * DAY_MS : now - place.at >= FEED_KEEP_DAYS * DAY_MS) {
      released.add(place.id);
    } else if (place.gone === undefined) {
      live.push(place);
    }
  }
  live.sort((one, other) => other.at - one.at || (one.id < other.id ? 1 : -1));
  for (const place of live.slice(FEED_KEEP_POSTS)) {
    released.add(place.id);
  }
  return [...released];
}

/** `createdAt` of a post as milliseconds. */
export function postTime(post: FeedPost): number {
  return Date.parse(post.createdAt);
}

/** The time a tombstone was set, as milliseconds; undefined for a post that is not deleted. */
export function goneTime(post: FeedPost): number | undefined {
  return post.deletedAt === undefined ? undefined : Date.parse(post.deletedAt);
}
