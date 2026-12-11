/**
 * The pictures the person gave their pages: their own, your Sylo's, and any other page's. A picture is a small square JPEG chosen in the page's
 * info box (`PictureControl`) and shown wherever the page's disc is (`PageAvatar`).
 *
 *   const uri = usePagePicture(pictureKey(page));   // the page's picture as a data address, or undefined
 *   savePicture(chat, key, uri) · dropPicture(chat, key)      // sent to your Sylo; shown at once
 *   linkPictures(chat)                                         // session/SessionBridge: the pictures come from the chat, until it is let go
 *
 * The pictures live with the rest of Mepedia, sealed on the person's pod (client protocol, rules 618 to 632): your Sylo makes each again with its own
 * encoder, keeps it with the account, tells every device which there are and at which version in its sync, and sends each as it changes. A device asks
 * only for those it lacks or holds another version of. A device keeps them in memory, and sealed in the cache for the next launch's first frames (./cached `keepPictures`; the sync then replaces them), and none outlasts the account they came from: a sign-out, a removed device or another account starts with none (the cache is wiped), and a picture chosen while the session ended is never
 * sent (`PictureControl` checks the chat is still the one it started with). A page's key is `you` for the person's, `sylo` for your Sylo's, else
 * the id your Sylo gave the page when it wrote it (`PageEntry.serverId`, not the route id the app draws it under). A page your Sylo has not
 * written yet (a note or two so far) has none: a picture chosen for it is shown and kept on this device, then sent once the page has its id
 * (`sendPending`); until then a reload or a sign-out loses it.
 */

import type { NoteSubject } from "@sylo/protocol/client/frames";
import { PICTURE_KEY } from "@sylo/protocol/client/pictures";
import { create } from "zustand";
import type { ChatStore as CoreChat, PictureEvent, PicturesEvent } from "@/core/chat/store";

import type { PageEntry } from "./pages/source";
import { YOU } from "./types";

const JPEG_PREFIX = "data:image/jpeg;base64,";

/** A picture chosen for a page your Sylo has not written yet: the picture, the subject that names the page, and whether your Sylo was asked to make it. */
type Waiting = { readonly uri: string; readonly subject: NoteSubject | undefined; readonly asked: boolean };

type Pictures = {
  /** What your Sylo holds, by page key, as data addresses. */
  held: Readonly<Record<string, string>>;
  /** The version of each picture held, by page key (rule 621). */
  versions: Readonly<Record<string, number>>;
  /** What this device has put or taken away that your Sylo hasn't answered yet: an address, or null for a removal. */
  local: Readonly<Record<string, string | null>>;
  /** Why the last picture put for a page was not kept. */
  problem: Readonly<Record<string, string>>;
  /** What was chosen for pages your Sylo has not written yet, by the route id they are drawn under: shown from here until the page has an id. */
  waiting: Readonly<Record<string, Waiting>>;
  hold(key: string, uri: string | undefined, version?: number): void;
  put(key: string, uri: string | null): void;
  wait(id: string, waiting: Waiting | null): void;
  refuse(key: string, code: string): void;
  /** Starts over; `keepHeld` keeps what your Sylo held (as the sealed cache restored it) and drops only what this device was doing. */
  reset(keepHeld?: boolean): void;
};

export const usePictures = create<Pictures>()((set) => ({
  held: {},
  versions: {},
  local: {},
  problem: {},
  waiting: {},
  hold: (key, uri, version) =>
    set((s) => {
      const { [key]: _answered, ...local } = s.local;
      const { [key]: _problem, ...problem } = s.problem;
      const held = { ...s.held };
      const versions = { ...s.versions };
      if (uri === undefined) {
        delete held[key];
        delete versions[key];
      } else {
        held[key] = uri;
        if (version !== undefined) versions[key] = version;
      }
      return { held, versions, local, problem };
    }),
  put: (key, uri) =>
    set((s) => {
      const { [key]: _problem, ...problem } = s.problem;
      return { local: { ...s.local, [key]: uri }, problem };
    }),
  wait: (id, one) =>
    set((s) => {
      const { [id]: _waited, ...waiting } = s.waiting;
      const { [id]: _problem, ...problem } = s.problem;
      if (one !== null) return { waiting: { ...waiting, [id]: one }, problem };
      const { [id]: _shown, ...local } = s.local;
      return { waiting, problem, local };
    }),
  refuse: (key, code) =>
    set((s) => {
      const { [key]: _gone, ...local } = s.local;
      return { local, problem: { ...s.problem, [key]: code } };
    }),
  reset: (keepHeld = false) => set(keepHeld ? { local: {}, problem: {}, waiting: {} } : { held: {}, versions: {}, local: {}, problem: {}, waiting: {} }),
}));

/** The key a page's picture is kept under: the person's `you`, your Sylo's `sylo`, else its id with your Sylo, or its route id while it has none yet. */
export function pictureKey(page: Pick<PageEntry, "id" | "own" | "serverId">): string {
  if (page.own !== undefined) return page.own;
  return page.id === YOU ? YOU : (page.serverId ?? page.id);
}

/** Whether a key is one your Sylo takes (rule 618): a page it has written, not one it has yet to. */
export const sendable = (key: string): boolean => PICTURE_KEY.test(key);

/** A page's picture: what this device has just chosen, else what your Sylo holds. */
export function usePagePicture(key: string): string | undefined {
  return usePictures((s) => {
    const mine = s.local[key];
    return mine === undefined ? s.held[key] : (mine ?? undefined);
  });
}

/**
 * The picture a page's disc wears by the person's choosing, from what this device has put (`local`) over what your Sylo holds (`held`). Never your
 * Sylo's page: it wears its creature as it is now, and nothing of it is kept here.
 */
export function chosenPicture(
  page: Pick<PageEntry, "id" | "own" | "serverId">,
  local: Readonly<Record<string, string | null>>,
  held: Readonly<Record<string, string>>,
): string | undefined {
  if (page.own === "sylo") return undefined;
  const key = pictureKey(page);
  const mine = local[key];
  return mine === undefined ? held[key] : (mine ?? undefined);
}

/** Why the picture last put for a page was not kept, or undefined. */
export function usePictureProblem(key: string): string | undefined {
  return usePictures((s) => s.problem[key]);
}

/** A data address as the base64url of its JPEG. */
export function toWire(uri: string): string | undefined {
  if (!uri.startsWith(JPEG_PREFIX)) return undefined;
  return uri.slice(JPEG_PREFIX.length).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The pictures this device holds, as the export takes them (rule 632): each JPEG's base64url by its page's key. */
export function heldPictures(): ReadonlyMap<string, string> {
  const wires = Object.entries(usePictures.getState().held).flatMap(([key, uri]) => {
    const wire = toWire(uri);
    return wire === undefined ? [] : [[key, wire] as const];
  });
  return new Map(wires);
}

/** The base64url of a JPEG as a data address. */
export function fromWire(data: string): string {
  const base64 = data.replace(/-/g, "+").replace(/_/g, "/");
  return `${JPEG_PREFIX}${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`;
}

/**
 * Gives a page a picture: shown at once, and sent to your Sylo through `chat`, whose answer settles it (or takes it back, saying why). With no
 * chat (the sample-data build) it is shown and kept in memory only.
 */
export function savePicture(chat: CoreChat | null, key: string, uri: string, subject?: NoteSubject): void {
  const wire = toWire(uri);
  if (wire === undefined) {
    usePictures.getState().refuse(key, "invalid");
    return;
  }
  const { put, wait } = usePictures.getState();
  put(key, uri);
  if (!sendable(key)) {
    // a page your Sylo has not written yet: shown from here, and your Sylo is asked to make the page and keep the picture at once, naming the
    // page by its subject (rule 619); the page comes to the list with its id, and the picture is then the page's own
    wait(key, { uri, subject, asked: chat !== null && subject !== undefined });
    if (subject !== undefined && chat !== null) whenOpen(chat, key, () => chat.putPicture(key, wire, subject));
    return;
  }
  if (chat !== null) whenOpen(chat, key, () => chat.putPicture(key, wire));
}

/** How long a picture waits for a dropped connection to come back before it is refused as `offline`. */
const REOPEN_MS = 20_000;
/** The pictures waiting for their connection, each as the way to give up on it. */
const pending = new Set<() => void>();

/**
 * Sends now, or once the connection is open again. The system's photo chooser sends the app to the background, which drops its connection, and the
 * picture is chosen as the app comes back, a moment before the connection does: refusing it then said it could not be saved when nothing was wrong.
 * A connection that is not on its way back (stopped, signed out) refuses at once, as does one that has not opened within `REOPEN_MS`.
 */
function whenOpen(chat: CoreChat, key: string, send: () => void): void {
  const comingBack = () => {
    const { isOpen, status } = chat.getSnapshot();
    return !isOpen && (status.kind === "connecting" || status.kind === "retrying");
  };
  if (!comingBack()) {
    send();
    return;
  }
  let over = false;
  let unsubscribe = () => {};
  const finish = () => {
    over = true;
    clearTimeout(timer);
    unsubscribe();
    pending.delete(giveUp);
  };
  const giveUp = () => {
    if (over) return;
    finish();
    const { wait, refuse } = usePictures.getState();
    // a page with no id yet is shown from here only while it waits: taking it back is `wait` with none
    if (!sendable(key)) wait(key, null);
    refuse(key, "offline");
  };
  const timer = setTimeout(giveUp, REOPEN_MS);
  unsubscribe = chat.subscribe(() => {
    if (over || !chat.getSnapshot().isOpen) return;
    finish();
    send();
  });
  pending.add(giveUp);
}

/**
 * A picture chosen while a chat was live, given to the page once the chooser has closed. `started` is the chat the choice began in and `current` the
 * one that is live now: if the session ended or another account's began in between, the picture is dropped and nothing is sent or shown. With no chat
 * at all (still connecting) there is nowhere to keep it, so it is refused as `offline`, except in the sample-data build (`sample`), which keeps it in
 * memory. Returns whether the picture was taken.
 */
export function givePicture(started: CoreChat | null, current: CoreChat | null, key: string, uri: string, sample: boolean, subject?: NoteSubject): boolean {
  if (started !== current) return false;
  if (started === null && !sample) usePictures.getState().refuse(key, "offline");
  else savePicture(started, key, uri, subject);
  return true;
}

/** Takes a page's picture away: its own mark shows at once, and your Sylo is told. */
export function dropPicture(chat: CoreChat | null, key: string): void {
  if (!sendable(key)) {
    usePictures.getState().wait(key, null);
    return;
  }
  usePictures.getState().put(key, null);
  chat?.removePicture(key);
}

/**
 * The pictures chosen for pages that had no id with your Sylo then, for the pages that have one now: your Sylo made each page and kept its picture
 * when it was chosen, so the picture is shown under the page's id from here until your Sylo's own answer replaces it. One that was never asked for
 * (no subject to name the page by) is sent by the id now. `pages` are the pages as drawn; a picture waiting for a page that is gone stays, harmless,
 * until the session ends.
 */
export function sendPending(chat: CoreChat | null, pages: readonly Pick<PageEntry, "id" | "serverId">[]): void {
  if (chat === null) return;
  const { waiting, wait, put, held } = usePictures.getState();
  for (const page of pages) {
    const one = waiting[page.id];
    if (one === undefined || page.serverId === undefined || !sendable(page.serverId)) continue;
    wait(page.id, null);
    if (!one.asked) savePicture(chat, page.serverId, one.uri);
    else if (held[page.serverId] === undefined) put(page.serverId, one.uri);
  }
}

/** One answer from your Sylo about a page's picture. */
export function hearPicture(event: PictureEvent): void {
  const { hold, refuse } = usePictures.getState();
  if (event.outcome === "held") hold(event.key, fromWire(event.data), event.version);
  else if (event.outcome === "removed") hold(event.key, undefined);
  else if ("subject" in event) refuseWaiting(event.subject, event.code);
  else refuse(event.key, event.code);
}

/** Your Sylo kept no picture for a page it was asked to make by its subject: the page's mark shows again, and the reason is said. */
function refuseWaiting(subject: NoteSubject, code: string): void {
  const { waiting, wait, refuse } = usePictures.getState();
  for (const [id, one] of Object.entries(waiting)) {
    if (one.subject?.name === subject.name && one.subject.kind === subject.kind) {
      wait(id, null);
      refuse(id, code);
    }
  }
}

/** Every picture still waiting for its connection is let go (the account or the session it was chosen in is over), and the state is cleared. */
export const resetPictures = (keepHeld = false) => {
  for (const cancel of [...pending]) {
    pending.delete(cancel);
    cancel();
  }
  usePictures.getState().reset(keepHeld);
};

/**
 * What a sync's list asks of a device (rule 621): the keys of the pictures it lacks or holds another version of, and the keys it holds that your Sylo
 * no longer does.
 */
export function reconcile(held: PicturesEvent["held"], versions: Readonly<Record<string, number>>, have: Readonly<Record<string, string>>) {
  const listed = new Set(held.map((one) => one.key));
  return {
    ask: held.filter((one) => have[one.key] === undefined || versions[one.key] !== one.version).map((one) => one.key),
    drop: Object.keys(have).filter((key) => !listed.has(key)),
  };
}

/** The pictures come from `chat` for as long as it is the session's; none stays when it is let go. Returns the unlink. */
export function linkPictures(chat: CoreChat): () => void {
  // what the sealed cache restored for the first frames (./cached) stays until the sync's list replaces it: the sync's `reconcile` asks only for
  // the pictures this device lacks or holds another version of, and lets go of those your Sylo no longer holds. Whatever was held before this link
  // was this account's, as the unlink below clears it (sign-out) and the cache is wiped for another account.
  resetPictures(true);
  const unhear = chat.onPicture(hearPicture);
  // each connection's sync lists the pictures held now and their versions: one taken away on another device while this one was off is let go, and
  // only those this device lacks or holds another version of are asked for
  const unlist = chat.onPictures((event) => {
    const { held, versions } = usePictures.getState();
    const { ask, drop } = reconcile(event.held, versions, held);
    for (const key of drop) usePictures.getState().hold(key, undefined);
    if (ask.length > 0) chat.getPictures(ask);
  });
  return () => {
    unhear();
    unlist();
    resetPictures();
  };
}
