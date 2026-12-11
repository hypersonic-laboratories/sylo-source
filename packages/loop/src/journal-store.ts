// Where your Sylo's journal is kept (client protocol, rules 312 to 325): one append-only entry for each thing done, and a summary for a day. Every
// store implements it, the sealed one for an account and the plaintext one for local development, so the desk that writes entries and the
// frames that read them see one shape. What a store keeps in the clear is content-free (a sequence number, a time, a day, a thread's id,
// whether the entry is notable); everything else, the kind included, is sealed with the entry.
import {
  isJournalDay,
  isNotable,
  JOURNAL_RETENTION_DAYS,
  type JournalEntry,
  type JournalKind,
  journalEntrySchema,
  journalEntryTextLength,
  MAX_JOURNAL_DAY_ENTRIES,
  MAX_JOURNAL_DAY_RECALLS_BELOW,
  MAX_JOURNAL_PAGE_ENTRIES,
  MAX_JOURNAL_PAGE_TEXT,
} from "@sylo/protocol/client/journal";

export type { JournalEntry, JournalKind };

/** What the desk gives the store to write: the entry without its id, which the store gives. */
export type NewJournalEntry = Omit<JournalEntry, "id"> & {
  /** The thread the work was in, kept in the clear as the transcript keeps it, so erasing the thread erases the entry. */
  readonly thread?: string;
};

/** What a store did with a new entry. */
export type Appended =
  | { readonly outcome: "written"; readonly entry: JournalEntry; readonly waiting: boolean }
  /** The day holds as many entries as it may (rule 313), or as many as it holds before it writes a recall. */
  | { readonly outcome: "full" };

/** What the clear columns say of today (rule 317), no key needed. */
export interface JournalCounts {
  readonly count: number;
  readonly notable: number;
  readonly newestAt?: number;
  readonly summaryAt?: number;
}

/** One day as the clear columns give it. */
export interface JournalDayLine {
  readonly day: string;
  readonly count: number;
  readonly notable: number;
  /** The newest entry a summary was made through, and when. */
  readonly summarizedSeq?: number;
  readonly summarizedAt?: number;
  /** The sequence number of the day's newest notable entry, one still waiting for a key included. */
  readonly newestNotable?: number;
}

/** A day's summary: its words, when it was made, and the newest entry it was made through. */
export interface JournalSummary {
  readonly day: string;
  readonly summary: string;
  readonly at: number;
  readonly through: number;
}

/** A page of one day's entries, newest first (rule 321). */
export interface JournalEntries {
  readonly entries: readonly JournalEntry[];
  /** Whether older entries of the day remain. */
  readonly more: boolean;
}

export interface JournalStore {
  /**
   * Writes an entry. With no key held it is sealed to the public key and waits (rule 313), so a run without the conversation's keys can still
   * write; a store that can seal nothing at all throws. Answers `full` for an entry the day has no room for (rule 313), writing nothing.
   */
  append(entry: NewJournalEntry): Promise<Appended>;
  /** How many entries `today` holds, from the clear columns. */
  counts(today: string): Promise<JournalCounts>;
  /** Up to `limit` days that hold entries, newest first, the ones before `before` when it is given. Clear columns only. */
  days(before: string | undefined, limit: number): Promise<readonly JournalDayLine[]>;
  /** How many notable entries of `day` were written since its summary was made, from the clear columns. */
  notableSince(day: string): Promise<number>;
  /** The summary of `day`, if one is kept. Needs the `core` key. */
  summary(day: string): Promise<JournalSummary | undefined>;
  /**
   * Keeps a summary of `day`, made through the entry `through`. Needs the `core` key. With `from` (the sequence numbers of the entries its words came
   * from) it is kept only while every one of them is still held, checked in the same step as the write; false says nothing was kept because one went.
   */
  setSummary(summary: JournalSummary, from?: readonly number[]): Promise<boolean>;
  /** Up to `limit` of a day's entries, newest first, below `before` when it is given, within a page's limits (rule 321). Needs the `core` key. */
  entries(day: string, before: number | undefined, limit?: number): Promise<JournalEntries>;
  /** The notable entries of `day`, oldest first, at most `limit`: what its summary is made from. Needs the `core` key. */
  notableEntries(day: string, limit: number): Promise<readonly JournalEntry[]>;
  /** Whether the journal holds any entry at all, from the clear columns. */
  isEmpty(): Promise<boolean>;
  /** Drops the entries older than the retention, and the summaries with the last of theirs. Says how many entries went. */
  prune(now: number): Promise<number>;
}

const THREAD = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `thread` is a thread id an entry may name (rule 315): 1 to 64 characters of the id alphabet. */
export function isJournalThread(thread: string): boolean {
  return THREAD.test(thread);
}

/** The last day an entry written at `now` is kept to (rule 323): its day, `JOURNAL_RETENTION_DAYS` before that of `now`, in UTC. */
export function retentionCutoff(now: number): string {
  return new Date(now - JOURNAL_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/** Whether a day holds room for an entry of this kind (rule 313): a recall only while it holds fewer than 200, anything else up to 300. */
export function dayHasRoom(held: number, kind: JournalKind): boolean {
  return held < (isNotable(kind) ? MAX_JOURNAL_DAY_ENTRIES : MAX_JOURNAL_DAY_RECALLS_BELOW);
}

/** The entries that fit a page (rule 321), taken in order: at most 100 and 16,000 code points of params, and at least one. */
export function fitPage<T extends JournalEntry>(
  entries: readonly T[],
  limit: number = MAX_JOURNAL_PAGE_ENTRIES,
): { readonly kept: T[]; readonly rest: boolean } {
  const kept: T[] = [];
  let words = 0;
  for (const entry of entries) {
    words += journalEntryTextLength(entry.p);
    if (kept.length >= Math.min(limit, MAX_JOURNAL_PAGE_ENTRIES) || (kept.length > 0 && words > MAX_JOURNAL_PAGE_TEXT)) {
      return { kept, rest: true };
    }
    kept.push(entry);
  }
  return { kept, rest: false };
}

/** The entry a payload holds, as the entry numbered `seq`, if it reads as one; `thread` is the row's. */
export function readEntry(seq: number, payload: unknown): JournalEntry | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const { v, store: _store, thread: _thread, ...rest } = payload as Record<string, unknown>;
  if (v !== 1) {
    return undefined;
  }
  const read = journalEntrySchema.safeParse({ id: `j${seq}`, ...rest });
  return read.success ? read.data : undefined;
}

/** What an entry's payload is, before the store puts its own members (`v`, `store`) in: the entry without its id, and its thread. */
export function entryPayload(entry: NewJournalEntry): Record<string, unknown> {
  const { thread, ...kept } = entry;
  return { ...kept, ...(thread === undefined ? {} : { thread }) };
}

export { isJournalDay };
