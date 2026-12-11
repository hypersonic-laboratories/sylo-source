/**
 * The pictures and words of the attachments on screen: asked of your Sylo by id (client protocol, rule 556) and kept in memory for the session.
 *
 * ASKING. A screen says which it wants (`want`); they are asked for in requests of at most eight ids of one view (a thumbnail, the full picture, a
 * file's words), at most `PER_MINUTE` ids a minute, under the 120 the server answers. An answer is the bytes or words (`ready`), `gone` for good, `unavailable`
 * (it has nothing of that view), or `busy` for now: asked again a few seconds later, three times. An id sent whose connection closes gets no
 * answer, so none waits longer than `ANSWER_MS`. Nothing is asked of a connection that does not take attachments (`BodyLink.takes`: cold start from the
 * kept thread, offline, reconnecting): the wants wait, drawn as loading, and go the moment it does (`resume`), so the connection's own "nothing could be asked"
 * is never kept as if your Sylo had said it has no picture (a person's own photo read "No preview" for the whole session). One that failed is asked again when
 * a screen shows it again, when the connection has caught up, and by `retry` (a tap on its tile).
 *
 * KEEPING. A picture is held as a data address, so no screen contacts a third party for it. At most `KEEP` pictures and `KEEP_TEXT` files' words
 * are held, the oldest let go first and never one a screen still shows. Nothing here is written to disk, and it all goes with the connection.
 */
import { create } from "zustand";
import type { AttachEvent } from "@/core/chat/store";
import { dataAddress } from "../../feed/media-store";

export type View = "thumb" | "full" | "text";

export type BodyState =
  | { status: "loading" }
  | { status: "ready"; uri: string }
  | { status: "text"; text: string }
  | { status: "gone" }
  /** `words` is what a tile of a session's transcript says when it has a reason of its own (../../../apps/code/pictures.ts); absent: the chat's "No preview". */
  | { status: "unavailable"; words?: string }
  | { status: "failed" };

/** Ids in one request, the most the server answers at once. */
export const REQUEST_MAX = 8;
export const IN_FLIGHT_MAX = 16;
/** Ids sent in any minute, under the server's 120. */
export const PER_MINUTE = 100;
export const KEEP = 80;
export const KEEP_TEXT = 12;
const ANSWER_MS = 20_000;
const BUSY_AGAIN_MS = 4_000;
const BUSY_TRIES = 3;
const MINUTE_MS = 60_000;

/** What the store needs of a connection: asking, and whether it can be asked now (open, at the minor that added attachments). */
export type BodyLink = { request: (ids: readonly string[], view: View) => void; takes?: () => boolean };

type Store = { bodies: Readonly<Record<string, BodyState>> };
export const useBodies = create<Store>()(() => ({ bodies: {} }));

/** The key a state is held under. */
export const keyOf = (id: string, view: View): string => `${view}:${id}`;

const set = (key: string, state: BodyState | undefined): void =>
  useBodies.setState((s) => {
    const next = { ...s.bodies };
    if (state === undefined) delete next[key];
    else next[key] = state;
    return { bodies: next };
  });

let link: BodyLink | undefined;
const queue: string[] = [];
const inFlight = new Map<string, ReturnType<typeof setTimeout>>();
const tries = new Map<string, number>();
let sentAt: number[] = [];
const pinned = new Map<string, number>();
const used: string[] = [];
let pumpTimer: ReturnType<typeof setTimeout> | undefined;
let clock: () => number = Date.now;

const viewOfKey = (key: string): View => key.slice(0, key.indexOf(":")) as View;
const idOfKey = (key: string): string => key.slice(key.indexOf(":") + 1);

function pump(): void {
  clearTimeout(pumpTimer);
  pumpTimer = undefined;
  if (link === undefined || link.takes?.() === false) return;
  const now = clock();
  sentAt = sentAt.filter((at) => now - at < MINUTE_MS);
  for (;;) {
    const room = Math.min(IN_FLIGHT_MAX - inFlight.size, PER_MINUTE - sentAt.length, REQUEST_MAX);
    const head = queue[0];
    if (head === undefined) return;
    if (room <= 0) {
      // wait for the oldest answer or the oldest sent id to leave its minute
      if (inFlight.size < IN_FLIGHT_MAX && sentAt[0] !== undefined) pumpTimer = setTimeout(pump, sentAt[0] + MINUTE_MS - now + 1);
      return;
    }
    const view = viewOfKey(head);
    const batch: string[] = [];
    for (let at = 0; at < queue.length && batch.length < room; ) {
      const key = queue[at];
      if (key !== undefined && viewOfKey(key) === view) {
        batch.push(key);
        queue.splice(at, 1);
      } else at += 1;
    }
    for (const key of batch) {
      sentAt.push(now);
      inFlight.set(
        key,
        setTimeout(() => answered(key, { failed: true }), ANSWER_MS),
      );
    }
    link.request(batch.map(idOfKey), view);
  }
}

type Answer = { state: BodyState } | { busy: true } | { failed: true };

function answered(key: string, answer: Answer): void {
  const timer = inFlight.get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  inFlight.delete(key);
  if ("state" in answer) {
    tries.delete(key);
    set(key, answer.state);
    if (answer.state.status === "ready" || answer.state.status === "text") {
      touch(key);
      evict();
    }
  } else if ("busy" in answer && (tries.get(key) ?? 0) < BUSY_TRIES) {
    tries.set(key, (tries.get(key) ?? 0) + 1);
    setTimeout(() => {
      if (link !== undefined && useBodies.getState().bodies[key]?.status === "loading") {
        queue.push(key);
        pump();
      }
    }, BUSY_AGAIN_MS);
  } else {
    set(key, { status: "failed" });
  }
  pump();
}

function touch(key: string): void {
  const at = used.indexOf(key);
  if (at >= 0) used.splice(at, 1);
  used.push(key);
}

function evict(): void {
  const { bodies } = useBodies.getState();
  for (const [kind, cap] of [
    ["text", KEEP_TEXT],
    ["picture", KEEP],
  ] as const) {
    const mine = (key: string) => (kind === "text") === (viewOfKey(key) === "text");
    let held = used.filter((key) => mine(key) && bodies[key] !== undefined).length;
    for (const key of [...used]) {
      if (held <= cap) break;
      if (!mine(key) || pinned.has(key)) continue;
      used.splice(used.indexOf(key), 1);
      set(key, undefined);
      held -= 1;
    }
  }
}

/** A screen wants these, in this view: those not held are asked for, in the order given. One that failed before is asked for again. */
export function want(ids: readonly string[], view: View): void {
  const { bodies } = useBodies.getState();
  for (const id of ids) {
    const key = keyOf(id, view);
    const state = bodies[key];
    if (state?.status === "ready" || state?.status === "text") touch(key);
    if (state !== undefined && state.status !== "failed") continue;
    if (link === undefined) continue;
    set(key, { status: "loading" });
    if (!queue.includes(key) && !inFlight.has(key)) queue.push(key);
  }
  pump();
}

/** What a screen showing these holds on to while it shows. Returns the release. */
export function pin(ids: readonly string[], view: View): () => void {
  const keys = ids.map((id) => keyOf(id, view));
  for (const key of keys) pinned.set(key, (pinned.get(key) ?? 0) + 1);
  return () => {
    for (const key of keys) {
      const left = (pinned.get(key) ?? 1) - 1;
      if (left <= 0) pinned.delete(key);
      else pinned.set(key, left);
    }
  };
}

/** Puts a state in the store without asking (the sample-data build's own, and the local copy of what was just sent). */
export function seed(id: string, view: View, state: BodyState): void {
  set(keyOf(id, view), state);
}

/** What the connection said of an attachment's body. */
export function hear(event: AttachEvent): void {
  if (event.kind !== "attach_body") return;
  const key = keyOf(event.id, event.view);
  if (event.data !== undefined && event.mime !== undefined) answered(key, { state: { status: "ready", uri: dataAddress(event.mime, event.data) } });
  else if (event.text !== undefined) answered(key, { state: { status: "text", text: event.text } });
  else if (event.gone === true) answered(key, { state: { status: "gone" } });
  else if (event.busy === true) answered(key, { busy: true });
  else if (event.unavailable === true) answered(key, { state: { status: "unavailable" } });
  else answered(key, { failed: true });
}

/** Asks again for what failed, as the connection has caught up and a screen still shows it. */
export function retryFailed(): void {
  const failed = Object.entries(useBodies.getState().bodies).filter(([, state]) => state.status === "failed");
  for (const [key] of failed) tries.delete(key);
  for (const [key] of failed) if (pinned.has(key)) want([idOfKey(key)], viewOfKey(key));
}

/** Asks again for this one picture or file, whatever it last said: the person tapped it. Nothing else is asked for again. */
export function retry(id: string, view: View): void {
  const key = keyOf(id, view);
  const was = useBodies.getState().bodies[key]?.status;
  if (link === undefined || inFlight.has(key) || (was !== "failed" && was !== "unavailable")) return;
  tries.delete(key);
  set(key, { status: "failed" });
  want([id], view);
}

/** The connection may take attachments now: what waited for it is asked. */
export function resume(): void {
  if (queue.length > 0) pump();
}

/** Lets go of everything: the connection changed (another person, signed out), or there is none. */
export function reset(): void {
  for (const timer of inFlight.values()) clearTimeout(timer);
  clearTimeout(pumpTimer);
  pumpTimer = undefined;
  inFlight.clear();
  queue.length = 0;
  tries.clear();
  sentAt = [];
  used.length = 0;
  useBodies.setState({ bodies: {} });
}

/** Binds the store to a connection until the returned function is called, which lets go of everything held. */
export function bind(to: BodyLink): () => void {
  reset();
  link = to;
  // a screen that wanted something before there was a connection to ask is still showing it
  for (const key of pinned.keys()) want([idOfKey(key)], viewOfKey(key));
  return () => {
    if (link === to) link = undefined;
    reset();
  };
}

/** The clock the minute is counted by (tests). */
export function setClock(now: () => number): void {
  clock = now;
}
