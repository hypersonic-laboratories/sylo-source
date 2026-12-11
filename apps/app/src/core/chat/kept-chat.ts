/**
 * The chat this device keeps for its next launch (core/cache): the newest messages of the main thread and of each side thread, their reactions,
 * and the side threads' titles, pins and archives. A launch shows them at once, before the connection opens, and its `hello` asks only for what
 * is newer (client protocol, rule 38). Your Sylo's sync then brings what changed, the same way it does after any reconnect: a newer message
 * lands after them, an erasure or a deletion takes its messages, a gap (more came than the sync replays, rule 40) or a reset (rule 41) puts the
 * replay in their place.
 */
import { rereadOwn } from "@sylo/protocol/client/codec";
import { type MessageFrame, PROTOCOL_MINOR, type ServerFrame, type ThreadFrame } from "@sylo/protocol/client/frames";
import type { ChatEvent } from "@sylo/protocol/client/session";

export const CHAT_SLOT = "chat";
/** How many of the main thread's newest messages are kept: more than a screen, so the first paint has rows above it to scroll into. */
export const KEEP_MAIN = 60;
/** How many of each side thread's newest messages are kept, and fewer when that makes the chat too large to keep. */
export const KEEP_SIDE = [20, 6] as const;
/** The JSON size past which the side threads keep fewer (the cache refuses a slot over 1 MB once sealed). */
export const KEEP_BYTES = 900_000;
export const KEPT_VERSION = 2;
/**
 * The JSON size of what is open that a kept chat holds (`KeptChat.open`): a third of `KEEP_BYTES`. A person can have a dozen approval cards of
 * long emails open, and what is open must never cost the chat its words: past this the oldest open items are left out first (`fitOpen`).
 */
export const OPEN_BYTES = 300_000;

export interface KeptChat {
  readonly v: typeof KEPT_VERSION;
  /**
   * The protocol minor of the app that kept it. An app of a newer one (an update) shows what it still reads and replays the rest
   * (`readableKept`): starting bare after each update left the chat empty until a sync came, and with no connection, for good.
   */
  readonly minor: number;
  readonly frames: readonly MessageFrame[];
  readonly reactions: readonly (readonly [number, string])[];
  readonly syloReactions: readonly (readonly [number, string])[];
  readonly threads: readonly ThreadFrame[];
  /** The highest seq the chat had heard: the `afterSeq` of the next launch's first `hello`. */
  readonly lastSeq: number;
  /**
   * What was open, as your Sylo last told it (the session's `keepableOpen`): the runs and the request cards on them, drawn with the messages on a
   * launch with no connection, until the first sync names again what is still open. Absent in a chat an earlier app kept.
   */
  readonly open?: readonly unknown[];
  /** When a connection last spoke for `open` (ms): a run or a choice card is not drawn from it a day on (the session's `OPEN_KEEP_MS`). Absent: unknown. */
  readonly openAt?: number;
}

/** The bytes `value` adds to a JSON array it is an element of: its own, and the comma. */
const elementBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength + 1;

/**
 * `open` (the session's `keepableOpen`: the computers first, then the rest oldest first, a run's start followed by its update) cut to `budget` bytes of
 * JSON. With any room at all the computers stay: a short list, and what tells a task in the person's own Chrome from the cloud's. Of the rest the newest stay and the
 * oldest go, a run with its update or not at all.
 */
export function fitOpen(open: readonly ServerFrame[], budget: number): ServerFrame[] {
  // no room for open items is no open items: the computers list is one of them
  if (budget <= 0) {
    return [];
  }
  const hosts = open.filter((frame) => frame.type === "hosts");
  const units: ServerFrame[][] = [];
  for (const frame of open) {
    const last = units[units.length - 1];
    if (frame.type === "hosts") {
      continue;
    }
    if (frame.type === "run_update" && last?.[0]?.type === "run_start" && Reflect.get(last[0], "runId") === frame.runId) {
      last.push(frame);
    } else {
      units.push([frame]);
    }
  }
  // a JSON array of n elements is 2 bytes of brackets and n - 1 commas around them
  let left = budget - 1 - hosts.reduce((total, frame) => total + elementBytes(frame), 0);
  const kept: ServerFrame[][] = [];
  for (const unit of units.reverse()) {
    const size = unit.reduce((total, frame) => total + elementBytes(frame), 0);
    if (size <= left) {
      left -= size;
      kept.push(unit);
    }
  }
  return [...hosts, ...kept.reverse().flat()];
}

const isPair = (value: unknown): value is readonly [number, string] =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "string";
/**
 * `value` as this app's codec reads a frame of `type` off the wire, or undefined: a frame kept by an app that drew frames otherwise isn't one.
 * What is drawn is the decoded frame, never the value read back, so nothing the codec doesn't know rides through.
 */
const asWire = <T extends MessageFrame | ThreadFrame>(value: unknown, type: T["type"]): T | undefined => {
  if (typeof value !== "object" || value === null || Reflect.get(value, "type") !== type) {
    return undefined;
  }
  try {
    const decoded = rereadOwn(value as ServerFrame);
    return decoded.ok && decoded.frame.type === type ? (decoded.frame as T) : undefined;
  } catch {
    return undefined;
  }
};
const asFrame = (value: unknown): MessageFrame | undefined => asWire<MessageFrame>(value, "message");
const asThread = (value: unknown): ThreadFrame | undefined => asWire<ThreadFrame>(value, "thread");
const isFrame = (value: unknown): value is MessageFrame => asFrame(value) !== undefined;
const isThread = (value: unknown): value is ThreadFrame => asThread(value) !== undefined;
const decodedAll = <T>(values: readonly unknown[], as: (value: unknown) => T | undefined): T[] =>
  values.flatMap((value) => {
    const frame = as(value);
    return frame === undefined ? [] : [frame];
  });

/** Whether a value read back is a kept chat of this version: this device sealed it, so a shallow check of its shape is enough. */
export function isKeptChat(value: unknown): value is KeptChat {
  if (typeof value !== "object" || value === null || Reflect.get(value, "v") !== KEPT_VERSION) {
    return false;
  }
  const { minor, frames, reactions, syloReactions, threads, lastSeq, open, openAt } = value as Record<string, unknown>;
  return (
    minor === PROTOCOL_MINOR &&
    (open === undefined || Array.isArray(open)) &&
    (openAt === undefined || typeof openAt === "number") &&
    Array.isArray(frames) &&
    frames.every(isFrame) &&
    Array.isArray(reactions) &&
    reactions.every(isPair) &&
    Array.isArray(syloReactions) &&
    syloReactions.every(isPair) &&
    Array.isArray(threads) &&
    threads.every(isThread) &&
    typeof lastSeq === "number" &&
    Number.isSafeInteger(lastSeq) &&
    lastSeq >= 0
  );
}

/**
 * A kept chat as this app can show it, or undefined. One this app's own minor kept is read as `isKeptChat` reads it. One an older app kept (an
 * update came since) keeps only the frames and threads this app's codec reads: the chat shows them at once and asks for the whole replay, so
 * fresh copies take their place (`isCurrentKept`). One a newer app kept (an update rolled back) is not read.
 */
export function readableKept(value: unknown): KeptChat | undefined {
  if (typeof value !== "object" || value === null || Reflect.get(value, "v") !== KEPT_VERSION) {
    return undefined;
  }
  const { minor, frames, reactions, syloReactions, threads, lastSeq, open, openAt } = value as Record<string, unknown>;
  if (typeof minor !== "number" || !Number.isSafeInteger(minor) || minor < 0 || minor > PROTOCOL_MINOR) {
    return undefined;
  }
  // this app's own copy is read whole or not at all; an older app's keeps what this app still reads
  if (minor === PROTOCOL_MINOR && !isKeptChat(value)) {
    return undefined;
  }
  if (!Array.isArray(frames) || !Array.isArray(reactions) || !Array.isArray(syloReactions) || !Array.isArray(threads)) {
    return undefined;
  }
  if (typeof lastSeq !== "number" || !Number.isSafeInteger(lastSeq) || lastSeq < 0) {
    return undefined;
  }
  return {
    v: KEPT_VERSION,
    minor,
    frames: decodedAll(frames, asFrame),
    reactions: reactions.filter(isPair),
    syloReactions: syloReactions.filter(isPair),
    threads: decodedAll(threads, asThread),
    lastSeq,
    // read frame by frame by the session as it takes them back (`restoreOpen`): one this app can't read is left out there
    ...(Array.isArray(open) ? { open } : {}),
    ...(Array.isArray(open) && typeof openAt === "number" && Number.isFinite(openAt) ? { openAt } : {}),
  };
}

/** The highest seq a kept chat holds: its `lastSeq`, or its newest row when a launch that never synced kept rows it couldn't vouch for. */
export function keptTop(kept: KeptChat): number {
  return kept.frames.reduce((top, frame) => Math.max(top, frame.seq), kept.lastSeq);
}

/**
 * Whether the next `hello` may ask only for what is newer than `kept`: this app's minor kept it, and its `lastSeq` covers every row in it. An
 * older app's copy, or one a launch kept after showing such a copy and never syncing (its `lastSeq` 0 under its rows), asks for the whole
 * replay, so fresh copies take the place of its rows.
 */
export function isCurrentKept(kept: KeptChat): boolean {
  return kept.minor === PROTOCOL_MINOR && kept.lastSeq >= keptTop(kept);
}

/** What the kept chat says, as the session's events: the side threads first, then the messages in seq order, then the reactions on them. */
export function keptEvents(kept: KeptChat): ChatEvent[] {
  return [
    ...kept.threads.map((thread): ChatEvent => ({ kind: "thread", thread })),
    ...kept.frames.map((message): ChatEvent => ({ kind: "message", message })),
    ...kept.reactions.map(([seq, emoji]): ChatEvent => ({ kind: "reaction", reaction: { type: "reaction", seq, at: 0, emoji } })),
    ...kept.syloReactions.map(([seq, emoji]): ChatEvent => ({ kind: "sylo_reaction", reaction: { type: "reaction", seq, at: 0, emoji, from: "sylo" } })),
  ];
}
