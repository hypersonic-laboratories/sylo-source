// The person's own words around the facts a page is written from. A fact carries a quote and where it was learned (a source anchored to one of the
// person's messages); the second writer reads the sentences of that message that facts still standing rest on beside the fact, so a page holds the
// detail the person gave and not only the line a fact keeps of it (`withPassages`, which hands them to a page).
//
// - Only the person's own words (`theirWords`): never a reply of their Sylo's, a paste, a card's answer or a tap, whose words are not theirs.
// - Read for the pages a pass writes and no others: the host asks for the notes of the page it is about to write (`passageNotes`), never every note.
// - Only what still stands (`passagesOf`): a message any of whose facts was archived, marked sensitive or corrected by the person gives no passage to any
//   fact; and of any other, only the sentences that hold the quote of a fact kept now. A fact the person deleted leaves nothing behind, so a sentence that
//   no fact kept rests on is a sentence whose fact may be gone, and is never handed over through another fact's passage.
// - Bounded: the messages read at once (`MESSAGES_AT_ONCE`) and the length of a passage (`PASSAGE_POINTS`). The page's own character budget for passages
//   is `PASSAGES_TEXT` (`withPassages`).
// - Outside content: a passage is the person's message, copied from outside the task. It reaches the writer inside the fenced `<notes>` block, as
//   data that is never an instruction (`DATA_BLOCKS`), and `withPassages` drops one that holds a contact, a kept detail or a left-out topic.
// Nothing here keeps or logs a word: it answers a map of note ids to words, for one page.

import { theirWords } from "@sylo/loop/person-record";
import type { Source, SourceRef } from "@sylo/loop/sources";
import type { Committed, Note } from "@sylo/loop/store";

/** The most code points of one passage: the sentences of a message that facts still standing rest on, cut at this. */
export const PASSAGE_POINTS = 1200;
/** The most messages read in one request of the store. */
const MESSAGES_AT_ONCE = 100;

/** What a page's passages are read through: a source by its id, and the messages kept at some seqs. */
export interface PassageReader {
  readonly source: (id: string) => Promise<Source | undefined>;
  readonly messages: (seqs: readonly number[]) => Promise<readonly Committed[]>;
}

/** The message a kept source points to: a message of a thread (its seq) and nothing else. */
function seqOf(source: Source | undefined): number | undefined {
  if (source === undefined || source.state !== "kept" || source.anchor === undefined || !("seq" in source.anchor)) {
    return undefined;
  }
  return source.anchor.seq;
}

/** Whether a fact still stands as its message said it: kept, not archived (folded, outdated or replaced), not sensitive, and its words not rewritten by the person. */
function stands(note: Note): boolean {
  return note.faded !== true && note.sensitive !== true && !(note.changed !== undefined && note.by === "you");
}

/**
 * The refs of a fact its words still rest on. A fact whose words changed (a correction in chat, an import's update, a rewrite) rests on none: any message it was
 * learned from may say what is no longer so, and the order of its sources does not say which came with the change. A fact that was only combined rests on every one of its sources.
 */
function standingRefs(note: Note): readonly SourceRef[] {
  const refs = note.sources ?? [];
  // the store does not say which of a fact's sources came with a change of its words (a repeat appends one without changing them), so a changed fact rests on none
  return note.changed === undefined ? refs : [];
}

/** The note's first standing quote, with the source it was learned from; undefined for a note that quotes nothing. */
function quoteOf(note: Note): { readonly source: string; readonly quote: string } | undefined {
  const ref = standingRefs(note).find((each) => each.quote !== undefined && each.quote !== "");
  return ref === undefined ? undefined : { source: ref.source, quote: ref.quote ?? "" };
}

/** The sources a message of which may say what is no longer so: those of a fact that does not stand, and those a fact's changed words no longer rest on. */
function heldBack(all: readonly Note[]): ReadonlySet<string> {
  return new Set(
    all.flatMap((note) => {
      const gone = stands(note) ? (note.sources ?? []).filter((each) => !standingRefs(note).includes(each)) : (note.sources ?? []);
      return gone.map((each) => each.source);
    }),
  );
}

/** The quotes of the facts that stand, by the source they were learned from. */
function standingQuotes(all: readonly Note[]): Map<string, string[]> {
  const quotes = new Map<string, string[]>();
  for (const note of all) {
    if (stands(note)) {
      for (const ref of standingRefs(note)) {
        if (ref.quote !== undefined && ref.quote !== "") {
          quotes.set(ref.source, [...(quotes.get(ref.source) ?? []), ref.quote]);
        }
      }
    }
  }
  return quotes;
}

/**
 * The sentences of `text` that hold any of `quotes`, in the order they were said and at most `PASSAGE_POINTS` code points of them; undefined when the
 * quote of `own` is in none (a quote that is not the message's own words says nothing of where it stands). A sentence no quote is in is not given.
 */
export function standingPassage(text: string, own: string, quotes: readonly string[]): string | undefined {
  // the sentences of a message: a run to a full stop, a question or exclamation mark, a semicolon or a line end
  const spans = [...text.matchAll(/[^.!?;\n]+(?:[.!?]+["')\]]*|;|\n|$)\s*/gu)].map((each) => ({ from: each.index, to: each.index + each[0].length }));
  // where a quote is in the message: all of it, else the first 40 characters of it; never further than the words matched
  const place = (quote: string): { readonly at: number; readonly end: number } | undefined => {
    for (const needle of [quote, [...quote].slice(0, 40).join("")]) {
      const found = needle.trim() === "" ? null : new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`), "iu").exec(text);
      if (found !== null) {
        return { at: found.index, end: found.index + found[0].length };
      }
    }
    return undefined;
  };
  const covering = (quote: string): number[] => {
    const found = place(quote);
    return found === undefined ? [] : spans.flatMap((span, index) => (span.to > found.at && span.from < found.end ? [index] : []));
  };
  if (covering(own).length === 0) {
    return undefined;
  }
  const sentences = new Set([...quotes, own].flatMap(covering));
  const passage = [...sentences]
    .toSorted((one, other) => one - other)
    .map((index) => text.slice(spans[index]?.from, spans[index]?.to).trim())
    .join(" ");
  const points = [...passage];
  return points.length > PASSAGE_POINTS ? points.slice(0, PASSAGE_POINTS).join("") : passage;
}

/** The person's own words of the messages at these seqs, read `MESSAGES_AT_ONCE` at a request. */
async function wordsAt(seqs: readonly number[], reader: PassageReader): Promise<Map<number, string>> {
  const words = new Map<number, string>();
  for (let at = 0; at < seqs.length; at += MESSAGES_AT_ONCE) {
    for (const message of await reader.messages(seqs.slice(at, at + MESSAGES_AT_ONCE))) {
      const text = theirWords(message);
      if (text !== undefined && text.trim() !== "") {
        words.set(message.seq, text);
      }
    }
  }
  return words;
}

/**
 * The passage around each of `notes`' quotes, by note id: the sentences of the person's own message that facts kept now rest on (`standingPassage`). `all`
 * is every note kept, which says what stands: a note whose message another fact archived, marked sensitive or had corrected has none, and nor does one that
 * quotes nothing, is archived or sensitive itself, or whose message cannot be read.
 */
export async function passagesOf(notes: readonly Note[], reader: PassageReader, all: readonly Note[] = notes): Promise<Map<number, string>> {
  const wanted = notes.flatMap((note) => {
    const quote = stands(note) ? quoteOf(note) : undefined;
    return quote === undefined ? [] : [{ note, ...quote }];
  });
  const held = heldBack(all);
  const standing = standingQuotes(all);
  const seqs = new Map<string, number | undefined>();
  for (const { source } of wanted) {
    if (!seqs.has(source) && !held.has(source)) {
      seqs.set(source, seqOf(await reader.source(source)));
    }
  }
  const words = await wordsAt([...new Set([...seqs.values()].filter((seq): seq is number => seq !== undefined))], reader);
  const passages = new Map<number, string>();
  for (const { note, source, quote } of wanted) {
    const seq = seqs.get(source);
    const text = seq === undefined ? undefined : words.get(seq);
    const passage = text === undefined ? undefined : standingPassage(text, quote, standing.get(source) ?? []);
    if (passage !== undefined && passage !== "") {
      passages.set(note.id, passage);
    }
  }
  return passages;
}
