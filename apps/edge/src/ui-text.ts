// UI blocks for connections that can't draw them (client protocol, rule 275). From 1.22 a reply may hold a `sylo-ui` block, fenced in its text
// (rules 265 to 276); an app of an older minor would show it as a box of code. So a connection of minor 21 or less gets each block as its
// plain text instead, wherever your Sylo's words reach it: in the `message` frame that commits a reply, in the replay of the sync, in the delta
// a sync streams again, and in the deltas that stream a reply live. A connection of minor 22 or more gets the text as committed,
// but for a block that names a component newer than its minor (the cards of 1.24) or one that needs a capability it did not say (`Map` needs
// `ui_map`), which a committed `message`, the sync's replay and the deltas write as its plain text: until a block is closed such a connection is
// sent none of it, since a block that holds a `Map` is known only by the line that names it.
//
// Deltas append to what came before (rule 22), so an older connection can't be sent a block line by line and then told to take it back. What
// it is sent of a message is always the start of the message's plain text as far as it can be known: text up to a block that is still open
// is sent, the block is held back until its closing fence arrives and is then sent as its plain text, and a last line that may yet turn
// out to open a fence waits for its line break. Each delta is the difference between that text after it and before it. The committed
// `message` replaces whatever the deltas built in any case, so a delta that can't be sent this way is left out, never sent wrong.
//
// A block is the person's content (rule 276): nothing here logs a word of one.
import type { Speech } from "@sylo/protocol/client/caps";
import { type DeltaFrame, MAX_TEXT, type ServerFrame, UI_BLOCKS_MINOR } from "@sylo/protocol/client/frames";
import { findUiBlocks, readsEveryBlock, UI_BLOCK_CAPS, uiTextFor } from "@sylo/protocol/client/ui";

/** At most this many messages streamed at once are remembered: a turn's and a few runs'. One never committed is forgotten in time. */
const STREAMS_KEPT = 16;

/** What a connection of `speech` is sent of a message still being written is held to its blocks as written: its minor takes blocks (22) and it speaks every capability a component needs. */
const streamsBlocks = (speech: Speech): boolean => speech.minor >= UI_BLOCKS_MINOR && UI_BLOCK_CAPS.every((cap) => speech.caps.has(cap));

/** What of a connection's speech decides how it reads a block: its minor and which block capabilities it speaks. */
const viewKey = (speech: Speech): string => `${speech.minor}:${UI_BLOCK_CAPS.map((cap) => (speech.caps.has(cap) ? 1 : 0)).join("")}`;
/** A line that starts with a backtick or an angle bracket, which its next characters may make a fence or a block's opening tag. */
const MAY_BE_FENCE = /^\s*[`<]/;

/**
 * A `message` as long as a frame carries, cut at the end with `…` where it is longer: a message committed before the loop kept its blocks within
 * a frame, or one a block's plain text swells past it, would be refused by the codec on every send of it, and with it the sync it is in.
 * A frame of another type, or of no such text, is the frame itself.
 */
function withinFrame(frame: ServerFrame, clamped: (() => void) | undefined): ServerFrame {
  if (frame.type !== "message" || frame.text.length <= MAX_TEXT) {
    return frame;
  }
  clamped?.();
  const points = [...frame.text];
  let text = "";
  for (const point of points) {
    if (text.length + point.length > MAX_TEXT - 1) {
      break;
    }
    text += point;
  }
  return { ...frame, text: `${text}…` };
}

/** What a connection is shown where a message could not be sent: plain words, with no word of the message. */
export const UNSHOWN_MESSAGE = "This message couldn't be shown.";

/**
 * A stand-in for a `message` the codec refuses, in the same place in the thread: its ids and time, and `UNSHOWN_MESSAGE` for its words, so
 * the thread shows a line where a message was instead of a hole. Undefined for a frame of another type, and for a person's own message: the
 * server does not put words in their bubble (their messages are checked when they arrive), so that frame is left out.
 */
export function unshownFor(frame: ServerFrame): ServerFrame | undefined {
  if (frame.type !== "message" || frame.from !== "sylo") {
    return undefined;
  }
  const thread = frame.thread === undefined ? {} : { thread: frame.thread };
  return {
    type: "message",
    seq: frame.seq,
    at: frame.at,
    text: UNSHOWN_MESSAGE,
    from: "sylo",
    messageId: frame.messageId,
    ...thread,
    ...(frame.runId === undefined ? {} : { runId: frame.runId }),
  };
}

/**
 * A server frame as a connection that speaks `speech` reads its text: below 22, a `message` of your Sylo's with every block as its plain text, and
 * for a connection that reads no component newer than its minor or without a capability, one with each block that names such a component as its plain text.
 * A message past what a frame carries is cut to it (`clamped` says so), whatever the minor.
 */
export function uiFrameFor(frame: ServerFrame, speech: Speech, clamped?: () => void): ServerFrame {
  if (readsEveryBlock(speech) || frame.type !== "message" || frame.from !== "sylo") {
    return withinFrame(frame, clamped);
  }
  const text = uiTextFor(frame.text, speech);
  return withinFrame(text === frame.text ? frame : { ...frame, text }, clamped);
}

/**
 * What of a message streamed so far, `text`, a connection that does not stream blocks as written (`streamsBlocks`) can be sent: the text before a block still open,
 * every closed block as its plain text where the connection can't read it (all of them below 22), and no last line that may still open a fence. The line breaks it ends with wait for what follows them, since a
 * block's plain text stands as a paragraph and takes the breaks before it as its own.
 */
export function uiShownSoFar(text: string, speech: Speech): string {
  // no backtick and no angle bracket means no fence and no tag, so no block: the words as they are
  if (!text.includes("`") && !text.includes("<")) {
    return text.replace(TRAILING_BREAKS, "");
  }
  const lastBreak = text.lastIndexOf("\n");
  let whole = MAY_BE_FENCE.test(text.slice(lastBreak + 1)) ? text.slice(0, lastBreak + 1) : text;
  const last = findUiBlocks(whole).at(-1);
  if (last?.open === true) {
    whole = whole.slice(0, last.start);
  }
  return uiTextFor(whole, speech).replace(TRAILING_BREAKS, "");
}

const TRAILING_BREAKS = /\n+$/;

/**
 * The text of the delta a connection of `minor` is sent when a message's streamed text grows from `before` to `after`: the growth itself
 * from minor 22 on, and below it the growth of what can be shown (`uiShownSoFar`). Undefined when it is sent nothing this time: nothing
 * new can be shown yet, or what can be shown no longer starts with what was, which the committed message then puts right.
 */
export function uiDeltaText(before: string, after: string, speech: Speech, shownBefore?: string): string | undefined {
  if (streamsBlocks(speech)) {
    const grown = after.slice(before.length);
    return grown === "" ? undefined : grown;
  }
  // `shownBefore` is what `uiShownSoFar` gave for `before`, when the caller kept it from the delta before: read once, not again
  return shownGrowth(shownBefore ?? uiShownSoFar(before, speech), uiShownSoFar(after, speech));
}

/** What a connection is sent when what it can be shown goes from `was` to `now`: the growth, or none when it is no growth, or past a frame. */
function shownGrowth(was: string, now: string): string | undefined {
  // Past what a message carries, it is sent no more of it: the committed message is, and replaces what the deltas built.
  return now.length > was.length && now.length <= MAX_TEXT && now.startsWith(was) ? now.slice(was.length) : undefined;
}

/** A `delta` with `text`, or none: the frame itself when its text is unchanged. */
function deltaWith(frame: DeltaFrame, text: string | undefined): DeltaFrame | undefined {
  if (text === undefined) {
    return undefined;
  }
  return text === frame.text ? frame : { ...frame, text };
}

/**
 * The sync's frames (rule 39) as a connection of `minor` reads them: each replayed `message` of your Sylo's with its blocks as their plain
 * text below 22, and the `delta` of a message being streamed, which holds its text so far, as much of it as can be shown, or left out.
 */
export function uiSyncFor(frames: readonly ServerFrame[], speech: Speech, clamped?: () => void): ServerFrame[] {
  if (readsEveryBlock(speech)) {
    return frames.map((frame) => withinFrame(frame, clamped));
  }
  return frames.flatMap((frame): ServerFrame[] => {
    if (frame.type !== "delta") {
      return [uiFrameFor(frame, speech, clamped)];
    }
    const delta = deltaWith(frame, uiDeltaText("", frame.text, speech));
    return delta === undefined ? [] : [delta];
  });
}

/**
 * The messages your Sylo is streaming, as the server fans their frames out: what each has streamed so far, so a delta can be sent to an older
 * connection as the growth of what it can be shown. A message's `message` frame ends it.
 */
export class UiStreams {
  readonly #streamed = new Map<string, Streamed>();
  readonly #clamped: (() => void) | undefined;

  /** `clamped` hears of each message cut to what a frame carries as it fans out. */
  constructor(clamped?: () => void) {
    this.#clamped = clamped;
  }

  /** Takes a frame as it fans out; gives how a connection of a minor reads it, or undefined when that connection is sent nothing of it. */
  fanOut(frame: ServerFrame): (speech: Speech) => ServerFrame | undefined {
    if (frame.type === "delta" && frame.replace === true) {
      // A reply taken back (capability `delta_replace`, so a connection of the newest minor): what was built is forgotten; an empty one is sent as it is, which no append is.
      this.#streamed.delete(frame.messageId);
      if (frame.text === "") {
        return () => frame;
      }
    }
    if (frame.type === "delta") {
      const kept = this.#streamed.get(frame.messageId);
      const before = kept?.text ?? "";
      const after = before + frame.text;
      const words = (kept === undefined || kept.words !== undefined) && !FENCE_CHARS.test(frame.text);
      const entry: Streamed = { text: after, shown: new Map<string, string>(), ...(words ? { words: breaksAfter(kept?.words ?? 0, frame.text) } : {}) };
      this.#keep(frame.messageId, entry);
      return (speech) => {
        if (streamsBlocks(speech)) {
          return deltaWith(frame, frame.text === "" ? undefined : frame.text);
        }
        if (entry.words !== undefined) {
          // words with no fence or tag so far: nothing of them is held back but the line breaks they end with, so what a delta adds is itself
          return deltaWith(frame, wordsGrowth(kept?.words ?? 0, frame.text, after.length - entry.words));
        }
        // each delta reads the text after it once, however many connections of the minor it is sent to: it is the text before it for the next
        const key = viewKey(speech);
        const now = entry.shown.get(key) ?? uiShownSoFar(after, speech);
        entry.shown.set(key, now);
        return deltaWith(frame, shownGrowth(kept?.shown.get(key) ?? uiShownSoFar(before, speech), now));
      };
    }
    if (frame.type === "message" && frame.from === "sylo") {
      this.#streamed.delete(frame.messageId);
    }
    return (speech) => uiFrameFor(frame, speech, this.#clamped);
  }

  #keep(messageId: string, entry: Streamed): void {
    this.#streamed.delete(messageId);
    this.#streamed.set(messageId, entry);
    for (const oldest of this.#streamed.keys()) {
      if (this.#streamed.size <= STREAMS_KEPT) {
        break;
      }
      this.#streamed.delete(oldest);
    }
  }
}

/** A message being streamed, as `UiStreams` keeps it. */
interface Streamed {
  readonly text: string;
  /** What each kind of connection that reads blocks short of as written was last shown of it (what `uiShownSoFar` gave for `text`, by `viewKey`), so a delta reads the text before it once. */
  readonly shown: Map<string, string>;
  /** Set while the message is only words, with no backtick or angle bracket in it: how many line breaks it ends with. */
  readonly words?: number;
}

const FENCE_CHARS = /[`<]/;

/** How many line breaks a message of only words ends with, after `delta` follows one that ended with `breaks`. */
function breaksAfter(breaks: number, delta: string): number {
  const kept = delta.replace(/\n+$/, "").length;
  return kept === 0 ? breaks + delta.length : delta.length - kept;
}

/**
 * What a connection of 21 is sent when `delta` follows words that ended with `breaks` line breaks: the breaks the words held back, then the
 * delta less the breaks it ends with, which wait for what follows them. Nothing past a frame (`length`, what is shown so far), nothing when
 * the delta is only breaks.
 */
function wordsGrowth(breaks: number, delta: string, length: number): string | undefined {
  const text = delta.replace(/\n+$/, "");
  return text === "" || length > MAX_TEXT ? undefined : `${"\n".repeat(breaks)}${text}`;
}
