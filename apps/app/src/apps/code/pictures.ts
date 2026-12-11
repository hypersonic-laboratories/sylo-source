/**
 * The pictures of a session's transcript, for one open thread: asked of the Mac they are on (`remote_picture`, capability `remote_transcript_pictures`) one at a time
 * as their tiles come on screen, and kept in memory while the thread is open. The host's lines name them (`picture: <line> <n> <media type> <name>`, device-host spec,
 * rule 45); each is fetched part by part, as a file is (./files.ts), through the source's `picture`.
 *
 * ASKING. Nothing is asked until a tile that shows the picture is on screen (`want`), and a picture whose tile left before its turn is not asked at all. At most
 * `IN_FLIGHT` are on their way at once, the rest wait in the order they were wanted. A picture that failed with a code that may pass (`AGAIN_CODES`: the Mac's budget,
 * the link, a part that did not come whole) is asked for again by itself, at most `AUTO_MS.length` times, after each wait in `AUTO_MS`, and its tile keeps loading
 * meanwhile; then it stays as it is until the person taps it (`retry`), and then only that one is asked for again. One the Mac says is gone, or will not show, is not asked for again.
 *
 * KEEPING. At most `KEEP` decoded pictures are held, the oldest first and never one a tile still shows. Nothing is written to disk, and it all goes with the thread.
 */
import { t } from "@lingui/core/macro";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";

import type { BodyState } from "@/features/chat/attachments/body-store";
import { type PictureSource, TRANSCRIPT_ID } from "@/features/chat/attachments/picture-source";
import { dataAddress } from "@/features/feed/media-store";

import { fetchFile, isPicture, mimeOf } from "./files";
import { pictureOfId } from "./model";
import type { FilePart } from "./source";

/** Pictures on their way at once, in one thread. */
export const IN_FLIGHT = 2;
/** Decoded pictures held, in one thread. */
export const KEEP = 40;
/** The waits before each automatic ask again of a picture that failed, in ms: three tries at most for a picture in one open thread, never an endless loop. */
export const AUTO_MS: readonly number[] = [4_000, 12_000, 30_000];
/** The failures that may pass by themselves: the Mac's pace (`rate_limited`, `budget`), the link (`offline`, `no_answer`) and a part that did not come whole (`failed`). */
const AGAIN_CODES: ReadonlySet<string> = new Set(["rate_limited", "budget", "failed", "no_answer", "offline"]);

const LOADING: BodyState = { status: "loading" };
const GONE: BodyState = { status: "gone" };
const FAILED: BodyState = { status: "failed" };
const NO_PREVIEW: BodyState = { status: "unavailable" };
const outside = (): BodyState => ({ status: "unavailable", words: t`Not in a shared folder` });
const tooBig = (): BodyState => ({ status: "unavailable", words: t`Too big to show here` });
const oldMac = (): BodyState => ({ status: "unavailable", words: t`Update Sylo on your Mac to see this picture` });

/**
 * What the Mac's answer to a picture means for its tile (device-host spec: `code_session_picture`, client protocol: `remote_picture`): gone for good, unable to show
 * (and why, where it helps), or a failure that may pass, which the person can try again.
 */
export function stateOfCode(code: string): BodyState {
  switch (code) {
    case "not_found":
      return GONE;
    case "outside_folders":
      return outside();
    case "not_previewable":
    case "not_allowed":
      return NO_PREVIEW;
    case "too_large":
      return tooBig();
    case "unsupported":
      return oldMac();
    default:
      // failed, budget, rate_limited, offline, no_answer and anything not named: it may pass
      return FAILED;
  }
}

export interface PictureStore extends PictureSource {
  /** Lets go of everything held and stops what is on its way (the thread closed, or its source changed). The store can be asked again after. */
  dispose(): void;
}

export interface PicturesOptions {
  readonly hostId: string;
  /** The session the thread reads; none for a run, whose lines the Mac cannot give a picture of (client protocol, `remote_picture`: a session only). */
  readonly session: string | undefined;
  /** The session a run carries on: its earlier conversation's pictures are of that session, not of the run. */
  readonly resumes?: string | undefined;
  /** Part `part` of picture `n` of transcript line `line` of `session` (the source's `picture`). */
  readonly picture: (hostId: string, session: string, line: number, n: number, part: number) => Promise<FilePart>;
}

export function createPictures(options: PicturesOptions): PictureStore {
  const states = new Map<string, BodyState>();
  const listeners = new Set<() => void>();
  const pinned = new Map<string, number>();
  const queue: string[] = [];
  const running = new Set<string>();
  /** What each key asks the Mac for. */
  const targets = new Map<string, { readonly session: string; readonly line: number; readonly n: number }>();
  /** The decoded pictures held, oldest first. */
  const used: string[] = [];
  /** Counts the times everything was let go: a fetch that began before the last one ends unheard. */
  let epoch = 0;
  /** How many times each picture was asked again by itself, and the wait that is running before the next. */
  const autoTries = new Map<string, number>();
  const waits = new Map<string, ReturnType<typeof setTimeout>>();

  const keyOf = (ref: AttachmentRef): string | undefined => {
    if (!ref.id.startsWith(TRANSCRIPT_ID)) return undefined;
    const named = pictureOfId(ref.id);
    if (named === undefined) return undefined;
    const session = named.earlier ? options.resumes : options.session;
    if (session === undefined) return undefined;
    const key = `${options.hostId}/${session}/${named.line}/${named.n}`;
    targets.set(key, { session, line: named.line, n: named.n });
    return key;
  };

  const set = (key: string, state: BodyState | undefined): void => {
    if (state === undefined) states.delete(key);
    else states.set(key, state);
    for (const l of [...listeners]) l();
  };

  const touch = (key: string): void => {
    const at = used.indexOf(key);
    if (at >= 0) used.splice(at, 1);
    used.push(key);
  };

  const evict = (): void => {
    for (const key of [...used]) {
      if (used.length <= KEEP) return;
      if (pinned.has(key)) continue;
      used.splice(used.indexOf(key), 1);
      set(key, undefined);
    }
  };

  async function fetchOne(key: string): Promise<void> {
    const mine = epoch;
    const target = targets.get(key);
    let state: BodyState;
    let again = false;
    if (target === undefined) state = NO_PREVIEW;
    else {
      try {
        const got = await fetchFile((part) => options.picture(options.hostId, target.session, target.line, target.n, part), { aborted: () => epoch !== mine });
        if (epoch !== mine) return;
        if (!got.ok) {
          state = got.code === "aborted" ? FAILED : stateOfCode(got.code);
          again = AGAIN_CODES.has(got.code);
        } else if (!isPicture(got.name)) state = NO_PREVIEW;
        else state = { status: "ready", uri: dataAddress(mimeOf(got.name), encodeBase64url(got.bytes)) };
      } catch {
        state = FAILED;
        again = true;
      }
    }
    if (epoch !== mine) return;
    running.delete(key);
    const tried = autoTries.get(key) ?? 0;
    if (again && tried < AUTO_MS.length) {
      // a failure that may pass: the tile keeps loading, and the picture is asked again after the wait (the Mac's budget refills a picture a second)
      autoTries.set(key, tried + 1);
      set(key, LOADING);
      waits.set(
        key,
        setTimeout(() => {
          waits.delete(key);
          if (epoch !== mine) return;
          // a tile that left meanwhile asks when it is shown next
          if (pinned.has(key)) ask(key);
          else set(key, undefined);
        }, AUTO_MS[tried]),
      );
      pump();
      return;
    }
    set(key, state);
    if (state.status === "ready") {
      touch(key);
      evict();
    }
    pump();
  }

  function pump(): void {
    while (running.size < IN_FLIGHT) {
      const key = queue.shift();
      if (key === undefined) return;
      // a picture whose tile has left again before its turn is not asked for: it is asked when a tile shows it next
      if (!pinned.has(key)) {
        if (states.get(key)?.status === "loading") set(key, undefined);
        continue;
      }
      running.add(key);
      void fetchOne(key);
    }
  }

  const ask = (key: string, front = false): void => {
    set(key, LOADING);
    if (front) queue.unshift(key);
    else queue.push(key);
    pump();
  };

  return {
    view: (ref) => {
      const key = keyOf(ref);
      return key === undefined ? NO_PREVIEW : (states.get(key) ?? LOADING);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    want: (ref) => {
      const key = keyOf(ref);
      if (key === undefined) return () => {};
      pinned.set(key, (pinned.get(key) ?? 0) + 1);
      const held = states.get(key);
      if (held === undefined) ask(key);
      else if (held.status === "ready") touch(key);
      else if (held.status === "loading" && !running.has(key) && !queue.includes(key) && !waits.has(key)) ask(key);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (pinned.get(key) ?? 1) - 1;
        if (left <= 0) {
          pinned.delete(key);
          // a held picture past the limit goes now that nothing shows it
          evict();
        } else pinned.set(key, left);
      };
    },
    retry: (ref) => {
      const key = keyOf(ref);
      if (key === undefined || states.get(key)?.status !== "failed") return;
      ask(key, true);
    },
    dispose: () => {
      epoch += 1;
      for (const wait of waits.values()) clearTimeout(wait);
      waits.clear();
      autoTries.clear();
      states.clear();
      queue.length = 0;
      running.clear();
      pinned.clear();
      used.length = 0;
    },
  };
}
