// The Journal's items and period summaries on the wire (client protocol, rules 1046 to 1050): `journal_items_get` and `journal_period_get`, each answered
// on its own connection with exactly one of `journal_items`, `journal_period` and `journal_result`. Reading needs the `core` key, so the checks run in
// the order of rule 324: no keys, then the minute's ops, then whether there is such a day, then whether it can be read. Both are reads: asking again
// changes nothing, and a period that was never made is made in the background and told by `journal_changed`, never waited on. What is logged of a read
// is its kind, outcome and code, never a day or a key.
//
// What an answer holds is the person's content: it goes to the connection that asked and to no device host.

import { addedCounts, type JournalItemStore, wireItem, wireSummary } from "@sylo/loop/journal-items-store";
import { partsOf, spanOf } from "@sylo/loop/journal-periods";
import type { JournalCode, ServerFrame } from "@sylo/protocol/client/frames";
import {
  type DayCount,
  type JournalItemsFrame,
  type JournalItemsGetFrame,
  type JournalPeriodFrame,
  type JournalPeriodGetFrame,
  journalItemSchema,
  journalItemsFrameSchema,
  journalPeriodFrameSchema,
  liveLineSchema,
  MAX_ITEMS_PAGE,
  type PeriodPart,
  type PeriodState,
  type PeriodSummaryWire,
} from "@sylo/protocol/client/journal-items";
import type { JournalItemsDesk } from "./journal-items-desk.ts";
import { type Log, logEvent } from "./log.ts";
import type { Allowance } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

export interface JournalItemsWireHost {
  readonly items: JournalItemStore;
  readonly desk: Pick<JournalItemsDesk, "liveLines" | "opened" | "request">;
  /** The person's local day at a time (rule 313). */
  readonly dayOf: (at: number) => Promise<string>;
  readonly now: () => number;
  /** Whether the `core` key is held. */
  readonly ready: () => boolean;
  /** The minute's ops for the person (rule 150). */
  readonly ops: Allowance;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** Something failed that the person can't see, for the error tracker: never a day or a word. */
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

type Answer = JournalItemsFrame | JournalPeriodFrame | "unknown";

export class JournalItemsWire {
  readonly #host: JournalItemsWireHost;
  readonly #log: Log;

  constructor(host: JournalItemsWireHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** A device asks for a day's items, oldest first, a page at a time (rule 1046). */
  async day(socket: WebSocket, frame: JournalItemsGetFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "items", () => this.#items(frame));
  }

  /** A device asks for a week, month or year (rule 1048). */
  async period(socket: WebSocket, frame: JournalPeriodGetFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "period", () => this.#period(frame));
  }

  async #answer(socket: WebSocket, opId: string, op: "items" | "period", read: () => Promise<Answer>): Promise<void> {
    let code: JournalCode | undefined;
    let answer: ServerFrame | undefined;
    if (!this.#host.ready()) {
      code = "no_keys";
    } else if (!this.#host.ops.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        const made = await read();
        if (made === "unknown") {
          code = "unknown";
        } else {
          answer = made;
        }
      } catch (error) {
        if (error instanceof SealedStoreLocked) {
          code = "no_keys";
        } else {
          this.#host.failed(error);
          code = "unavailable";
        }
      }
    }
    this.#log("journal.items.read", { op, outcome: code === undefined ? "answered" : "refused", ...(code === undefined ? {} : { code }) });
    this.#host.sendTo(socket, answer ?? { type: "journal_result", opId, code: code ?? "unavailable" });
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  // A day's items, oldest first. Today always answers, so what is still going shows before any item is written; any other day with no item is unknown.
  async #items(frame: JournalItemsGetFrame): Promise<Answer> {
    const { items, desk } = this.#host;
    const today = await this.#host.dayOf(this.#host.now());
    const first = frame.after === undefined;
    if (first) {
      // Looking at the Journal is the "ensure closed periods" check: key reads, never waited for.
      desk.opened();
    }
    const page = await items.forDay(frame.day, frame.after, MAX_ITEMS_PAGE);
    const live = first && frame.day === today ? await desk.liveLines() : [];
    if (first && frame.day !== today && page.items.length === 0) {
      return "unknown";
    }
    const kept = first ? await items.period("day", frame.day) : undefined;
    const stale = kept === undefined ? false : (await items.periodLines("day", frame.day, frame.day))[0]?.stale === true;
    if (first && frame.day !== today && (kept === undefined || stale)) {
      // A past day's summary that is missing or stale, however long ago (the alarm's look-back is two weeks), is made in the background; the page is not held for it.
      await desk.request({ kind: "day", key: frame.day }).catch(() => undefined);
    }
    // Each item and line is checked on its own: one that doesn't make an item is left out and reported, so a stored item that no longer fits the wire (a field
    // a later version added, a word cut wrong) costs the person that row and never the whole day.
    const sendable = this.#sendable(page.items.map(wireItem), journalItemSchema, "item");
    const lines = this.#sendable(live, liveLineSchema, "live");
    const checked = journalItemsFrameSchema.safeParse({
      type: "journal_items",
      opId: frame.opId,
      day: frame.day,
      items: sendable,
      more: page.more,
      ...(kept === undefined ? {} : { summary: wireSummary(kept, stale) }),
      ...(lines.length === 0 ? {} : { live: lines }),
    });
    if (!checked.success) {
      throw new Error("the journal's items don't make a page");
    }
    return checked.data;
  }

  // The entries that pass `schema`, in order. What fails is counted in the log (never what it held) and reported once, so the cause is found and the rest is shown.
  #sendable<T>(
    entries: readonly unknown[],
    schema: { readonly safeParse: (value: unknown) => { readonly success: boolean; readonly data?: T } },
    what: "item" | "live",
  ): T[] {
    const kept: T[] = [];
    let dropped = 0;
    for (const entry of entries) {
      const checked = schema.safeParse(entry);
      if (checked.success && checked.data !== undefined) {
        kept.push(checked.data);
      } else {
        dropped += 1;
      }
    }
    if (dropped > 0) {
      this.#log("journal.items.read", { op: "items", outcome: "dropped", code: what, count: dropped });
      this.#host.failed(new Error(`the journal left out ${dropped} ${what} that didn't fit the wire`));
    }
    return kept;
  }

  // A week, month or year: its summary when it has one, the days that hold items and the layer below it. One that was never made is asked for, never waited on.
  async #period(frame: JournalPeriodGetFrame): Promise<Answer> {
    const { items, desk } = this.#host;
    const { from, to } = spanOf(frame.kind, frame.key);
    const days = await items.counts(from, to);
    const state: PeriodState = await desk.request({ kind: frame.kind, key: frame.key });
    const kept = await items.period(frame.kind, frame.key);
    const summary: PeriodSummaryWire | undefined =
      state === "ready" && kept !== undefined ? wireSummary(kept, (await items.periodLines(frame.kind, frame.key, frame.key))[0]?.stale === true) : undefined;
    const parts = await this.#parts(frame, days);
    const checked = journalPeriodFrameSchema.safeParse({
      type: "journal_period",
      opId: frame.opId,
      kind: frame.kind,
      key: frame.key,
      state: summary === undefined && state === "ready" ? "none" : state,
      ...(summary === undefined ? {} : { summary }),
      // A year says its apps in its months (the parts): its days would not fit a frame with them.
      days: frame.kind === "year" ? days.map(({ apps: _apps, ...rest }) => rest) : [...days],
      parts,
    });
    if (!checked.success) {
      throw new Error("the journal's period doesn't make a period");
    }
    return checked.data;
  }

  // The layer below a period: each part's count, its days' groups and apps added, and the headline of its summary when it has one.
  async #parts(frame: JournalPeriodGetFrame, days: readonly DayCount[]): Promise<PeriodPart[]> {
    const parts: PeriodPart[] = [];
    for (const part of partsOf(frame.kind, frame.key)) {
      const span = spanOf(part.kind, part.key);
      const { count, groups, apps } = addedCounts(days.filter((day) => day.day >= span.from && day.day <= span.to));
      const headline = count === 0 ? undefined : (await this.#host.items.period(part.kind, part.key))?.headline;
      parts.push({
        kind: part.kind,
        key: part.key,
        count,
        ...(count === 0 ? {} : { groups }),
        ...(apps === undefined ? {} : { apps }),
        ...(headline === undefined ? {} : { headline }),
      });
    }
    return parts;
  }
}
