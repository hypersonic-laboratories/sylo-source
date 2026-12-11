// What the edge adds to the Journal's reads (`@sylo/loop/journal-reads`, which holds the gate, the floors and the order): the index's search over item and
// summary rows as the reads ask for it, and what a set of lines shown rests on, so a read of outside words marks the reader as a chat search does.

import { type ItemRead, type ItemScope, outsideSource, restOfUnit } from "@sylo/loop/journal-items-store";
import type { JournalRank, JournalRef, JournalSourceOrGroup } from "@sylo/loop/journal-reads";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { periodOfRowId, periodRowId } from "./journal-index-ids.ts";
import type { MemoryIndexDesk } from "./memory-index-desk.ts";

/** The row of the memory index a reference names: an item by its number, a summary by its kind and key. */
export function rowOf(ref: JournalRef): number {
  return ref.kind === "item" ? ref.seq : periodRowId(ref.period, ref.key);
}

/** The reference a row names, or none for a number that is neither (an item has a number of 1 or more, a summary one below 0). */
export function refOf(row: number): JournalRef | undefined {
  const period = periodOfRowId(row);
  if (period !== undefined) {
    return { kind: "period", period: period.kind, key: period.key };
  }
  return Number.isSafeInteger(row) && row >= 1 ? { kind: "item", seq: row } : undefined;
}

/** The index's search over the Journal's rows, as the reads ask for it: references in place of row numbers, and the days narrowed by a reference. */
export function journalRank(desk: Pick<MemoryIndexDesk, "searchJournal">): JournalRank {
  return async (query, limit, allowed) => {
    const found = await desk.searchJournal(
      query,
      limit,
      allowed === undefined
        ? undefined
        : (row) => {
            const ref = refOf(row);
            return ref !== undefined && allowed(ref);
          },
    );
    return {
      hits: found.hits.flatMap((hit) => {
        const ref = refOf(hit.seq);
        return ref === undefined ? [] : [{ ref, how: hit.how }];
      }),
      wordsOnly: found.wordsOnly,
    };
  };
}

/** What the lines a read showed rest on: what the reader has met if one of them came from work that read outside content. */
export interface ShownRests {
  /** Work whose words are outside content whatever it did: a Remote session's lines, an app's answer, a call's transcript, an import. */
  readonly outside: boolean;
  /** The tasks whose words are among them, whose mark (a task that read outside content) the reader takes. */
  readonly runs: readonly string[];
  /**
   * The runs of the conversation's messages the items were read from (`lo` to `hi`, inclusive), whose replies may carry or restate outside words. They are
   * tested against the noted replies as ranges and never expanded into message numbers, so a read of any width is checked whole.
   */
  readonly ranges: readonly { readonly lo: number; readonly hi: number; readonly thread?: string | undefined }[];
}

/**
 * What a read of items and summaries rests on. A summary or an item from a Remote session, a hub app, a call or an import is outside content (the same
 * namespaces `OutsideMet` holds so); a task's item takes the task's mark; a conversation's item takes the marks of the replies it was read from; a summary
 * takes the marks of the items of its span (the reads lists them as items), and one that covers any work but the conversation's own is outside, since it was
 * made from such items.
 */
export function restsOf(entries: readonly JournalSourceOrGroup[]): ShownRests {
  const rests: { outside: boolean; runs: Set<string>; ranges: { lo: number; hi: number; thread?: string | undefined }[] } = {
    outside: false,
    runs: new Set(),
    ranges: [],
  };
  for (const entry of entries) {
    if ("outside" in entry) {
      rests.outside = true;
    } else if ("group" in entry) {
      rests.outside ||= entry.group !== "chat";
    } else {
      restOfItem(entry, rests);
    }
  }
  return { outside: rests.outside, runs: [...rests.runs], ranges: rests.ranges };
}

/**
 * What one item rests on, by what its call was shown (`ItemScope`):
 * - a `unit` item's `reads` are computed from everything its call was shown and never cut (`provenanceOf`), so they are all of it: its source, and every unit
 *   its words were read from;
 * - a `day` item marked `clean` was written by a call that was shown only what a task would read clean by this rule, tested by code when the call was made (the
 *   day's partition): it adds nothing, and what the records forget later does not turn it outside;
 * - any other `day` item, and an item written before provenance (no scope), is outside words outright whatever its reads say: its call was shown the whole day's
 *   record, or was written while cross-unit updates and attributed day reads existed, and the turns the model named do not bound its words;
 * - an `own` item rests on its own source.
 */
function restOfItem(
  entry: {
    readonly source: WorkSource | undefined;
    readonly reads?: readonly ItemRead[] | undefined;
    readonly scope?: ItemScope | undefined;
    readonly clean?: true | undefined;
  },
  rests: { outside: boolean; runs: Set<string>; ranges: { lo: number; hi: number; thread?: string | undefined }[] },
): void {
  if (entry.scope === "day" && entry.clean === true) {
    return;
  }
  if (entry.scope === undefined || entry.scope === "day") {
    rests.outside = true;
    return;
  }
  rests.outside ||= outsideSource(entry.source);
  if (entry.source?.run !== undefined) {
    rests.runs.add(entry.source.run);
  }
  for (const read of entry.reads ?? []) {
    const rest = restOfUnit(read.unit);
    if (rest === "outside") {
      rests.outside = true;
    } else if (rest === "chat") {
      noteRange(read, rests);
    } else {
      rests.runs.add(rest.run);
    }
  }
}

// A conversation's read as a range of its messages, in the thread the record keeps its drops by: the read's own, or the one the unit's key names (`chat:main` is the main chat).
// A read that names no messages (or an empty range) cannot be tested against the noted replies, so it is outside content: where provenance is unknown, it marks.
function noteRange(read: ItemRead, rests: { outside: boolean; ranges: { lo: number; hi: number; thread?: string | undefined }[] }): void {
  if (read.lo === undefined || read.hi === undefined || read.lo > read.hi) {
    rests.outside = true;
    return;
  }
  const thread = read.thread ?? (read.unit === "chat:main" ? undefined : read.unit.slice("chat:".length));
  rests.ranges.push({ lo: read.lo, hi: read.hi, ...(thread === undefined ? {} : { thread }) });
}
