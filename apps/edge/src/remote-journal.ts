// The Remote half of the journal (journal design B1 and B5): one item for each coding run or session for each day, made from what a host reports
// (`host_code`), never from a transcript. The transcript stays on the computer and is not copied; an item holds only the words the desk already
// holds: the first line of the prompt that started the unit (`ask`), the program's last words when a run ends (`done`), and where it was
// (`refs`). Searching and reading a transcript is `sylo remote search` and `read --at`, on the computer.
//
// This file is a seam. The journal's item store (slice J2) is not on main when this lands, so nothing here writes anywhere: `RemoteDesk` reports
// each event to a `RemoteJournalSink`, and J2 supplies the sink that seals items with the thread's other records (an erased session drops its
// items, "Forget this session" too). `RemoteDayItems` is the usual sink: it folds events into items and hands each updated item to `put`, which is
// J2's store write. The shape of `RemoteJournalItem` is the design's `JournalItem` for `kind: "remote"`; when J2 lands its type, this one is
// replaced by an import and the functions below keep their names.
import { remoteSource, type WorkSource } from "@sylo/protocol/client/work-source";
import type { RemoteState } from "./remote.ts";

/** How a day's work for a unit ended up, as the journal words it. */
export type RemoteItemState = "done" | "failed" | "stopped" | "going" | "waiting";

/** The most code points of the person's first line the item keeps, and of the program's last words. */
export const ASK_POINTS = 280;
export const DONE_POINTS = 400;

/** What a host reported of one run or session, as the desk saw it: the unit's first line, where it is, and the last words when a run ended. */
export interface RemoteJournalReport {
  /** When the desk got it (epoch milliseconds). */
  readonly at: number;
  readonly hostId: string;
  /** The computer's name as the person knows it, when it has one. */
  readonly computer?: string;
  /** A run your Sylo started, or a session the person started at the computer: exactly one. */
  readonly run?: string;
  readonly session?: string;
  /** The first line of the prompt that started the unit. The person's own words, or a program's. */
  readonly title: string;
  /** In `~/` form. */
  readonly folder: string;
  readonly state: RemoteState;
  /** The program's exit code, said only of a run that ended. */
  readonly exit?: number;
  /** The program's last words, already masked and cut by the host, said only with a run's `result`. */
  readonly text?: string;
}

/** The design's `JournalItem` for a Remote unit: `Remote · <computer> · <folder>` in the person's day. */
export interface RemoteJournalItem {
  /** `remote:<run or session>:<day>`: the same unit on the same day is the same item, so it is updated, never appended. */
  readonly id: string;
  readonly at: number;
  readonly day: string;
  readonly kind: "remote";
  /** Where it came from: the one record every item names (`remoteSource`), so what the journal says of its origin is read from it and from no shape of its own. */
  readonly source: WorkSource;
  readonly ask?: string;
  readonly done?: string;
  readonly state: RemoteItemState;
  /** The computer's name as the person knows it, to show; its id is `source.computer`. */
  readonly computer?: string;
  /** `~/` form: the item reads "Remote · <computer> · <last folder name>". */
  readonly folder: string;
}

/** Where the desk reports; J2 supplies the one that stores items. */
export interface RemoteJournalSink {
  report(report: RemoteJournalReport): void | Promise<void>;
}

/** The sink while no journal is wired: reports go nowhere. */
export const NO_JOURNAL: RemoteJournalSink = Object.freeze({ report: () => undefined });

/** `text` cut to `points` code points on a code point, with an ellipsis, as one line. */
function line(text: string, points: number): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  const all = Array.from(flat);
  return all.length <= points ? flat : `${all.slice(0, points - 1).join("")}…`;
}

function itemState(state: RemoteState, exit: number | undefined): RemoteItemState {
  if (state === "ended") {
    if (exit === undefined) {
      return "stopped";
    }
    return exit === 0 ? "done" : "failed";
  }
  return state === "working" ? "going" : "waiting";
}

const askOf = (title: string): string | undefined => (title.trim() === "" ? undefined : line(title, ASK_POINTS));
const doneOf = (text: string | undefined): string | undefined => (text === undefined || text.trim() === "" ? undefined : line(text, DONE_POINTS));

/** A unit that ended on this day stays ended on it: a late report of an earlier state does not bring it back. */
function stateAfter(prior: RemoteJournalItem | undefined, report: RemoteJournalReport): RemoteItemState {
  const over = prior?.state === "done" || prior?.state === "failed" || prior?.state === "stopped";
  return over && report.state !== "ended" ? prior.state : itemState(report.state, report.exit);
}

/**
 * The item for a unit on `day` after `report`: `prior` is the unit's item for that day when there is one. The ask is the first line the unit
 * began with and stays as it was; the done words are the program's last words and change only when a later report brings new ones; the state
 * and time follow the latest report. A report of an earlier time than the item's leaves it as it was (a replay after a reconnect).
 */
export function remoteDayItem(prior: RemoteJournalItem | undefined, report: RemoteJournalReport, day: string): RemoteJournalItem {
  const unit = report.run ?? report.session;
  if (unit === undefined) {
    throw new Error("a remote journal report names neither a run nor a session");
  }
  if (prior !== undefined && report.at < prior.at) {
    return prior;
  }
  const ask = prior?.ask ?? askOf(report.title);
  const done = doneOf(report.text) ?? prior?.done;
  const state = stateAfter(prior, report);
  return {
    id: `remote:${unit}:${day}`,
    at: report.at,
    day,
    kind: "remote",
    source: remoteSource(report.hostId, unit),
    ...(ask === undefined ? {} : { ask }),
    ...(done === undefined ? {} : { done }),
    state,
    ...(report.computer === undefined ? {} : { computer: report.computer }),
    folder: report.folder,
  };
}

/** The most items an accumulator keeps for folding: a unit's item for its day, newest days last. Past it the oldest go (the store keeps them). */
const MAX_KEPT = 200;

/**
 * The usual sink: folds reports into one item for each unit for each day and hands the updated item to `put`. `dayOf` is the person's day for an
 * instant (the journal's own, in their zone). A failure of `put` is the store's to log; it never reaches the desk.
 */
export class RemoteDayItems implements RemoteJournalSink {
  readonly #items = new Map<string, RemoteJournalItem>();
  readonly #dayOf: (at: number) => string | Promise<string>;
  readonly #put: (item: RemoteJournalItem) => void | Promise<void>;

  constructor(dayOf: (at: number) => string | Promise<string>, put: (item: RemoteJournalItem) => void | Promise<void>) {
    this.#dayOf = dayOf;
    this.#put = put;
  }

  async report(report: RemoteJournalReport): Promise<void> {
    const unit = report.run ?? report.session;
    if (unit === undefined) {
      return;
    }
    const day = await this.#dayOf(report.at);
    const key = `${unit}:${day}`;
    const prior = this.#items.get(key);
    const item = remoteDayItem(prior, report, day);
    if (item === prior) {
      return;
    }
    this.#items.delete(key);
    this.#items.set(key, item);
    for (const oldest of this.#items.keys()) {
      if (this.#items.size <= MAX_KEPT) {
        break;
      }
      this.#items.delete(oldest);
    }
    // A report that changes nothing the item says (the same state again) is not written again.
    if (prior === undefined || prior.state !== item.state || prior.done !== item.done || prior.ask !== item.ask) {
      await this.#put(item);
    }
  }

  /** Forgets a unit's items, as "Forget this session" does in the store. */
  forget(unit: string): void {
    for (const key of [...this.#items.keys()]) {
      if (key.startsWith(`${unit}:`)) {
        this.#items.delete(key);
      }
    }
  }
}
