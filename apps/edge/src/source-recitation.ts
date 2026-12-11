// The recitation of the notes that cite the one conversation source every fact of a thread shared before client protocol 1.75 (rules 370, 787):
// each is moved to where it was really learned, so a fact shows its own message, its own day and its own time.
//
// - Where a note goes, in this order, by what the store holds (no word leaves it): the seed's own facts to the document of the seed (the ids
//   `mepedia-seed` keeps), a note whose words a person's message of the same thread, sent in the half hour before the note was kept, says
//   to that message (it has at least half the note's weighty words; a script that cannot be told is never matched), and any other to a conversation
//   of its own, made at the note's time. No record ties a note to the turn or run that kept it, so a message is never taken from anything but time
//   and words, and a fact a task kept (which reads pages the person never wrote) usually ends in a conversation of its own, never as the person's words.
// - A fact moved to a message loses the shared source's quote: it was never known to be the person's words in that message.
// - Idempotent and once per store: the pass keeps a marker under the store's own marker; a second run finds no note on a shared source and does
//   nothing. A pass cut short (a restart, a full store of sources, a note waiting to be put back that still names the shared source) is taken up by the next run of the same mode, never repeated for notes it moved.
// - Never started by the server's own work: it runs only when the operator sets `SOURCE_RECITE` on the Worker, `dry` (counts only, nothing
//   written, nothing kept) or `apply`, at a wake with the keys held. Unset it is off. Counts, never a word, an id or a time, reach the log.

import { planRecitation, type ReciteDone, type ReciteNote } from "@sylo/loop/recite";
import { newSourceId, occasionOrigin, type Source, type SourceStore } from "@sylo/loop/sources";
import type { Note, NoteStore, TranscriptStore } from "@sylo/loop/store";
import { isTheirs } from "@sylo/loop/store";
import { messageSupports } from "@sylo/loop/sweep";
import { SEED_SOURCE } from "@sylo/mepedia/seed";
import { GUIDE_SOURCE } from "@sylo/mepedia/seed-guide";
import { type Log, logEvent } from "./log.ts";
import { type SeedKind, seededNotes } from "./mepedia-seed.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { KeptValues } from "./turn-names.ts";

/** The binding the operator sets: `dry` counts, `apply` moves; anything else, or none, is off. */
export interface SourceRecitationEnv {
  readonly SOURCE_RECITE?: string;
}

/** How long before a note was kept a message may have been sent for it to be where the note was learned. */
export const RECITE_WINDOW_MS = 30 * 60_000;
/** Notes moved in one step. */
const CHUNK = 100;
/** The notes a page reads, and the messages a page reads, going back. */
const PAGE = 500;
/** The marker that the pass is done for this store: its marker, nothing else. */
const DONE_KEY = "sources.recited";

/** What a pass counted, and (in `apply`) did: counts alone. */
export interface Recited {
  readonly mode: "dry" | "apply";
  /** The notes that cite a shared conversation source. */
  readonly notes: number;
  readonly toMessage: number;
  readonly toSeed: number;
  readonly toOwn: number;
  /** Notes not moved because the sources were full. */
  readonly full: number;
  /** How many sources the store held when the pass began (the cap is 4000: each note moved to a conversation of its own makes one). */
  readonly held: number;
  /** Sources made, and shared sources removed (apply only). */
  readonly sources: number;
  readonly removed: number;
  /** Shared sources still kept after an `apply` (a note waiting to be put back names one): the pass is taken up again at the next wake. */
  readonly left: number;
}

export interface RecitationHost {
  readonly notes: Pick<NoteStore, "list">;
  readonly sources: Pick<SourceStore, "list" | "recite">;
  readonly transcript: Pick<TranscriptStore, "older">;
  readonly kept: KeptValues;
  /** The marker of the store the note ids belong to (rule 138). */
  readonly marker: () => string;
  readonly now: () => number;
  /** Runs `task` in the order frames are handled: every read and write of the store goes through it. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** Every client lists the notes and the sources again. */
  readonly told: () => Promise<void>;
  readonly ready: () => boolean;
  readonly log?: Log;
  readonly failed: (error: unknown) => void;
}

/** A source made before 1.75 and shared: a kept conversation with no key. */
function isShared(source: Source): boolean {
  return source.kind === "conversation" && source.key === undefined && source.state === "kept";
}

function inLatin(text: string): boolean {
  return !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text);
}

/** A person's message that can be where a fact was learned: its own words, no paste, no card's answer. */
interface Said {
  readonly seq: number;
  readonly at: number;
  readonly thread: string | undefined;
  readonly text: string;
}

export class SourceRecitation {
  readonly #host: RecitationHost;
  readonly #log: Log;
  #running = false;

  constructor(host: RecitationHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** At a wake with keys: does what the operator asked, at most once per store for `apply`; nothing when `mode` is not one of the two. */
  async wake(mode: string | undefined): Promise<void> {
    if ((mode !== "dry" && mode !== "apply") || this.#running || !this.#host.ready()) {
      return;
    }
    if (mode === "apply" && this.#host.kept.get(DONE_KEY) === this.#host.marker()) {
      return;
    }
    this.#running = true;
    try {
      const done = await this.run(mode);
      this.#log("sources.recite", {
        dry: done.mode === "dry" ? 1 : 0,
        notes: done.notes,
        toMessage: done.toMessage,
        toSeed: done.toSeed,
        toOwn: done.toOwn,
        full: done.full,
        left: done.left,
        held: done.held,
        sources: done.sources,
        removed: done.removed,
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#log("sources.recite", { outcome: "failed" });
        this.#host.failed(error);
      }
    } finally {
      this.#running = false;
    }
  }

  /** One pass. `dry` reads and counts; `apply` moves the notes in chunks and marks the store done once none is left on a shared source. */
  async run(mode: "dry" | "apply"): Promise<Recited> {
    const found = await this.#host.serialize(() => this.#plan());
    const counts = { toMessage: 0, toSeed: 0, toOwn: 0 };
    for (const each of found.notes) {
      counts[each.how] += 1;
    }
    let sources = 0;
    let removed = 0;
    let full = 0;
    let left = 0;
    if (mode === "apply") {
      const existing: Source[] = [...found.existing];
      for (let from = 0; from < found.notes.length; from += CHUNK) {
        const chunk = found.notes.slice(from, from + CHUNK).map((each) => each.note);
        const step = await this.#host.serialize(() => this.#move(chunk, found.shared, existing));
        if (step === undefined) {
          full += chunk.length;
        } else {
          sources += step.sources;
          removed += step.removed;
        }
      }
      if (full === 0) {
        const tidy = await this.#host.serialize(() => this.#tidy());
        removed += tidy.removed;
        left = tidy.left;
      }
      if (found.notes.length - full > 0 || removed > 0) {
        await this.#host.told();
      }
      if (full === 0 && left === 0) {
        this.#host.kept.put(DONE_KEY, this.#host.marker());
      }
    }
    return { mode, notes: found.notes.length, ...counts, full, left, held: found.existing.length, sources, removed };
  }

  /**
   * Moves one chunk: each note is read again here, in the step that writes it, so a citation added or cut since the plan was made is kept as it is now,
   * and a note that no longer cites a shared source is left alone. Undefined when the sources had no room.
   */
  async #move(chunk: readonly ReciteNote[], shared: ReadonlySet<string>, existing: Source[]): Promise<ReciteDone | undefined> {
    const current: ReciteNote[] = [];
    for (const note of chunk) {
      const [now] = await this.#host.notes.list({ limit: 1, before: note.id + 1 });
      const refs = now?.id === note.id ? (now.sources ?? []) : [];
      const legacy = refs.filter((ref) => shared.has(ref.source)).map((ref) => ref.source);
      if (legacy.length > 0) {
        current.push({ ...note, sources: refs, legacy });
      }
    }
    const plan = planRecitation(current, () => newSourceId((length) => crypto.getRandomValues(new Uint8Array(length))), existing);
    try {
      const done = await this.#host.sources.recite(plan, this.#host.now());
      existing.push(...plan.sources);
      return done;
    } catch (error) {
      // a store of sources with no room for these leaves them as they were; the rest of the notes are tried
      if (error instanceof Error && error.name === "SourcesFull") {
        return undefined;
      }
      throw error;
    }
  }

  /** Removes the shared sources no note names now (one that was still named, by a note waiting to be put back, stays); how many were removed, and how many remain. */
  async #tidy(): Promise<{ readonly removed: number; readonly left: number }> {
    const remaining = (await this.#sources()).filter(isShared).map((source) => source.source);
    if (remaining.length === 0) {
      return { removed: 0, left: 0 };
    }
    const done = await this.#host.sources.recite({ sources: [], refs: [], shared: remaining }, this.#host.now());
    return { removed: done.removed, left: remaining.length - done.removed };
  }

  /** Every note on a shared source, where it goes, and the sources the store has now (to find an origin that is already kept). */
  async #plan(): Promise<{
    readonly notes: { readonly note: ReciteNote; readonly how: "toMessage" | "toSeed" | "toOwn" }[];
    readonly existing: readonly Source[];
    readonly shared: ReadonlySet<string>;
  }> {
    const existing = await this.#sources();
    const legacy = new Map(existing.filter(isShared).map((source) => [source.source, source] as const));
    if (legacy.size === 0) {
      return { notes: [], existing, shared: new Set() };
    }
    const on = (await this.#onShared(legacy)).toSorted((one, other) => one.at - other.at);
    const seeded = seededNotes(this.#host.kept);
    const said = await this.#said(on.map((note) => note.at));
    const notes = on.map((note) => {
      const source = legacy.get(note.legacy[0] ?? "");
      const thread = source?.anchor !== undefined && "thread" in source.anchor ? source.anchor.thread : undefined;
      const made = seeded.get(note.id);
      const message = made === undefined ? whereSaid(note.text, note.at, thread, said) : undefined;
      return destination(note, thread, made, message);
    });
    return { notes, existing, shared: new Set(legacy.keys()) };
  }

  async #sources(): Promise<Source[]> {
    const all: Source[] = [];
    for (let before: { at: number; source: string } | undefined; ; ) {
      const page = await this.#host.sources.list({ limit: PAGE, ...(before === undefined ? {} : { before }) });
      all.push(...page);
      const last = page.at(-1);
      if (page.length < PAGE || last === undefined) {
        return all;
      }
      before = { at: last.at, source: last.source };
    }
  }

  /** The notes that cite a shared source, with what the decision needs of each: nothing of it leaves this class. */
  async #onShared(
    legacy: ReadonlyMap<string, Source>,
  ): Promise<{ id: number; at: number; text: string; legacy: readonly string[]; reciting: Omit<ReciteNote, "into"> }[]> {
    const found: { id: number; at: number; text: string; legacy: readonly string[]; reciting: Omit<ReciteNote, "into"> }[] = [];
    for (let before: number | undefined; ; ) {
      const page: readonly Note[] = await this.#host.notes.list({ limit: PAGE, ...(before === undefined ? {} : { before }) });
      for (const note of page) {
        const refs = note.sources ?? [];
        const own = refs.filter((ref) => legacy.has(ref.source)).map((ref) => ref.source);
        if (own.length > 0) {
          found.push({
            id: note.id,
            at: note.at,
            text: note.text,
            legacy: own,
            reciting: { id: note.id, at: note.at, sources: refs, legacy: own },
          });
        }
      }
      const last = page.at(-1);
      if (page.length < PAGE || last === undefined) {
        return found;
      }
      before = last.id;
    }
  }

  /** The person's messages sent in the half hour before any of these times, going back through the transcript once; words are held here and nowhere else. */
  async #said(times: readonly number[]): Promise<readonly Said[]> {
    if (times.length === 0) {
      return [];
    }
    const [first, last] = [times[0] ?? 0, times.at(-1) ?? 0];
    const inWindow = (at: number): boolean => {
      const next = times[firstNotBefore(times, at)];
      return next !== undefined && next - at <= RECITE_WINDOW_MS;
    };
    const held: Said[] = [];
    for (let before: number | undefined; ; ) {
      const older = await this.#host.transcript.older(before, PAGE);
      for (const message of older.messages) {
        if (isTheirs(message) && message.at <= last && message.at >= first - RECITE_WINDOW_MS && inWindow(message.at)) {
          held.push({ seq: message.seq, at: message.at, thread: message.thread, text: message.text });
        }
      }
      const oldest = older.messages.reduce((lowest, message) => Math.min(lowest, message.at), Number.POSITIVE_INFINITY);
      if (!older.more || older.lowest === undefined || oldest < first - RECITE_WINDOW_MS) {
        return held;
      }
      before = older.lowest;
    }
  }
}

/** The index of the first time that is not before `at`, in an ascending list. */
function firstNotBefore(times: readonly number[], at: number): number {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((times[mid] ?? 0) < at) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/** Where one note goes: the seed's document, the person's message it was learned from, or a conversation of its own; and which of the three it was. */
function destination(
  note: { readonly id: number; readonly reciting: Omit<ReciteNote, "into"> },
  thread: string | undefined,
  seeded: SeedKind | undefined,
  message: Said | undefined,
): { readonly note: ReciteNote; readonly how: "toMessage" | "toSeed" | "toOwn" } {
  const where = thread === undefined ? {} : { thread };
  if (seeded !== undefined) {
    return { note: { ...note.reciting, into: seeded === "guide" ? GUIDE_SOURCE : SEED_SOURCE }, how: "toSeed" };
  }
  if (message !== undefined) {
    return { note: { ...note.reciting, into: { kind: "message", ...where, seq: message.seq, sent: message.at } }, how: "toMessage" };
  }
  return { note: { ...note.reciting, into: occasionOrigin({ id: `note_${note.id}`, ...where }) }, how: "toOwn" };
}

/** The words of a text that carry meaning here: lower case, four letters or more. */
function weighty(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => Array.from(word).length >= 4));
}

/** Whether a message says what a note says: they share a content word (`messageSupports`), and the message has at least half of the note's own weighty words. */
function says(message: string, note: string): boolean {
  if (!messageSupports(message, note)) {
    return false;
  }
  const wanted = weighty(note);
  const have = weighty(message);
  let common = 0;
  for (const word of wanted) {
    common += have.has(word) ? 1 : 0;
  }
  return wanted.size === 0 || common * 2 >= wanted.size;
}

/**
 * The person's message a note was learned from: the latest in its thread within the window before it that says what it says; none when unsure.
 * Words in a script that cannot be told (not Latin) are never taken for the same: such a note goes to a conversation of its own.
 */
function whereSaid(text: string, at: number, thread: string | undefined, said: readonly Said[]): Said | undefined {
  if (!inLatin(text)) {
    return undefined;
  }
  const candidates = said.filter((message) => message.thread === thread && message.at <= at && at - message.at <= RECITE_WINDOW_MS);
  const supported = candidates.filter((message) => inLatin(message.text) && says(message.text, text));
  return supported.toSorted((one, other) => other.at - one.at || other.seq - one.seq)[0];
}
