/**
 * The pictures of the posts on screen: asked of your Sylo by id (client protocol, rule 484) and kept in memory for the session.
 *
 * ASKING. A screen says which pictures it wants (`want`); they are asked for eight at a time at most, which is the most the server answers
 * from one connection at once, and at most `PER_MINUTE` a minute, under the 120 it allows. A picture that has to wait its turn (the queue, the
 * minute's count, a connection that is not open yet) waits as long as it takes, drawn as its bone, and is never given up for waiting. A picture
 * is given up only once it was sent: when `PATIENCE_MS` pass with no answer of any kind to what was sent (any answer says the connection is
 * still speaking, and starts the wait of the others over), it is `failed` and leaves the post, and its place among the eight is free for the next. An answer is the bytes (`ready`), `gone` for good (the tile leaves the post), or `busy` for now: asked again a
 * few seconds later, three times, then `failed`. Bytes that come after a picture was given up still count while a post wants it: it comes back.
 * A `failed` picture is asked for again when the list is read again or a connection that takes pictures opens (`takesPictures`); what was
 * sent on a connection that then closed is asked for again as the next opens. A post on screen keeps wanting its pictures across connections:
 * what a new connection let go of is asked for again as it binds, the ones the person is looking at first (`look`).
 *
 * KEEPING. The bytes are held as a data address so no screen ever contacts a third party for a picture. At most `KEEP` ready pictures are
 * held, the oldest let go first and never one a post on screen still wants. Nothing here is written to disk by this module, and it all goes with
 * the connection, except the few pictures of the newest posts that ./cached.ts keeps sealed on the device (core/cache) and puts back at a launch
 * (`seedRestored`): those stay across a new connection of the same account, so the first frames hold the pictures the person last saw.
 */
import type { ImageSource } from "expo-image";
import { create } from "zustand";

import type { FeedEvent } from "../../core/chat/store";

/** What an image is drawn from: its bytes as a data address, or a bundled file (the sample-data build's). */
export type PictureSource = ImageSource | number;

/** What the store keeps of a picture. */
export type PictureState = { status: "loading" } | { status: "ready"; source: PictureSource } | { status: "gone" } | { status: "failed" };

/** The server answers at most this many ids at once from one connection. */
export const IN_FLIGHT_MAX = 8;
/** Ids sent in any minute, under the server's 120. */
export const PER_MINUTE = 100;
export const KEEP = 60;
/**
 * The longest what was sent waits in silence, with no answer of any kind, before it leaves the post. The server answers on one connection in the
 * order asked, so on a working link the silence is about one picture: at most 160 KiB (about 218 KB as base64url, 1.75 Mbit), which is 15 s on a
 * link of 0.12 Mbit/s, far below what a phone does. Counted per answer rather than per picture, a slow link whose eight in flight take longer
 * than this in all does not give up pictures that are on their way; a longer wait than this only holds a post's room open for something that
 * most likely is not coming.
 */
export const PATIENCE_MS = 15_000;
const BUSY_AGAIN_MS = 4_000;
const BUSY_TRIES = 3;
const MINUTE_MS = 60_000;

/** What the store needs of a connection: asking for pictures. */
export type PictureLink = { requestFeedMedia: (ids: readonly string[]) => void };

type Store = { pictures: Readonly<Record<string, PictureState>> };

export const usePictureStore = create<Store>()(() => ({ pictures: {} }));

const set = (id: string, state: PictureState | undefined): void =>
  usePictureStore.setState((s) => {
    const next = { ...s.pictures };
    if (state === undefined) delete next[id];
    else next[id] = state;
    return { pictures: next };
  });

let link: PictureLink | undefined;
/** Whether the connection bound takes pictures now (it is open and speaks the feed): none is sent before it does. */
let takes = true;
/** The pictures wanted and not yet sent, in the order they go. */
const queue: string[] = [];
/** The pictures sent and not answered. */
const inFlight = new Set<string>();
const tries = new Map<string, number>();
/** When each picture sent gives up, counted from the send. */
const patience = new Map<string, ReturnType<typeof setTimeout>>();
/** When each picture that was told `busy` is asked for again. */
const retrying = new Map<string, ReturnType<typeof setTimeout>>();
/** The pictures a post on screen wants (and holds), which a new connection asks for again. */
const asking = new Set<string>();
/** The pictures of the posts the person is looking at, which are asked for first when many are asked for again. */
let looking: readonly string[] = [];
/** When each id of the last minute was sent. */
let sentAt: number[] = [];
/** The ids a post on screen wants now, which no eviction takes. */
const pinned = new Map<string, number>();
/** Oldest first: the order ready pictures were last wanted in. */
const used: string[] = [];
let pumpTimer: ReturnType<typeof setTimeout> | undefined;
let clock: () => number = Date.now;

/** The base64url of a frame as the base64 a data address takes. */
export function dataAddress(mime: string, data: string): string {
  const base64 = data.replaceAll("-", "+").replaceAll("_", "/");
  return `data:${mime};base64,${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`;
}

const stateOf = (id: string): PictureState["status"] | undefined => usePictureStore.getState().pictures[id]?.status;

function pump(): void {
  clearTimeout(pumpTimer);
  pumpTimer = undefined;
  if (link === undefined || !takes) return;
  const now = clock();
  sentAt = sentAt.filter((at) => now - at < MINUTE_MS);
  const room = Math.min(IN_FLIGHT_MAX - inFlight.size, PER_MINUTE - sentAt.length);
  if (room <= 0 || queue.length === 0) {
    // wait for the oldest answer or the oldest sent id to leave its minute
    if (queue.length > 0 && inFlight.size < IN_FLIGHT_MAX && sentAt[0] !== undefined) pumpTimer = setTimeout(pump, sentAt[0] + MINUTE_MS - now + 1);
    return;
  }
  const batch = queue.splice(0, room);
  for (const id of batch) {
    sentAt.push(now);
    inFlight.add(id);
    giveUpAfter(id);
  }
  link.requestFeedMedia(batch);
}

/** The ids of a list with those the person is looking at first, the rest as they were. */
function lookedFirst(ids: readonly string[]): string[] {
  const rank = new Map(looking.map((id, at) => [id, at] as const));
  const first = ids.filter((id) => rank.has(id)).sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
  return [...first, ...ids.filter((id) => !rank.has(id))];
}

function sortQueue(): void {
  queue.splice(0, queue.length, ...lookedFirst(queue));
}

type Answer = { source: PictureSource } | { gone: true } | { busy: true } | { failed: true };

function answered(id: string, answer: Answer): void {
  const sent = inFlight.delete(id);
  const status = stateOf(id);
  // Bytes (or word that it is gone) that come after the picture was given up still count while a post wants it. Any other late answer is stale.
  const late = !sent && asking.has(id) && (status === "loading" || status === "failed") && ("source" in answer || "gone" in answer);
  if (!sent && !late) return;
  stopWaiting(id);
  // The server answers in the order asked, on one connection: an answer of any kind says it is still speaking, so what is still waiting behind
  // it starts its wait over. A picture is given up when nothing at all has come for `PATIENCE_MS`, not because it is the eighth in line.
  for (const other of inFlight) giveUpAfter(other);
  if (late) {
    const at = queue.indexOf(id);
    if (at >= 0) queue.splice(at, 1);
  }
  if ("source" in answer) {
    tries.delete(id);
    set(id, { status: "ready", source: answer.source });
    touch(id);
    evict();
  } else if ("gone" in answer) {
    set(id, { status: "gone" });
  } else if ("busy" in answer && (tries.get(id) ?? 0) < BUSY_TRIES) {
    tries.set(id, (tries.get(id) ?? 0) + 1);
    retrying.set(
      id,
      setTimeout(() => {
        retrying.delete(id);
        if (stateOf(id) !== "loading" || inFlight.has(id) || queue.includes(id)) return;
        queue.push(id);
        pump();
      }, BUSY_AGAIN_MS),
    );
  } else {
    set(id, { status: "failed" });
  }
  pump();
}

/** Starts the wait of a picture just sent: past `PATIENCE_MS` it is given up, and the place it held among the eight is free. */
function giveUpAfter(id: string): void {
  clearTimeout(patience.get(id));
  patience.set(
    id,
    setTimeout(() => {
      patience.delete(id);
      if (!inFlight.delete(id)) return;
      set(id, { status: "failed" });
      pump();
    }, PATIENCE_MS),
  );
}

function stopWaiting(id: string): void {
  clearTimeout(patience.get(id));
  patience.delete(id);
  clearTimeout(retrying.get(id));
  retrying.delete(id);
}

function touch(id: string): void {
  const at = used.indexOf(id);
  if (at >= 0) used.splice(at, 1);
  used.push(id);
}

function evict(): void {
  const { pictures } = usePictureStore.getState();
  let held = used.filter((id) => pictures[id]?.status === "ready").length;
  for (const id of [...used]) {
    if (held <= KEEP) break;
    if (pinned.has(id)) continue;
    used.splice(used.indexOf(id), 1);
    set(id, undefined);
    held -= 1;
  }
}

/** Wants the pictures without sending anything yet. */
function wantQuietly(ids: readonly string[]): void {
  const { pictures } = usePictureStore.getState();
  for (const id of ids) {
    asking.add(id);
    const state = pictures[id];
    if (state?.status === "ready") touch(id);
    if (state !== undefined && state.status !== "failed") continue;
    set(id, { status: "loading" });
    if (!queue.includes(id) && !inFlight.has(id)) queue.push(id);
  }
}

/**
 * A screen wants these pictures: those not held are asked for, in the order given. A picture that failed before is asked for again. With no
 * connection open yet the picture is still wanted: it waits as the bone, and is asked for as one opens.
 */
export function want(ids: readonly string[]): void {
  wantQuietly(ids);
  pump();
}

/** The ids a post on screen holds on to while it shows. Returns the release. */
export function pin(ids: readonly string[]): () => void {
  for (const id of ids) pinned.set(id, (pinned.get(id) ?? 0) + 1);
  return () => {
    for (const id of ids) {
      const left = (pinned.get(id) ?? 1) - 1;
      if (left <= 0) {
        pinned.delete(id);
        asking.delete(id);
      } else pinned.set(id, left);
    }
  };
}

/** The pictures of the posts the person is looking at now, in the order shown: when many are asked for again, these go first. */
export function look(ids: readonly string[]): void {
  looking = ids;
}

/**
 * A picture whose bytes came but would not draw (the image view could not decode them): it leaves the post for this session, as one that is
 * gone does, so no post keeps an empty frame. It is not asked for again; the bytes would be the same.
 */
export function undrawable(id: string): void {
  if (usePictureStore.getState().pictures[id] === undefined) return;
  const at = used.indexOf(id);
  if (at >= 0) used.splice(at, 1);
  stopWaiting(id);
  set(id, { status: "gone" });
}

/** The pictures a post on screen holds that failed, for the order they are asked for again in. */
function failedAndHeld(): string[] {
  const failed = Object.entries(usePictureStore.getState().pictures).filter(([id, state]) => state.status === "failed" && pinned.has(id));
  return lookedFirst(failed.map(([id]) => id));
}

/** Asks again for the pictures that failed, as the list is read again. */
export function retryFailed(): void {
  const failed = failedAndHeld();
  for (const id of failed) tries.delete(id);
  want(failed);
}

/**
 * Whether the connection bound takes pictures now: it is open and speaks the feed. Nothing is sent while it does not, and a picture wanted
 * waits for it. When it comes, the pictures that failed and those waiting are asked for, the ones looked at first. When it goes, what was
 * sent has no answer coming, so it goes back to waiting and is not left to time out.
 */
export function takesPictures(now: boolean): void {
  if (takes === now) return;
  takes = now;
  if (!now) {
    const sent = [...inFlight];
    for (const id of sent) stopWaiting(id);
    inFlight.clear();
    queue.unshift(...sent);
    return;
  }
  // a new connection has its own count of what it takes in a minute
  sentAt = [];
  const failed = failedAndHeld();
  for (const id of failed) tries.delete(id);
  wantQuietly(failed);
  sortQueue();
  pump();
}

/** The ids put back from the device's cache, and what says which of them still belong to the edition shown (./cached.ts). */
const restored = new Set<string>();
let stillShown: (id: string) => boolean = () => false;
/** Who hears the bytes of a picture your Sylo sent (./cached.ts keeps the newest posts' pictures sealed on the device). */
let heardBytes: (id: string, mime: string, data: string) => void = () => undefined;

/** Wires the device cache in: which restored pictures still belong to the edition shown, and where the bytes of a picture heard go. */
export function keepRestored(shown: (id: string) => boolean, heard: (id: string, mime: string, data: string) => void): void {
  stillShown = shown;
  heardBytes = heard;
}

/**
 * Puts back a picture the device kept, unless this session already holds its bytes (or word that it is gone). A picture a post wanted before
 * the cache opened (coming, or failed) takes the one put back in its place, and is no longer asked for. Returns whether it was put.
 */
export function seedRestored(id: string, source: PictureSource): boolean {
  const status = stateOf(id);
  if (status === "ready" || status === "gone") return false;
  const at = queue.indexOf(id);
  if (at >= 0) queue.splice(at, 1);
  inFlight.delete(id);
  stopWaiting(id);
  restored.add(id);
  set(id, { status: "ready", source });
  pump();
  return true;
}

/** Puts a ready picture in the store without asking for it (the sample-data build's own pictures). */
export function seed(id: string, source: PictureSource): void {
  set(id, { status: "ready", source });
}

/** Puts any state in the store without asking (the sample-data build's own states: coming, gone). */
export function seedState(id: string, state: PictureState): void {
  set(id, state);
}

/** What the connection said of a picture. */
export function hear(event: FeedEvent): void {
  if (event.kind !== "feed_media") return;
  if (event.data !== undefined && event.mime !== undefined) {
    answered(event.id, { source: { uri: dataAddress(event.mime, event.data) } });
    heardBytes(event.id, event.mime, event.data);
  } else if (event.gone === true) answered(event.id, { gone: true });
  else if (event.busy === true) answered(event.id, { busy: true });
  else answered(event.id, { failed: true });
}

/** Lets go of everything: the connection changed (another person, signed out), or there is none. */
export function reset(): void {
  restored.clear();
  asking.clear();
  looking = [];
  letGo();
}

/** Lets go of everything but the pictures put back from the device's cache that the edition shown still has: they are the person's, for this account. */
function letGo(): void {
  const kept = Object.fromEntries(
    Object.entries(usePictureStore.getState().pictures).filter(([id, state]) => restored.has(id) && state.status === "ready" && stillShown(id)),
  );
  for (const timer of [...patience.values(), ...retrying.values()]) clearTimeout(timer);
  patience.clear();
  retrying.clear();
  clearTimeout(pumpTimer);
  pumpTimer = undefined;
  inFlight.clear();
  queue.length = 0;
  tries.clear();
  sentAt = [];
  used.length = 0;
  usePictureStore.setState({ pictures: kept });
  for (const id of restored) if (kept[id] === undefined) restored.delete(id);
  // the posts on screen are still there: what was let go is wanted again, asked for if a connection is open, else waiting for one
  for (const id of [...asking]) if (!pinned.has(id)) asking.delete(id);
  want(lookedFirst([...asking]));
}

/**
 * Binds the store to a connection until the returned function is called, which lets go of every picture held but those restored from the
 * device's cache (`letGo`). `takesPictures` says whether the connection can be asked for pictures yet (a connection just made cannot).
 */
export function bind(to: PictureLink, takesNow = true): () => void {
  link = to;
  takes = takesNow;
  letGo();
  return () => {
    if (link === to) {
      link = undefined;
      takes = false;
    }
    letGo();
  };
}

/** The clock the minute is counted by (tests). */
export function setClock(now: () => number): void {
  clock = now;
}
