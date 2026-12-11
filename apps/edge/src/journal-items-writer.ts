// Writes the items of one provided unit of work from its turns (client protocol, rule 1046): a Remote session's, whose record is kept on the person's computer
// and so can't be read again by the night pass. Conversations and tasks are not written here: the day's pass writes them (journal-items-rollup.ts). The model is shown the turns and the items its own family already wrote that
// day (a conversation's own; a routine's runs in one thread), and what it answers is written, an item with an id updating that item (a later burst of the same
// unit steers it, and a routine that repeats raises the count of the item that already says it, never adds a second). A unit with many turns is read in
// stretches, each seeing the items the last wrote. Every item a call writes rests on everything the call was shown, worked out here from the call's inputs and
// never from the model's answer (`provenanceOf`), and an answer that names an item that was not shown adds one: no unit updates another unit's item.
import {
  MAX_UNIT_TURNS,
  type Provenance,
  provenanceOf,
  type ReadItem,
  type RecordTurn,
  readItems,
  UNIT_MAX_TOKENS,
  unitRequest,
} from "@sylo/loop/journal-items";
import { familyOf, type ItemOp, type ItemWords, type JournalItem, MAX_ITEM_FROM_KEY, mergeReads, STALE } from "@sylo/loop/journal-items-store";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { fromHubApp, type ItemsHost, seqOf, shown as shownItem } from "./journal-items-host.ts";
import type { ItemsModel } from "./journal-items-model.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

type Writing = Pick<ItemsHost, "items" | "dayOf" | "now" | "serialize" | "failed">;

/**
 * What a write came to: the numbers of the items written or changed, the days they were on, and how many of the turns (from the first, in order) were read
 * for them. A write whose later stretch gave no answer is `partial`: what the earlier stretches wrote stands and is told, and the rest is read again.
 */
export interface Written {
  readonly seqs: number[];
  readonly days: string[];
  turns: number;
  partial?: true;
  /** A later stretch was cut off by the keys going: no try is spent, and the rest is written when they come back. */
  locked?: true;
}

/** A write that stopped because what its turns were read from changed under the call (a message deleted, a conversation erased, the keys gone): nothing of it was kept. */
export const AGAIN = "again";

export class UnitWriter {
  readonly #host: Writing;
  readonly #model: ItemsModel;

  constructor(host: Writing, model: ItemsModel) {
    this.#host = host;
    this.#model = model;
  }

  /**
   * Writes the items of `turns`, which belong to the unit `unit`. `keep` marks items of work whose record lives elsewhere, which a day's pass never replaces
   * and which cannot be read again. Each stretch is read under the object's queue, asked outside it and written back under it: nothing is written from turns
   * that are no longer there (the epoch it was read under is the store's still). Undefined when the first call gave no usable answer; a later one that gave
   * none ends the write `partial`, so what the earlier stretches wrote is told and kept and only the rest is tried again. `AGAIN` when what the turns were read
   * from changed under the call, or the keys went.
   */
  async write(unit: string, source: WorkSource, turns: readonly RecordTurn[], keep: boolean, epoch?: number): Promise<Written | undefined | typeof AGAIN> {
    const written: Written = { seqs: [], days: [], turns: 0 };
    for (const [day, dayTurns] of await this.#byDay(turns)) {
      for (let from = 0; from < dayTurns.length; from += MAX_UNIT_TURNS) {
        const stretch = dayTurns.slice(from, from + MAX_UNIT_TURNS);
        const seqs = await this.#stretch({ unit, source, keep, day }, stretch, epoch).catch((error: unknown) => {
          // A stretch's items are written in one step, so a throw wrote none of its own. What the stretches before it wrote stands and is told, and the rest is
          // read again from there; with none written the throw is the caller's, as for a unit's first call.
          if (written.turns === 0) {
            throw error;
          }
          if (error instanceof SealedStoreLocked) {
            written.locked = true;
            return undefined;
          }
          this.#host.failed(error);
          return undefined;
        });
        if (!Array.isArray(seqs)) {
          return stopped(written, seqs);
        }
        written.seqs.push(...seqs);
        written.turns += stretch.length;
        if (from === 0) {
          written.days.push(day);
        }
      }
    }
    return written;
  }

  async #byDay(turns: readonly RecordTurn[]): Promise<Map<string, RecordTurn[]>> {
    const byDay = new Map<string, RecordTurn[]>();
    for (const turn of turns) {
      const day = await this.#host.dayOf(turn.at);
      byDay.set(day, [...(byDay.get(day) ?? []), turn]);
    }
    return byDay;
  }

  async #stretch(whose: Whose, turns: readonly RecordTurn[], epoch: number | undefined): Promise<number[] | undefined | typeof AGAIN> {
    // Under the queue: what the family holds now and the request made from it.
    const plan = await this.#host.serialize(async () => {
      const page = await this.#host.items.forDay(whose.day);
      const shown = this.#shown(whose, turns, page.items);
      // What every item this call writes rests on: everything it is shown, worked out from its inputs and never from the answer.
      const provenance = provenanceOf({ scope: whose.keep ? "own" : "unit", turns, shown });
      return {
        shown,
        provenance,
        request: unitRequest({ day: whose.day, turns, existing: shown.map(shownItem), lab: true }),
      };
    });
    // Outside it: the call.
    const read = await this.#model.ask(plan.request, UNIT_MAX_TOKENS, "unit", readItems, whose.unit);
    if (read === undefined) {
      return undefined;
    }
    // Under it again: the answer is written only if nothing the person took back since the turns were read (one epoch check, atomic with the write).
    return this.#host.serialize(() => this.#commit(whose, read, plan, turns, epoch));
  }

  async #commit(
    whose: Whose,
    read: readonly ReadItem[],
    plan: { readonly shown: readonly JournalItem[]; readonly provenance: Provenance },
    turns: readonly RecordTurn[],
    epoch: number | undefined,
  ): Promise<number[] | typeof AGAIN> {
    const known = new Map(plan.shown.map((item) => [item.id, item] as const));
    const at = turns[0]?.at ?? this.#host.now();
    // All of the answer in one step: a throw writes none of it, so a retry cannot find half of it there and add the rest twice.
    const ops = read.map((item): ItemOp => this.#op(whose, item, item.id === undefined ? undefined : known.get(item.id), at, plan.provenance));
    const results = await this.#host.items.batch(ops, epoch === undefined || whose.keep ? {} : { epoch });
    return results === STALE ? AGAIN : writtenSeqs(results);
  }

  // The items of the day this call is shown: its family's unit items (a kept unit's own), as many as still fit with what the call reads. An item that would take the
  // item past `MAX_ITEM_READS` is not shown, so the answer cannot ask for a merge that does not fit: the call writes a new item instead.
  #shown(whose: Whose, turns: readonly RecordTurn[], items: readonly JournalItem[]): JournalItem[] {
    const family = familyOf(whose.unit, whose.source);
    const scope = whose.keep ? "own" : "unit";
    let reads = provenanceOf({ scope, turns }).reads;
    const shown: JournalItem[] = [];
    for (const item of items) {
      // A Hub app's words are never shown to the model that writes Sylo's own items, so it cannot answer with the id of one.
      if (item.scope !== scope || fromHubApp(item) || familyOf(item.unit, item.source) !== family) {
        continue;
      }
      const grown = mergeReads(reads, item.reads);
      if (grown.fits) {
        shown.push(item);
        reads = grown.reads;
      }
    }
    return shown;
  }

  // An answer with the id of an item that was shown updates that item; any other adds one. Both rest on what the call was shown.
  #op(whose: Whose, item: ReadItem, target: JournalItem | undefined, at: number, provenance: Provenance): ItemOp {
    const words: ItemWords = { label: item.app === "" ? undefined : item.app, ask: item.ask, done: item.done, state: item.state, n: item.n };
    if (target !== undefined) {
      return { op: "update", id: target.id, words, at: this.#host.now(), reads: provenance.reads };
    }
    return {
      op: "add",
      item: {
        ...words,
        unit: whose.unit,
        day: whose.day,
        at,
        source: whose.source,
        from: [whose.unit.slice(0, MAX_ITEM_FROM_KEY)],
        scope: provenance.scope,
        threads: provenance.threads,
        ...(provenance.window === undefined ? {} : { window: provenance.window }),
        ...(provenance.reads.length === 0 ? {} : { reads: provenance.reads }),
        ...(whose.keep ? { keep: true as const } : {}),
        ...(whose.source.thread === undefined ? {} : { thread: whose.source.thread }),
      },
    };
  }
}

interface Whose {
  readonly unit: string;
  readonly source: WorkSource;
  readonly keep: boolean;
  readonly day: string;
}

// A write that a stretch ended: nothing when the first gave no answer and `AGAIN` when the turns changed; otherwise what the earlier stretches wrote stands, is
// told, and the unit is read again from the first turn that has no answer.
function stopped(written: Written, why: undefined | typeof AGAIN): Written | undefined | typeof AGAIN {
  return why === AGAIN || written.turns === 0 ? why : { ...written, partial: true };
}

/** An item as the model is shown it. */

// The numbers of the items an answer wrote or changed.
function writtenSeqs(results: Awaited<ReturnType<ItemsHost["items"]["batch"]>>): number[] {
  const seqs: number[] = [];
  if (results === undefined || results === STALE) {
    return seqs;
  }
  for (const result of results) {
    if (result.op === "add" && result.added.outcome === "written") {
      seqs.push(seqOf(result.added.item.id));
    } else if (result.op === "update" && result.item !== undefined) {
      seqs.push(seqOf(result.item.id));
    }
  }
  return seqs;
}
