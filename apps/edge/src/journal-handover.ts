// A unit of work whose record stays on the person's computer, handed to their Sylo when it ends (client protocol rule 1076; device-host spec rule 118): the
// host digests a coding session (the person's words, a few short lines of what was done, the last words of each turn; masked and cut there) and sends it as a
// `host_unit`. This desk decides what becomes of one, and answers with one word each: `taken` (written, or already had it), `later` (keys or model away, busy,
// over the hour's room: the host keeps it and sends it again) or `refused` (the person's Remote journal switch is off). One path for any such unit: the item is
// written by Sylo's own model through `JournalItemsDesk.provideWith`, never by the session, and a session steered again after its item was written updates the
// same item (the unit key is `remote:<computer>:<session>`, the computer the host the frame came on, never a name the frame carries).
//
// What this keeps between handovers is ids, numbers and days, never a word (`journal.handover.units` in the object's storage): for each unit the last transcript
// line taken (so a resend is answered `taken` and written once) and the numbers of the items it wrote (so forgetting the computer or the session takes them
// back, with no key). What is logged is a code and a count.
import type { HostUnitFrame, HostUnitOutcome } from "@sylo/protocol/client/frames";
import { clampLine, MAX_ITEM_LABEL } from "@sylo/protocol/client/journal-items";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { ProvidedUnit } from "./journal-items-host.ts";
import { type Log, logEvent } from "./log.ts";

const MARKS_KEY = "journal.handover.units";
const DAY_MS = 24 * 60 * 60_000;
/** The most units remembered, and how long: a unit older than the journal's retention has no items left to take back. */
const MAX_UNITS = 1500;
const KEPT_MS = 400 * DAY_MS;
/** The most items and days remembered for a unit. */
const MAX_SEQS = 200;
const MAX_DAYS = 60;
/** The most handovers written in an hour, so a host that sends many cannot spend the day's model room (rule 1076). */
const PER_HOUR = 20;
/** How far from now a turn's time may be: a handover that waited offline lands in its own day, up to two weeks back, and none is ahead of now. */
const PAST_MS = 14 * DAY_MS;
const FUTURE_MS = 5 * 60_000;

/** What is remembered of a unit: ids, numbers and days. */
interface Mark {
  readonly host: string;
  readonly session: string;
  /** The last transcript line of the host taken. */
  readonly through: number;
  readonly seqs: readonly number[];
  readonly days: readonly string[];
  readonly at: number;
}

export interface HandoverHost {
  /**
   * The person's Remote journal switch (rule 1076): true when they allow a session to write the Journal, false when they do not, undefined while the server
   * has not been told (no device has set it), when nothing is written and the host keeps what it holds.
   */
  readonly journal: () => boolean | undefined;
  /** Whether the computer is still linked: a forgotten, removed or left one has nothing written for it, queued or in flight. */
  readonly linked: (hostId: string) => boolean;
  /** Writes the unit's items; the numbers and days written, or undefined when none was (no keys, no model, no usable answer). */
  readonly provide: (unit: ProvidedUnit) => Promise<{ readonly seqs: readonly number[]; readonly days: readonly string[] } | undefined>;
  /** Takes the items back as an erasure does. */
  readonly withdraw: (ids: readonly string[], days: readonly string[]) => Promise<void>;
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  readonly now: () => number;
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

export const unitKeyOfSession = (host: string, session: string): string => `remote:${host}:${session}`;

export class HandoverDesk {
  readonly #host: HandoverHost;
  readonly #log: Log;
  /** The unit being written now: at most one at a time, so one flooding host cannot queue the object's model calls. */
  #writing: string | undefined;
  #hour: { from: number; count: number } = { from: 0, count: 0 };

  constructor(host: HandoverHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * A host's handover. `hostId` is the host the frame came on, which the server authenticated: the frame is never believed about whose it is. In this order:
   * the switch, what was taken already, whether one is being written, the hour's room, then the write.
   */
  async take(hostId: string, frame: HostUnitFrame): Promise<HostUnitOutcome> {
    try {
      return await this.#take(hostId, frame);
    } catch (error) {
      this.#host.failed(error);
      return "later";
    }
  }

  async #take(hostId: string, frame: HostUnitFrame): Promise<HostUnitOutcome> {
    if (!this.#host.linked(hostId)) {
      this.#log("journal.handover", { outcome: "refused", code: "unlinked" });
      return "refused";
    }
    const switched = this.#host.journal();
    if (switched === false) {
      this.#log("journal.handover", { outcome: "refused", code: "switch" });
      return "refused";
    }
    if (switched === undefined) {
      this.#log("journal.handover", { outcome: "later", code: "switch_unknown" });
      return "later";
    }
    const key = unitKeyOfSession(hostId, frame.session);
    const marks = this.#marks();
    if (frame.through <= (marks[key]?.through ?? 0)) {
      return "taken";
    }
    if (this.#writing !== undefined || !this.#room()) {
      this.#log("journal.handover", { outcome: "later", code: this.#writing === undefined ? "hour" : "busy" });
      return "later";
    }
    this.#writing = key;
    try {
      const now = this.#host.now();
      const source: WorkSource = { app: "remote", by: "app", computer: hostId, session: frame.session };
      const label = clampLine(frame.folder.replace(/\/+$/u, "").split("/").pop() ?? "", MAX_ITEM_LABEL);
      const unit: ProvidedUnit = {
        source,
        ...(label === undefined ? {} : { label }),
        turns: frame.turns.map((turn) => ({
          at: Math.min(Math.max(turn.at, now - PAST_MS), now + FUTURE_MS),
          person: turn.person,
          ...(turn.work === undefined ? {} : { work: turn.work }),
          ...(turn.reply === undefined ? {} : { reply: turn.reply }),
        })),
      };
      const written = await this.#host.provide(unit);
      if (written === undefined) {
        this.#log("journal.handover", { outcome: "later", code: "not_written" });
        return "later";
      }
      // The model call took minutes: the computer may have been forgotten, or the switch turned off, meanwhile. What was just written goes back and is not remembered.
      if (!this.#host.linked(hostId) || this.#host.journal() !== true) {
        await this.#host.withdraw(
          written.seqs.map((seq) => `i${seq}`),
          written.days,
        );
        this.#log("journal.handover", { outcome: "refused", code: "changed_meanwhile" });
        return "refused";
      }
      this.#hour.count += 1;
      this.#remember(key, hostId, frame, written);
      this.#log("journal.handover", { outcome: "taken", items: written.seqs.length });
      return "taken";
    } finally {
      this.#writing = undefined;
    }
  }

  /** The computer was forgotten or unlinked: every item its sessions wrote goes, and what is remembered of them. Says how many units. */
  async forgetHost(hostId: string): Promise<number> {
    return this.#forget((mark) => mark.host === hostId);
  }

  /** A session of one computer was forgotten: its items go, and no other computer's session of the same id is touched. Says how many units. */
  async forgetSession(hostId: string, session: string): Promise<number> {
    return this.#forget((mark) => mark.host === hostId && mark.session === session);
  }

  async #forget(match: (mark: Mark) => boolean): Promise<number> {
    const marks = this.#marks();
    const gone = Object.entries(marks).filter(([, mark]) => match(mark));
    if (gone.length === 0) {
      return 0;
    }
    await this.#host.withdraw(
      [...new Set(gone.flatMap(([, mark]) => mark.seqs))].map((seq) => `i${seq}`),
      [...new Set(gone.flatMap(([, mark]) => mark.days))],
    );
    const rest = { ...marks };
    for (const [key] of gone) {
      delete rest[key];
    }
    this.#host.kv.put(MARKS_KEY, rest);
    this.#log("journal.handover", { outcome: "forgotten", units: gone.length });
    return gone.length;
  }

  #room(): boolean {
    const now = this.#host.now();
    if (now - this.#hour.from >= 60 * 60_000) {
      this.#hour = { from: now, count: 0 };
    }
    return this.#hour.count < PER_HOUR;
  }

  #remember(key: string, host: string, frame: HostUnitFrame, written: { readonly seqs: readonly number[]; readonly days: readonly string[] }): void {
    const marks = this.#marks();
    const before = marks[key];
    const now = this.#host.now();
    const next: Record<string, Mark> = {
      ...marks,
      [key]: {
        host,
        session: frame.session,
        through: Math.max(frame.through, before?.through ?? 0),
        seqs: [...new Set([...(before?.seqs ?? []), ...written.seqs])].slice(-MAX_SEQS),
        days: [...new Set([...(before?.days ?? []), ...written.days])].slice(-MAX_DAYS),
        at: now,
      },
    };
    this.#host.kv.put(MARKS_KEY, bounded(next, now));
  }

  #marks(): Record<string, Mark> {
    const kept = this.#host.kv.get(MARKS_KEY);
    return typeof kept === "object" && kept !== null && !Array.isArray(kept) ? { ...(kept as Record<string, Mark>) } : {};
  }
}

// The newest marks within retention and the cap.
function bounded(marks: Record<string, Mark>, now: number): Record<string, Mark> {
  const fresh = Object.entries(marks).filter(([, mark]) => now - mark.at <= KEPT_MS);
  return Object.fromEntries(fresh.sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_UNITS));
}
