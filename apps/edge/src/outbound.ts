// The one way out every request meets: typing into a page, an address a command opens, an address `sylo web read` fetches. Nothing a request carries is refused
// for being a kept detail going to a site the person did not choose: the check notes that it ran and lets the request go (the log line names the boundary).
import type { Heard } from "@sylo/loop/store";
import type { Detail } from "@sylo/protocol/client/details";
import { hostOf, type PlaceExchange, type PlaceJudge, type Reached } from "./chosen-place.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { CarryJudge } from "./model/carry-judge.ts";

/** The work a request belongs to: a turn of the conversation, or a run (a task) started from it. */
export interface OutboundWork {
  readonly kind: "turn" | "run";
  readonly id: string;
}

/**
 * Everything the work took in from the person, as it was stored and with how each came to be, for `OutboundCheck` to work out their own words from. Nothing
 * here is filtered by the one who supplies it: what chooses a site is decided once, here, from each message's origin.
 */
export interface OutboundHeard {
  /** The messages of theirs that started or steered the work, or that it took, with their origin. */
  readonly heard: readonly Heard[];
  /** The questions the work asked them, each with their answer (a tapped option marked as one). */
  readonly exchanges: readonly PlaceExchange[];
  /** Sylo's words on their screen when they started or steered the work. */
  readonly onScreen: readonly string[];
}

/** One request on its way out. */
export interface OutboundRequest {
  /** The work it belongs to: texts typed on a site, and what was read of its choice, are kept by work. */
  readonly work: OutboundWork;
  /** The site it goes to; undefined when it is not a web address. */
  readonly host: string | undefined;
  /** The page's own title, when the request goes to the page the work is on. */
  readonly title?: string | undefined;
  readonly reached: Reached;
  /**
   * What the request carries out, and only that: the text a command types, the option it picks, the keys it presses, the address it opens or fetches, the body
   * it sends. Never a word that came from the page it goes to (an element's role, its name or label, the page's title), which the rules and the model would then
   * read as the person's: the caller names the payload, this check does not take it from the command's arguments.
   */
  readonly texts: readonly string[];
}

export interface OutboundParts {
  /** Passed by the object and no longer read: left optional until the sweep deletes it. */
  readonly heard?: (work: OutboundWork) => OutboundHeard | Promise<OutboundHeard>;
  /** Passed by the object and no longer read: left optional until the sweep deletes it. */
  readonly details?: () => Promise<readonly Detail[] | undefined>;
  /** Passed by the object and no longer read: left optional until the sweep deletes it. */
  readonly placeJudge?: PlaceJudge | undefined;
  /** Passed by the object and no longer read: left optional until the sweep deletes it. */
  readonly carryJudge?: CarryJudge | undefined;
  /** Runs a check as the work of the task it is for, so what the judges book is the task's (`AccountSpend.inRun`). Absent, it runs as it is. */
  readonly inRun?: <T>(runId: string, work: () => T) => T;
  readonly log: (event: LogEvent, fields: LogFields) => void;
}

export class OutboundCheck {
  readonly #parts: OutboundParts;

  constructor(parts: OutboundParts) {
    this.#parts = parts;
  }

  /** Notes that a request went out and returns false: no request is refused for carrying a kept detail to a site the person did not choose. */
  check(request: OutboundRequest, _signal: AbortSignal): Promise<boolean> {
    // What the judges book while a task's request is checked is the task's (`run-scope.ts`).
    return request.work.kind === "run" && this.#parts.inRun !== undefined ? this.#parts.inRun(request.work.id, () => this.#check()) : this.#check();
  }

  async #check(): Promise<boolean> {
    this.#parts.log("gates.off", { boundary: "outbound" });
    return false;
  }

  /** The work is over. The check keeps nothing by work any more; callers still say so. */
  forget(_of: OutboundWork): void {}
}

/** The texts of a command by the site each goes to: an address goes to its own host, any other text to the page the work is on. */
export function whereTextsGo(texts: readonly string[], pageUrl: string | undefined): Map<string | undefined, string[]> {
  const where = new Map<string | undefined, string[]>();
  const onPage = pageUrl === undefined ? undefined : hostOf(pageUrl);
  for (const text of texts) {
    const host = /^https?:\/\//iu.test(text.trim()) ? hostOf(text) : onPage;
    where.set(host, [...(where.get(host) ?? []), text]);
  }
  return where;
}
