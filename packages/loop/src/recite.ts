// The recitation of the notes that cite the one conversation source every fact of a thread shared before client protocol 1.75 (rules 370 and
// 787): each is moved to where it was really learned. Pure and portable, as the backfill is (./sources): the plan reads no word of a note, the
// caller (apps/edge/src/source-recitation.ts) decides where each note goes and a store applies the plan in one step per chunk.
//
// - A note moves to the message of the person's that produced it, to the document of the seed, or, when neither is known, to a conversation of
//   its own, made at the note's time. Nothing is guessed past what the caller found.
// - Idempotent: a note that no longer cites a shared source is not in the plan, and a source an origin already has is found, never made twice.

import { MAX_SOURCE_REFS, madeSource, originKey, type Source, type SourceOrigin, type SourceRef, sourceKey } from "./sources.ts";

/** A note that cites a shared source, and where it goes. */
export interface ReciteNote {
  readonly id: number;
  /** When the note was first kept: the time of a source made for it alone, and the latest a message's time may be. */
  readonly at: number;
  /** Every ref the note has now, in order. */
  readonly sources: readonly SourceRef[];
  /** The shared sources it cites (each one of `sources`): all are swapped for the one it goes to. */
  readonly legacy: readonly string[];
  /** Where it was learned. */
  readonly into: SourceOrigin;
}

/** What a recitation makes: the sources to keep (new ones only), and the refs each note has after, in order of the note's id. */
export interface RecitePlan {
  readonly sources: readonly Source[];
  readonly refs: readonly { readonly id: number; readonly sources: readonly SourceRef[] }[];
  /** The shared sources the plan leaves, for the store to remove for good once no kept note names them. */
  readonly shared: readonly string[];
}

/** What a recitation did, in counts alone. */
export interface ReciteDone {
  readonly notes: number;
  readonly sources: number;
  readonly removed: number;
}

/**
 * The plan for these notes: for each, its refs with the shared source swapped for the source of `into` (found by origin among `existing` and the
 * sources this plan makes, else made at the earliest time of the notes that use it). The shared source's quote is dropped unless the note goes to
 * a conversation of its own: it was never known to be the person's words in the message it now cites. A note that already cites the new source keeps
 * one ref to it. Deterministic for the same notes, `makeId` and `existing`.
 */
export function planRecitation(notes: readonly ReciteNote[], makeId: () => string, existing: Iterable<Source> = []): RecitePlan {
  const known = new Map<string, string>();
  for (const each of existing) {
    const key = sourceKey(each);
    if (key !== undefined) {
      known.set(key, each.source);
    }
  }
  const made = new Map<string, Source>();
  const shared = new Set<string>();
  const refs = notes
    .toSorted((one, other) => one.id - other.id)
    .map((note) => {
      for (const each of note.legacy) {
        shared.add(each);
      }
      return { id: note.id, sources: refsAfter(note, sourceFor(note, known, made, makeId)) };
    });
  return { sources: [...made.values()], refs, shared: [...shared] };
}

/** A note's refs with the shared source swapped for `target`, none twice; the shared source's quote goes with it, unless the note goes to a conversation of its own. */
function refsAfter(note: ReciteNote, target: string): SourceRef[] {
  const own = note.into.kind === "conversation";
  const next: SourceRef[] = [];
  for (const ref of note.sources) {
    const quote = own && ref.quote !== undefined ? { quote: ref.quote } : {};
    const swapped: SourceRef = note.legacy.includes(ref.source) ? { source: target, ...quote } : ref;
    if (!next.some((kept) => kept.source === swapped.source)) {
      next.push(swapped);
    }
  }
  return next.slice(0, MAX_SOURCE_REFS);
}

/** The id of the source `note` goes to: found by origin, else made at the earliest note's time that uses it. */
function sourceFor(note: ReciteNote, known: Map<string, string>, made: Map<string, Source>, makeId: () => string): string {
  const key = originKey(note.into);
  const found = key === undefined ? undefined : known.get(key);
  if (found !== undefined) {
    const source = made.get(found);
    if (source !== undefined && note.at < source.at) {
      made.set(found, madeSource(note.into, found, note.at));
    }
    return found;
  }
  const id = makeId();
  made.set(id, madeSource(note.into, id, note.at));
  if (key !== undefined) {
    known.set(key, id);
  }
  return id;
}
