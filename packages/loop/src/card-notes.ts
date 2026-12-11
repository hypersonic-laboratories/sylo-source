// What became of the buttons (a choice card, `sylo chat ask`) a turn showed, kept with the turn that asked and read back by every turn after it. The model
// that asks never sees its own card: the card goes to the screen and the turn's words are all a later history holds of it, so a later turn guessed (said the
// buttons never appeared, said where they sit, drew them again). The edge knows each card's true state; this file turns it into one note and keeps it.
//
// The note is written once, when the card settles (tapped, answered in words, or ended), and kept in the checkpoint store beside the turn's state block. It is
// never written again. Every later history puts back those same bytes after the same message, so a provider's cached prefix holds through it and it survives a
// restart or a deploy, as a state block does (`state-ledger.ts`). It is not kept in the state block's own entries because those go when the epoch moves,
// and this note says nothing a retraction can unsay. While a card is still waiting nothing is kept: the turn is told so at the tail, after the newest message,
// where it moves freely (`waitingLine`). Content: a note holds the card's question and options, so it lives in the sealed checkpoint store.
import type { Message } from "@earendil-works/pi-ai";
import { quoted } from "./prompt.ts";
import type { CheckpointStore, Committed } from "./store.ts";

/** A card as the edge holds it: its question and options, and whether it is waiting, was tapped, was left for words, or ended. */
export interface CardState {
  readonly question: string;
  readonly options: readonly string[];
  readonly multiple: boolean;
  readonly state: "open" | "answered" | "typed" | "ended";
  /** The labels tapped, when answered. */
  readonly chosen: readonly string[];
}

/** A card that settled, with what is needed to keep its note where the turn that asked it stands. */
export interface SettledCard extends CardState {
  readonly cardId: string;
  /** The turn that asked it. */
  readonly turn: string;
  /** The chat it was asked in; the main chat when absent. */
  readonly thread?: string;
  /** The seq of the newest message the asking turn had answered or read: its note follows that message. */
  readonly after?: number;
}

/** One kept note: the card (so it is kept once), the turn that asked, the message it follows, and the words as they were written. */
export interface CardNote {
  readonly card: string;
  readonly turn: string;
  readonly after: number;
  readonly text: string;
}

const QUOTE_MARKS = /["“”„‟«»]/g;
const QUESTION_MAX = 200;
const OPTION_MAX = 80;
const OPTIONS_MAX = 12;
/** More than a conversation's window reads, which holds at most 40 messages. */
const MAX_NOTES = 60;

const clip = (words: string, most: number): string => `"${quoted(words.replace(QUOTE_MARKS, "'"), most)}"`;

/** The card as its note says it: what the app showed, in the person's own words for it. */
function shown(card: CardState): string {
  const options = card.options.slice(0, OPTIONS_MAX).map((option) => clip(option, OPTION_MAX));
  return `${clip(card.question, QUESTION_MAX)}, with ${options.join(", ")}`;
}

/** What became of a card, in the words of its note. */
function ending(card: CardState): string {
  if (card.state === "answered") {
    return `They tapped ${card.chosen.map((label) => clip(label, OPTION_MAX)).join(", ")}.`;
  }
  if (card.state === "typed") {
    return "They answered in their own words instead of tapping, so the buttons are closed now.";
  }
  return "Nobody tapped one, and the buttons are closed now.";
}

/** The note a settled card earns, written once when it settles. */
export function cardNote(card: CardState): string {
  const kind = card.multiple ? "buttons to pick several from" : "buttons to tap";
  return `(The app showed them ${kind} with your reply: ${shown(card)}. ${ending(card)} They did see them.)`;
}

/** What a turn is told at its tail about a card still waiting on a tap: never kept, as it is true only now. */
export function waitingLine(cards: readonly CardState[]): string | undefined {
  const waiting = cards.filter((card) => card.state === "open");
  if (waiting.length === 0) {
    return undefined;
  }
  const lines = waiting.map((card) => shown(card));
  return `(The buttons you showed are still on their screen and none is tapped yet: ${lines.join("; ")}. Don't show them again.)`;
}

function decode(bytes: Uint8Array | undefined): CardNote[] {
  if (bytes === undefined) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return Array.isArray(parsed)
      ? parsed.filter(
          (note): note is CardNote =>
            typeof note === "object" &&
            note !== null &&
            typeof note.card === "string" &&
            typeof note.turn === "string" &&
            typeof note.after === "number" &&
            typeof note.text === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export function cardNotesKey(thread: string | undefined): string {
  return `cards/${thread ?? "main"}`;
}

export class CardNotes {
  readonly #store: CheckpointStore;
  /** Every change reads, changes and writes back, one at a time; a read waits for the changes asked before it, so a note is never missed by the turn that follows its card. */
  #changes: Promise<unknown> = Promise.resolve();

  constructor(store: CheckpointStore) {
    this.#store = store;
  }

  async read(thread: string | undefined): Promise<readonly CardNote[]> {
    await this.#changes;
    return decode(await this.#store.get(cardNotesKey(thread)));
  }

  /** Keeps the note of a card once: the first write for a card stands, whatever is asked after. */
  keep(thread: string | undefined, note: CardNote): Promise<void> {
    const done = this.#changes.then(async () => {
      const held = decode(await this.#store.get(cardNotesKey(thread)));
      if (held.some((each) => each.card === note.card)) {
        return;
      }
      await this.#store.put(cardNotesKey(thread), new TextEncoder().encode(JSON.stringify([...held, note].slice(-MAX_NOTES))));
    });
    this.#changes = done.catch(() => undefined);
    return done;
  }

  /** Forgets everything a thread kept: its messages went. */
  forget(thread: string | undefined): Promise<void> {
    const done = this.#changes.then(() => this.#store.delete(cardNotesKey(thread)));
    this.#changes = done.catch(() => undefined);
    return done;
  }
}

/**
 * The notes to put in a history, by the seq of the message each follows, as the turn that asked read it: a card whose message is not in `kept` (deleted, or past
 * the window) has none. Cards asked by one turn follow the same message, in the order they settled.
 */
export function cardNotesAfter(notes: readonly CardNote[], kept: readonly Committed[]): ReadonlyMap<number, Message> {
  const at = new Map(kept.map((message) => [message.seq, message.at] as const));
  const lines = new Map<number, string[]>();
  for (const note of notes) {
    if (at.has(note.after)) {
      lines.set(note.after, [...(lines.get(note.after) ?? []), note.text]);
    }
  }
  return new Map([...lines].map(([seq, texts]) => [seq, { role: "user", content: texts.join("\n"), timestamp: at.get(seq) ?? 0 } as Message]));
}
