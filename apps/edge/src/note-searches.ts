// How often your Sylo searched its notes in a turn and found nothing: two numbers, kept in this object's storage, never a query or a result.
// The keys-only index answers most turns by name; a turn that searched and found nothing is where a search by meaning would have had to
// help, so the share of such turns is what says when that is worth building. Beside them, four numbers for recall before a turn: the turns it was
// asked for, those it put notes in, and of those, how many still searched and how many of them found nothing.

/** The key-value storage the counts are kept in. */
export interface KeptCounts {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

const COUNTS_KEY = "notes.searches";
const RECALL_KEY = "notes.recall";

/** Turns that searched the notes at least once, and of those, the turns in which no search found a note. */
export interface NoteSearchCounts {
  readonly searched: number;
  readonly foundNothing: number;
}

/** Message turns recall was asked for, those it recalled notes for, and of those, the turns that searched anyway and the turns whose searches found nothing. */
export interface NoteRecallCounts {
  readonly asked: number;
  readonly recalled: number;
  readonly searchedAfter: number;
  readonly foundNothingAfter: number;
}

/** What one turn running has done so far. */
interface TurnSearches {
  /** Whether any of its searches found a note; undefined while it has not searched. */
  found?: boolean;
  /** How many notes recall put in its message; undefined while recall was not asked for. */
  recalled?: number;
}

function counted(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export class NoteSearches {
  readonly #kept: KeptCounts;
  /** Per turn running now, by its id: whether any of its searches found a note. In memory alone, so a restart mid-turn counts from then on. */
  readonly #turns = new Map<string, TurnSearches>();

  constructor(kept: KeptCounts) {
    this.#kept = kept;
  }

  /** A search in the turn `turnId` found `found` notes. */
  searched(turnId: string, found: number): void {
    const turn = this.#turns.get(turnId) ?? {};
    this.#turns.set(turnId, { ...turn, found: (turn.found ?? false) || found > 0 });
  }

  /** Recall was asked for in the turn `turnId` and put `notes` notes in the message. */
  recalled(turnId: string, notes: number): void {
    this.#turns.set(turnId, { ...(this.#turns.get(turnId) ?? {}), recalled: notes });
  }

  /** The turn `turnId` ended: if it searched, it is counted, and as finding nothing when no search of it found a note; and as recall was asked for. */
  ended(turnId: string): void {
    const turn = this.#turns.get(turnId);
    this.#turns.delete(turnId);
    if (turn === undefined) {
      return;
    }
    if (turn.found !== undefined) {
      const { searched, foundNothing } = this.counts();
      this.#kept.put(COUNTS_KEY, { searched: searched + 1, foundNothing: foundNothing + (turn.found ? 0 : 1) });
    }
    if (turn.recalled !== undefined) {
      const was = this.recallCounts();
      const recalled = turn.recalled > 0;
      this.#kept.put(RECALL_KEY, {
        asked: was.asked + 1,
        recalled: was.recalled + (recalled ? 1 : 0),
        searchedAfter: was.searchedAfter + (recalled && turn.found !== undefined ? 1 : 0),
        foundNothingAfter: was.foundNothingAfter + (recalled && turn.found === false ? 1 : 0),
      });
    }
  }

  counts(): NoteSearchCounts {
    const kept = this.#kept.get(COUNTS_KEY);
    const { searched, foundNothing } = (typeof kept === "object" && kept !== null ? kept : {}) as Record<string, unknown>;
    return { searched: counted(searched), foundNothing: counted(foundNothing) };
  }

  recallCounts(): NoteRecallCounts {
    const kept = this.#kept.get(RECALL_KEY);
    const { asked, recalled, searchedAfter, foundNothingAfter } = (typeof kept === "object" && kept !== null ? kept : {}) as Record<string, unknown>;
    return { asked: counted(asked), recalled: counted(recalled), searchedAfter: counted(searchedAfter), foundNothingAfter: counted(foundNothingAfter) };
  }
}
