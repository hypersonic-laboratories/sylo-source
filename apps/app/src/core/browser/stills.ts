// The page stills of closed browser tasks (the client protocol, rules 890 to 892), as the app takes them: the last page of a task at near full size,
// for the closed live view, with the host it was taken on. The server seals each under the person's keys; this device opens it, makes a data address,
// and holds it in memory for as long as the chat is linked. Never written to the device's storage, a log or anywhere else, and never sent on.
//
//   requestStill(runId);                          // a screen shows a closed task: it asks for the best page still, once per connection
//   linkStills(chat, device, sink)                // session/SessionBridge: sends the asks, opens what comes
//
// An ask is sent once per connection per task, unless the answer is already held; a repeat while one is out is ignored; one with no answer is sent
// again after the connection reopens. Nothing is sent to a server below minor 95 (`takesStills`): the screen keeps the small still it has.

import { MAX_STILL_HEIGHT, MAX_STILL_PICTURE_BYTES, MAX_STILL_WIDTH, STILLS_PER_MINUTE, stillContext, unpackStill } from "@sylo/protocol/client/thumbs";

import type { StillEvent, StillNoneEvent } from "../chat/store.ts";
import { type JpegLimit, jpegAddress, lazyOpener, THUMB_SCOPE, type ThumbOpener } from "./thumbs.ts";

/** The asks a minute that are sent, short of the server's `STILLS_PER_MINUTE` so a screen of rows never has one answered "none" for being asked too often. */
const ASKS_PER_MINUTE = STILLS_PER_MINUTE - 6;

/** What a page still's picture may be (rule 891). */
const STILL_LIMIT: JpegLimit = { bytes: MAX_STILL_PICTURE_BYTES, w: MAX_STILL_WIDTH, h: MAX_STILL_HEIGHT };

/** What the page stills need of the chat. */
export interface StillChat {
  /** Whether the connection answers a page still now: open, and of minor 95 or more. */
  readonly takesStills: boolean;
  getStill(runId: string): void;
  onStill(listener: (event: StillEvent | StillNoneEvent) => void): () => void;
  /** Hears the chat change (a connection opening or closing among it). */
  subscribe(listener: () => void): () => void;
}

/** Where an opened page still goes (features/sylo/taskStills.ts). */
export interface StillSink {
  /** Whether an answer (a still, or that there is none) is held for a task. */
  has(runId: string): boolean;
  /** Whether the answer held for a task is the page at near full size, not the small picture or that there is none. */
  holdsFull(runId: string): boolean;
  /** The time of the still held for a task, if one is. */
  heldAt(runId: string): number | undefined;
  set(runId: string, still: { readonly uri: string; readonly host: string; readonly at: number; readonly w: number; readonly h: number }): void;
  /** Holds that a task has no still (and ends the wait for one). */
  setNone(runId: string): void;
  /** Says an ask for the task went out now. */
  asked(runId: string): void;
}

/** What a sealed page still holds, opened: its picture's address and the host it was taken on; undefined when the core refuses it or it isn't within the limits. */
export function openStill(keys: ThumbOpener, event: StillEvent): { readonly uri: string; readonly host: string } | undefined {
  try {
    const bytes = keys.openRecord(THUMB_SCOPE, stillContext(event.runId, event.at), event.sealed);
    const packed = bytes === undefined ? undefined : unpackStill(bytes);
    if (packed === undefined) {
      return undefined;
    }
    const uri = jpegAddress(packed.picture, { w: event.w, h: event.h }, STILL_LIMIT);
    return uri === undefined ? undefined : { uri, host: packed.host };
  } catch {
    return undefined;
  }
}

// ---- how fast asks go

/** The clock the asks are paced by: now, and a timer. */
interface AskClock {
  readonly now: () => number;
  readonly later: (ms: number, run: () => void) => () => void;
}

/** The minute's allowance of asks: `take` says whether one may go now (and counts it), `wait` how long until room comes back. */
function askPacer(clock: AskClock): { take(first: boolean): boolean; wait(): number } {
  const sent: number[] = [];
  const drop = (now: number) => {
    while (sent.length > 0 && now - (sent[0] ?? now) >= 60_000) {
      sent.shift();
    }
  };
  return {
    take: (first) => {
      const now = clock.now();
      drop(now);
      // the asks a minute between the list's allowance and the server's are for the screen the person is looking at (a closed view), never a list's rows
      if (sent.length >= (first ? STILLS_PER_MINUTE - 1 : ASKS_PER_MINUTE)) {
        return false;
      }
      sent.push(now);
      return true;
    },
    wait: () => Math.max(250, 60_000 - (clock.now() - (sent[0] ?? clock.now())) + 50),
  };
}

// ---- who wants a still

const wanted = new Set<string>();
/** The tasks a screen the person is looking at waits on: asked first by the minute's spare allowance. */
const urgent = new Set<string>();
/** The tasks whose screen shows the page whole: asked for although an answer is held, unless that answer is the page at near full size. */
const whole = new Set<string>();
/** The tasks whose screen asks again, the ask before having come to nothing: sent although one is out. */
const again = new Set<string>();
let current: (() => void) | undefined;

/**
 * Asks for the best page still of a closed task: once per connection while the answer is not held, and again after a connection reopens if no answer
 * came. A repeat while the ask is out is ignored. Nothing is sent where the connection can't answer (the screen keeps its small still).
 * `whole`: the screen draws the page itself, so a held answer that is not the page at near full size (none, or the small picture an ask made while the
 * task worked got) is no answer; `again`: the ask before this one came to nothing, so it is sent although it is out.
 */
export function requestStill(runId: string, options: { readonly urgent?: boolean; readonly whole?: boolean; readonly again?: boolean } = {}): void {
  wanted.add(runId);
  if (options.urgent === true) {
    urgent.add(runId);
  }
  if (options.whole === true) {
    whole.add(runId);
  }
  if (options.again === true) {
    again.add(runId);
  }
  current?.();
}

/** Forgets every task a screen asked for: with the chat they belonged to (SessionBridge). */
export function forgetStills(): void {
  wanted.clear();
  urgent.clear();
  whole.clear();
  again.clear();
}

/**
 * Links the chat's page stills: sends the asks `requestStill` makes (each at most once per connection), opens each answer with `device`'s keys and
 * sets it in `sink`; an answer that can't be opened ends the wait as "none" does. Content-free: nothing here logs a still, a task or a site. Returns
 * the way to stop.
 */
export function linkStills(
  chat: StillChat,
  device: () => Promise<ThumbOpener | undefined>,
  sink: StillSink,
  clock: AskClock = {
    now: () => Date.now(),
    later: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  },
): () => void {
  let live = true;
  const pace = askPacer(clock);
  let stopWait: (() => void) | undefined;
  const keys = lazyOpener(device);
  // the asks this connection has sent and has no answer to
  const out = new Set<string>();
  let open = false;
  // past the minute's allowance an ask waits, so the server never answers a row's with "none" for being asked too often
  const ask = (runId: string): boolean => {
    if (!pace.take(urgent.has(runId))) {
      return false;
    }
    out.add(runId);
    sink.asked(runId);
    chat.getStill(runId);
    return true;
  };
  // true when the ask had to wait for the minute's allowance
  const visit = (runId: string, takes: boolean): boolean => {
    if (sink.has(runId) && !(whole.has(runId) && !sink.holdsFull(runId))) {
      wanted.delete(runId);
      urgent.delete(runId);
      whole.delete(runId);
      again.delete(runId);
      out.delete(runId);
      return false;
    }
    if (takes && again.delete(runId)) {
      out.delete(runId);
    }
    return takes && !out.has(runId) && !ask(runId);
  };
  const flush = () => {
    if (!live) {
      return;
    }
    const takes = chat.takesStills;
    // a connection that closed took its asks with it: the next one asks again
    if (open && !takes) {
      out.clear();
    }
    open = takes;
    let held = false;
    for (const runId of [...wanted]) {
      held = visit(runId, takes) || held;
    }
    if (held && stopWait === undefined) {
      stopWait = clock.later(pace.wait(), () => {
        stopWait = undefined;
        flush();
      });
    }
  };
  const settled = (runId: string) => {
    wanted.delete(runId);
    urgent.delete(runId);
    whole.delete(runId);
    again.delete(runId);
    out.delete(runId);
  };
  const stopChat = chat.subscribe(flush);
  const stopStills = chat.onStill((event) => {
    if (event.kind === "still_none") {
      settled(event.runId);
      sink.setNone(event.runId);
      return;
    }
    const held = sink.heldAt(event.runId);
    if (held !== undefined && held >= event.at) {
      settled(event.runId);
      return;
    }
    void keys().then((found) => {
      if (!live) {
        return;
      }
      settled(event.runId);
      const still = found === undefined ? undefined : openStill(found, event);
      if (still === undefined) {
        sink.setNone(event.runId);
      } else {
        sink.set(event.runId, { ...still, at: event.at, w: event.w, h: event.h });
      }
    });
  });
  current = flush;
  flush();
  return () => {
    live = false;
    stopWait?.();
    if (current === flush) {
      current = undefined;
    }
    out.clear();
    stopChat();
    stopStills();
  };
}
