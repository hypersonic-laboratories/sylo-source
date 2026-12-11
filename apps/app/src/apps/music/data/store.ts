/**
 * The library as this device holds it: read a page at a time over the connection, kept current by the frames your Sylo sends, and written back by the few
 * actions a person has (a heart, a playlist, an add, a make). One store for the app; `createMusic` makes it over a link, so a test gives a fake link.
 *
 *   const song = useMusic((s) => s.tracks[id]);       // a screen's read
 *   music.favourite(id, true);                        // an action: optimistic where it is a toggle, put back when refused
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { MusicLimit, MusicMakeFrame, MusicResultCode, Playlist } from "@sylo/protocol/client/music";
import type { MusicServerFrame } from "@sylo/protocol/client/session";
import { create } from "zustand";

import { randomBytes } from "@/core/platform/random";
import type { MusicLink } from "./link";
import { EMPTY, type Library, reduceFrame } from "./reduce";

/** `failed` is a read that was refused or never answered: the screen says so and offers a retry. */
export type Status = "idle" | "loading" | "ready" | "unavailable" | "failed";
/** `why` is the refusal that failed the last read (a `no_keys` is a browser whose grant names no Files, or a device still locked), absent for a read that was lost. */
export type State = Library & {
  readonly status: Status;
  readonly why?: MusicResultCode | undefined;
  readonly refusals: Readonly<Record<string, MusicResultCode | "offline">>;
};

/** How long an action waits for the answer that names it. */
export const ANSWER_MS = 30_000;

/** How long after a failed read the next try waits, each in turn; after the last the person's Try again is the way. */
export const RETRY_MS: readonly number[] = [2_000, 6_000, 20_000, 60_000];

export type Answer = { readonly ok: true } | { readonly ok: false; readonly code: MusicResultCode | "offline"; readonly limit?: MusicLimit };

export interface MusicDeps {
  readonly newId?: () => string;
  readonly setTimeout?: (run: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

/** A request's ask: 22 characters of base64url, as the frame wants. */
const newAsk = (): string => encodeBase64url(randomBytes(16));
const newOp = (): string => encodeBase64url(randomBytes(12));

export type MakeRequest = Omit<MusicMakeFrame, "type" | "ask">;

export function createMusic(deps: MusicDeps = {}) {
  const idOf = deps.newId ?? newOp;
  const later = deps.setTimeout ?? ((run, ms) => setTimeout(run, ms));
  const cancelLater = deps.clearTimeout ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const useMusic = create<State>(() => ({ ...EMPTY, status: "idle", refusals: {} }));
  const waiting = new Map<string, (answer: Answer) => void>();
  let link: MusicLink | undefined;
  let stopListening: (() => void) | undefined;
  let reading: { readonly id: string; first: boolean } | undefined;
  let readTimer: unknown;
  let retryTimer: unknown;
  let retries = 0;
  // the connection was taking Music at the last `sync`: a change from not to does is a return, and what changed while it was away is not known
  let tookBefore = false;
  // the jobs the desk told while this read ran: it tells every one still making ahead of the first page, so a making job it did not tell has ended unseen
  let told = new Set<string>();
  // a read whose answer never came (the connection went away under it) is read again when the connection is back; a refused one waits for the person's retry
  let unanswered = false;

  const set = (patch: Partial<State>) => useMusic.setState(patch);

  /** Waits, then reads again by itself after a read that failed: a read lost to a trip to another app should never need the person's Try again. */
  const retryLater = () => {
    if (retryTimer !== undefined || retries >= RETRY_MS.length) return;
    const delay = RETRY_MS[retries] ?? 0;
    retries += 1;
    retryTimer = later(() => {
      retryTimer = undefined;
      if (useMusic.getState().status === "failed" && link?.takes() === true && reading === undefined) {
        set({ status: "loading" });
        askMore();
      }
    }, delay);
  };

  const stopReading = () => {
    if (readTimer !== undefined) cancelLater(readTimer);
    readTimer = undefined;
    reading = undefined;
  };

  const askMore = (cursor?: string) => {
    const id = idOf();
    if (readTimer !== undefined) cancelLater(readTimer);
    reading = { id, first: cursor === undefined };
    if (cursor === undefined) told = new Set();
    readTimer = later(() => {
      readTimer = undefined;
      if (reading?.id !== id) return;
      reading = undefined;
      unanswered = true;
      set({ status: "failed", why: undefined });
      retryLater();
    }, ANSWER_MS);
    link?.send({ type: "music_list", requestId: id, ...(cursor === undefined ? {} : { cursor }) });
  };

  const hear = (frame: MusicServerFrame) => {
    if (frame.type === "music_page") {
      if (reading?.id !== frame.requestId) return;
      const first = reading.first;
      stopReading();
      retries = 0;
      useMusic.setState((held) => {
        const next = { ...reduceFrame(held, frame, first), status: frame.cursor === undefined ? ("ready" as const) : ("loading" as const), why: undefined };
        if (frame.cursor !== undefined) return next;
        // a job still making here that the desk did not tell has ended while this device was away: its songs are in the library, so the row goes
        const jobs = Object.fromEntries(Object.entries(next.jobs).filter(([id, job]) => job.state !== "making" || told.has(id)));
        return { ...next, jobs };
      });
      if (frame.cursor !== undefined) askMore(frame.cursor);
      return;
    }
    if (frame.type === "music_result") {
      if (reading?.id === frame.ref) {
        stopReading();
        set({ status: "failed", why: frame.code });
        retryLater();
        return;
      }
      const done = waiting.get(frame.ref);
      if (frame.outcome === "refused") set({ refusals: { ...useMusic.getState().refusals, [frame.ref]: frame.code ?? "invalid" } });
      waiting.delete(frame.ref);
      done?.(
        frame.outcome === "done" ? { ok: true } : { ok: false, code: frame.code ?? "invalid", ...(frame.limit === undefined ? {} : { limit: frame.limit }) },
      );
      return;
    }
    if (frame.type === "music_job") told.add(frame.id);
    useMusic.setState((held) => reduceFrame(held, frame));
  };

  /** Reads the library again, quietly: what is held stays on screen and a failed read is tried again by itself. */
  const refresh = () => {
    if (link?.takes() !== true || reading !== undefined) return;
    if (useMusic.getState().status !== "ready") set({ status: "loading" });
    askMore();
  };

  /** Sends `frame` and waits for the `music_result` that names `ref`. */
  const ask = async (ref: string, send: () => void): Promise<Answer> => {
    const bound = link;
    if (bound?.takes() !== true && !(bound !== undefined && (await bound.whenOpen()) && link === bound && bound.takes())) return { ok: false, code: "offline" };
    return new Promise<Answer>((resolve) => {
      const timer = later(() => {
        waiting.delete(ref);
        resolve({ ok: false, code: "offline" });
      }, ANSWER_MS);
      waiting.set(ref, (answer) => {
        cancelLater(timer);
        resolve(answer);
      });
      send();
    });
  };

  const send = (frame: Parameters<MusicLink["send"]>[0]) => link?.send(frame);

  return {
    useMusic,
    /** Binds the store to a connection (or to none): what it held of another connection goes. */
    attach(next: MusicLink | undefined): void {
      if (next === link) return;
      stopListening?.();
      stopListening = undefined;
      link = next;
      stopReading();
      if (retryTimer !== undefined) cancelLater(retryTimer);
      retryTimer = undefined;
      retries = 0;
      tookBefore = false;
      waiting.clear();
      useMusic.setState({ ...EMPTY, status: "idle", refusals: {} });
      if (next) stopListening = next.listen(hear);
    },
    /** Reads the library when the connection takes it: called as the connection changes, and does nothing once a read has begun. */
    sync(): void {
      const { status } = useMusic.getState();
      if (!link) return;
      const took = tookBefore;
      tookBefore = link.takes();
      if (!link.takes()) {
        if (status !== "unavailable") set({ status: "unavailable" });
        return;
      }
      // the connection is back after a drop: frames sent meanwhile were missed (a song that finished, a take that landed), so the library is read again
      if (!took && (status === "ready" || status === "failed") && reading === undefined) {
        unanswered = false;
        refresh();
        return;
      }
      if (status === "idle" || status === "unavailable" || (status === "failed" && unanswered)) {
        unanswered = false;
        set({ status: "loading" });
        askMore();
      }
    },
    /** Called as the app comes back to the front: the connection may have been cut under it without a change the store saw. */
    refresh,
    reload(): void {
      retries = 0;
      if (link?.takes() !== true) return;
      set({ status: "loading" });
      askMore();
    },
    async favourite(track: string, on: boolean): Promise<Answer> {
      const held = useMusic.getState().tracks[track];
      if (!held) return { ok: false, code: "not_found" };
      set({ tracks: { ...useMusic.getState().tracks, [track]: { ...held, favourite: on } } });
      const opId = idOf();
      const answer = await ask(opId, () => send({ type: "music_edit", opId, track, fields: { favourite: on } }));
      if (!answer.ok) {
        const now = useMusic.getState().tracks[track];
        if (now) set({ tracks: { ...useMusic.getState().tracks, [track]: { ...now, favourite: held.favourite } } });
      }
      return answer;
    },
    add(files: readonly string[], source: "upload" | "drive"): Promise<Answer> {
      const opId = idOf();
      return ask(opId, () => send({ type: "music_add", opId, files: [...files], source }));
    },
    remove(tracks: readonly string[], del: boolean): Promise<Answer> {
      const opId = idOf();
      return ask(opId, () => send({ type: "music_remove", opId, tracks: [...tracks], delete: del }));
    },
    savePlaylist(name: string, tracks: readonly string[], id?: Playlist["id"]): Promise<Answer> {
      const opId = idOf();
      return ask(opId, () => send({ type: "playlist_put", opId, ...(id === undefined ? {} : { id }), name, tracks: [...tracks] }));
    },
    deletePlaylist(id: Playlist["id"]): Promise<Answer> {
      const opId = idOf();
      return ask(opId, () => send({ type: "playlist_delete", opId, id }));
    },
    /** Starts a song's making; the progress comes as `music_job` frames carrying the returned `ask`. A refusal comes as the answer. */
    make(request: MakeRequest): { readonly ask: string; readonly answer: Promise<Answer> } {
      const askId = newAsk();
      // a make is answered by its job (`music_job`) unless it is refused at the door, which is a `music_result`: the first of the two settles it
      const answer = ask(askId, () => send({ type: "music_make", ask: askId, ...request }));
      const stop = useMusic.subscribe((state) => {
        if (Object.values(state.jobs).some((job) => job.ask === askId)) {
          waiting.get(askId)?.({ ok: true });
          waiting.delete(askId);
          stop();
        }
      });
      void answer.then(stop);
      return { ask: askId, answer };
    },
    cancelMake(askId: string): void {
      send({ type: "music_make_cancel", ask: askId });
    },
    keepTake(job: string, take: 1 | 2): Promise<Answer> {
      const opId = idOf();
      return ask(opId, () => send({ type: "music_keep_take", opId, job, take }));
    },
    /** One `music_played` frame, at most 50 ids: the player's batch. */
    async played(tracks: readonly string[]): Promise<void> {
      if (tracks.length === 0 || link?.takes() !== true) return;
      send({ type: "music_played", tracks: [...tracks] });
    },
  };
}

export type Music = ReturnType<typeof createMusic>;

/** The app's one library. */
export const music: Music = createMusic();
export const useMusic = music.useMusic;
