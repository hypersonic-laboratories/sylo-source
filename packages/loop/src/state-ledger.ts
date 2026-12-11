// The state block of each turn, kept with the turn so a later turn replays it where it stood. A turn's request reads
// `[history, the person's message, the state block, the turn's own work, its reply]`, and a provider's cache holds that. The next turn's history has the
// person's message and the reply but not the block between them, so the cache would break at the block: the whole of the previous turn's work after it
// (the largest part of a browser-heavy conversation, once a mode replays its work) read again at full price. The block is what the model was told then,
// verbatim, so it is kept as it was sent and put back after the message it followed, as Claude Code keeps its system reminders in the conversation.
// Content: the text is the state block (the clock, the tasks going, Lately, the devices online), so it lives in the sealed checkpoint store.
import type { Message } from "@earendil-works/pi-ai";
import type { MemoryMarker } from "./general-memory.ts";
import type { CheckpointStore, Committed } from "./store.ts";
import { WORK_HISTORY } from "./work-history.ts";

/**
 * What a turn's recall and Lately quoted, content-free: the notes by number and the stamp of their words (when they last changed), and whether any of
 * them came from outside the person. A turn's block and added words are replayed only while every note they quoted still stands as it was (`TurnsHost.stateStands`,
 * asked as the history is read, from what is kept at that moment), and they carry the outside mark a replay of them must (`outside`).
 */
export interface StateQuote {
  readonly notes?: readonly (readonly [id: number, stamp: number])[];
  readonly outside?: true;
}

/** The state block one turn was sent, and the seq of the last message of the person's it answered, which it followed. */
export interface StateEntry {
  readonly turn: string;
  readonly after: number;
  /** The block (`tailText`), when the turn had one. */
  readonly text?: string;
  /** What was added to the last of the person's messages the turn answered (what it recalled, the apps line and the rest): put after that message again. */
  readonly extra?: string;
  /**
   * The state of the person's Hub apps the turn was told, after `extra` (`hubAppsState`): put back only while the person's apps still stand as it says, so an app
   * they removed since is never replayed as added. Kept apart from `extra` for that, and whole, rule and all (it explains itself): what is put back is the bytes the turn sent.
   */
  readonly hub?: string;
  /**
   * The general memory this turn was sent (lab): its words as sent, put first among what is added, and the marker of what it showed (each line's slot and hash), so a later turn
   * sends only its change. Kept apart from `extra` so a copy older than a forget can be left out of a replay while the stored bytes stay as they were sent.
   */
  readonly memory?: { readonly text: string; readonly marker: MemoryMarker };
  /** What the block and the added words quoted, to say at replay whether it still stands, and whether it carries words from outside. */
  readonly quote?: StateQuote;
  /** The host's `stateEpoch` when it was written: a block is replayed only under the epoch it was written in. */
  readonly epoch?: string;
}

/** The turns whose blocks are kept: more than a conversation's window reads, which holds at most 40 messages. */
const MAX_ENTRIES = 60;
/**
 * The most a thread keeps when its history is read whole since its summary (`WORK_HISTORY`): every turn since then, up to one a message of the window, which a
 * summary always comes before (at three quarters of it). A ceiling, like the bytes below, never met while summaries are made.
 */
const MOST_SINCE_SUMMARY = WORK_HISTORY.messages;
/** The most bytes the kept entries take, far under the 2 MB a Durable Object row holds: past it the oldest go. */
const MOST_BYTES = 1_000_000;

export function stateKey(thread: string | undefined): string {
  return `state/${thread ?? "main"}`;
}

function decode(bytes: Uint8Array | undefined): StateEntry[] {
  if (bytes === undefined) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is StateEntry =>
            typeof entry === "object" &&
            entry !== null &&
            typeof entry.turn === "string" &&
            typeof entry.after === "number" &&
            (typeof entry.text === "string" || typeof entry.extra === "string" || typeof entry.hub === "string" || typeof entry.memory?.text === "string") &&
            (entry.hub === undefined || typeof entry.hub === "string"),
        )
      : [];
  } catch {
    return [];
  }
}

/** The newest of `entries` that fit `MOST_BYTES` as they are written, the newest always. */
function withinBytes(entries: readonly StateEntry[]): readonly StateEntry[] {
  const sizes = entries.map((entry) => new TextEncoder().encode(JSON.stringify(entry)).length + 1);
  let total = sizes.reduce((sum, size) => sum + size, 1);
  let from = 0;
  while (total > MOST_BYTES && from < entries.length - 1) {
    total -= sizes[from] ?? 0;
    from += 1;
  }
  return from === 0 ? entries : entries.slice(from);
}

export class StateLedger {
  readonly #store: CheckpointStore;
  /** Every change reads, changes and writes back, one at a time. */
  #changes: Promise<unknown> = Promise.resolve();

  constructor(store: CheckpointStore) {
    this.#store = store;
  }

  async read(thread: string | undefined): Promise<readonly StateEntry[]> {
    return decode(await this.#store.get(stateKey(thread)));
  }

  /**
   * Keeps what a turn was sent. The first write for a turn stands: a turn that starts again reads the block it was first sent, in its saved messages. `since` is the
   * end of the thread's summary where the history is read whole since it (lab): every entry after it is still in view and stays, so the start of the history does
   * not move from one turn to the next, and those at or before it, never read again, go. Without it the newest `MAX_ENTRIES` are kept, as the window reads.
   */
  keep(thread: string | undefined, entry: StateEntry, since?: number): Promise<void> {
    const done = this.#changes.then(async () => {
      // Under another epoch a block is never replayed, so it is not kept.
      const held = (await this.read(thread)).filter((each) => each.epoch === entry.epoch);
      if (held.some((each) => each.turn === entry.turn)) {
        return;
      }
      const all = [...held, entry];
      const kept = since === undefined ? all.slice(-MAX_ENTRIES) : all.filter((each) => each.after > since).slice(-MOST_SINCE_SUMMARY);
      await this.#store.put(stateKey(thread), new TextEncoder().encode(JSON.stringify(withinBytes(kept))));
    });
    this.#changes = done.catch(() => undefined);
    return done;
  }

  /** Forgets everything a thread kept: its messages went. */
  forget(thread: string | undefined): Promise<void> {
    // In line with the writes, so one in flight does not put the key back after it went.
    const done = this.#changes.then(() => this.#store.delete(stateKey(thread)));
    this.#changes = done.catch(() => undefined);
    return done;
  }
}

/** What to put in a history besides the messages: the blocks that follow a message, and the words added to the end of one, by the seq of the message. */
export interface Replayed {
  readonly after: ReadonlyMap<number, Message>;
  readonly extra: ReadonlyMap<number, string>;
  /** Some of what is replayed was learned from outside the person: the turn that replays it has outside words in view, as the turn that first showed them had. */
  readonly outside: boolean;
}

/**
 * The blocks and the added words to put in a history. A turn that ran twice over the same messages keeps the later one; an entry for a message not in
 * `kept` (deleted, or past the window) is none. `hubNow` is the state of the person's Hub apps now: a turn's state of them is replayed only if it is that.
 */
export function statesAfter(entries: readonly StateEntry[], kept: readonly Committed[], hubNow?: string, stripMemory = false): Replayed {
  const at = new Map(kept.map((message) => [message.seq, message.at] as const));
  const after = new Map<number, Message>();
  const extra = new Map<number, string>();
  const outside = new Set<number>();
  // A full copy sent after a forget or a removal leaves every older copy out of the replay: a forgotten value is never left in view. The stored entries are untouched.
  // `stripMemory`: the turn being built sends such a copy itself, so the copies it replays are all older.
  const strippedBefore = stripMemory ? entries.length : entries.findLastIndex((entry) => entry.memory?.marker.strips === true);
  for (const [index, entry] of entries.entries()) {
    const when = at.get(entry.after);
    if (when === undefined) {
      continue;
    }
    after.delete(entry.after);
    extra.delete(entry.after);
    outside.delete(entry.after);
    if (entry.quote?.outside === true) {
      outside.add(entry.after);
    }
    if (entry.text !== undefined) {
      after.set(entry.after, { role: "user", content: entry.text, timestamp: when });
    }
    // The Hub apps' state goes back after the rest of what was added, only while it is the state now
    const added = [
      index >= strippedBefore ? entry.memory?.text : undefined,
      entry.extra,
      entry.hub !== undefined && entry.hub === hubNow ? entry.hub : undefined,
    ].filter((part) => part !== undefined && part !== "");
    if (added.length > 0) {
      extra.set(entry.after, added.join("\n\n"));
    }
  }
  return { after, extra, outside: outside.size > 0 };
}

/** A user message with `words` at the end of its text, as a turn put them at the end of the person's message it answered. */
export function withAddedWords(message: Message, words: string): Message {
  if (message.role !== "user") {
    return message;
  }
  if (typeof message.content === "string") {
    return { ...message, content: [message.content, words].filter((part) => part !== "").join("\n\n") };
  }
  const place = message.content.findIndex((part) => part.type === "text");
  const content = message.content.map((part, at) =>
    at === place && part.type === "text" ? { ...part, text: [part.text, words].filter((each) => each !== "").join("\n\n") } : part,
  );
  return { ...message, content: place < 0 ? [...message.content, { type: "text" as const, text: words }] : content };
}
