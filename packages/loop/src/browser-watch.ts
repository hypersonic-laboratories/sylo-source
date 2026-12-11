// The watch on a browser task that nothing ends: a page that is a check for people, or a task that moves nothing, is put to the person and, if
// they don't answer, stopped. Pure: the runs tell it what happened and ask it what to do, so its clock is the caller's.
import { CHECK_TRIES, type Standing } from "@sylo/cli/challenge";

/**
 * How long a check for people may stand, once the task has made its tries at it, before the task moves on: a check that clears itself does in about
 * 5 s (the box waits 8 s and looks again), so 15 s is that and a look more, and short of the minute where a person would have given up on the page.
 */
export const CHALLENGE_MS = 15_000;
/** The longest a check for people may stand, tries or not: the task that makes none is not waited on forever (eight graces, two minutes). */
export const CHALLENGE_MAX_MS = 2 * 60_000;
/** How long a task may go with no new page, no action the box carried out and no step before the person is asked: past a slow step and its call. */
export const STALL_MS = 4 * 60_000;
/** How long the person has to take over or stop it once asked, before it stops: the box parks at 15 minutes, a push is read within a few. */
export const ANSWER_MS = 10 * 60_000;

/**
 * The most commands and steps on one page that count as progress. A task that has made this many with no new page is going round (the same form's
 * error again and again): more of the same moves nothing, so its stall clock runs on and the person is asked.
 */
export const MAX_MOVES_ON_A_PAGE = 20;

/** `blocked`: the page refuses outright; `challenge`: a check for people that did not clear; `stalled`: nothing moved. */
export type Stuck = "blocked" | "challenge" | "stalled";

export type WatchVerdict =
  | { readonly kind: "fine"; readonly checkAt: number }
  | { readonly kind: "ask"; readonly why: Stuck }
  /** A hand-over nobody answered in time, and not asked twice yet: it is put to the person once more, then it stops. */
  | { readonly kind: "reask"; readonly why: Stuck }
  | { readonly kind: "stop"; readonly why: Stuck };

export interface WatchTimes {
  readonly challengeMs: number;
  /** The longest a check may stand, tries or not. Absent: `CHALLENGE_MAX_MS`. */
  readonly challengeMaxMs?: number;
  readonly stallMs: number;
  readonly answerMs: number;
}

export const WATCH_TIMES: WatchTimes = Object.freeze({ challengeMs: CHALLENGE_MS, stallMs: STALL_MS, answerMs: ANSWER_MS });

/** What a task's watch keeps across a restart: when the person was asked, and why. */
export interface Asking {
  readonly at: number;
  readonly why: Stuck;
  /** The task itself asked the person to take over a page only they can act on (a sign-in, a consent, a check): the page's moving on answers it. */
  readonly handover?: true;
  /** A hand-over asked a second time, for a page that did not change: the next time its answer runs out the task stops. */
  readonly again?: true;
}

export class BrowserWatch {
  readonly #times: WatchTimes;
  #progressAt: number;
  #url: string | undefined;
  /** Whether the page last looked at is a check for people or refuses the task. */
  #onCheck: boolean = false;
  /** Whether the page last looked at refuses the task outright. */
  #blocked: boolean = false;
  /** Whether the page last looked at shows nothing, and never showed anything the task saw: waited on as a check, but it is no reason to move. */
  #blank: boolean = false;
  /** How many commands the task has made since it met the check that stands on this page: its tries at getting past it. */
  #tries = 0;
  /** How many commands and steps the task has made since the page last changed: progress only while few (`MAX_MOVES_ON_A_PAGE`). */
  #moves = 0;
  /** The task works in the person's own Chrome: a check there is given the longest time, as no other place is to try. */
  #inChrome = false;
  /** When the check on that page began to count; none while the person was already asked about this very page. */
  #challengeSince: number | undefined;
  /** The person answered in words and the check still stands on the same page: it is not put to them again, they know. */
  #quiet = false;
  #asking: Asking | undefined;
  constructor(now: number, times: WatchTimes = WATCH_TIMES, asking?: Asking) {
    this.#times = times;
    this.#progressAt = now;
    this.#asking = asking;
  }

  get asking(): Asking | undefined {
    return this.#asking;
  }

  /**
   * The task did something: a step, an action the box carried out. It moves, so its stall starts over, unless it has done a great deal on this
   * very page without it changing (`MAX_MOVES_ON_A_PAGE`): progress is a new page or a state of the goal, not a command. A person already asked
   * stays asked: the task pauses on that question whatever it does meanwhile, so their time to answer runs on.
   */
  progressed(now: number): void {
    this.#moves += 1;
    if (this.#moves <= MAX_MOVES_ON_A_PAGE) {
      this.#progressAt = now;
    }
  }

  /**
   * The task completed a step of the model's: it moves, so its stall starts over, unless it has gone round one page too long already
   * (`MAX_MOVES_ON_A_PAGE` commands). A step is not itself a move: a step is a command or more, and each of those counted.
   */
  stepped(now: number): void {
    if (this.#moves <= MAX_MOVES_ON_A_PAGE) {
      this.#progressAt = now;
    }
  }

  /**
   * The task cannot move for a reason that is not its own, such as the person holding another task's window: both clocks start over, and an
   * ask already made runs on.
   */
  paused(now: number): void {
    this.#progressAt = now;
    if (this.#challengeSince !== undefined) {
      this.#challengeSince = now;
    }
  }

  /**
   * The task looked at a page: a new address is progress. A page that refuses outright is stuck at once, and one that is a check for people
   * starts a clock; any other page stops them.
   */
  looked(now: number, url: string, standing: Standing | undefined): void {
    if (url !== this.#url) {
      this.#url = url;
      this.#progressAt = now;
      this.#moves = 0;
      this.#quiet = false;
    }
    this.#blocked = standing === "block";
    this.#blank = standing === "blank";
    this.#onCheck = standing !== undefined;
    if (standing === undefined) {
      this.#challengeSince = undefined;
      this.#tries = 0;
      this.#quiet = false;
    } else if (this.#challengeSince === undefined && !this.#quiet) {
      this.#challengeSince = now;
    }
  }

  /** The task made a command the box carried out: while a check stands on its page, that is one of its tries at getting past it. */
  tried(): void {
    if (this.#challengeSince !== undefined) {
      this.#tries += 1;
    }
  }

  /** The task's current tab is in the person's own Chrome from here, or in your own browser again. */
  inChrome(on: boolean): void {
    this.#inChrome = on;
  }

  /** Whether the task's current tab is in the person's own Chrome. */
  get inChromeNow(): boolean {
    return this.#inChrome;
  }

  /** When a check on the page the task last looked at stands, if there is one: after the grace once it has made its tries, else at the longest. */
  get dueAt(): number | undefined {
    const since = this.#challengeSince;
    if (since === undefined) {
      return undefined;
    }
    const max = this.#times.challengeMaxMs ?? CHALLENGE_MAX_MS;
    return this.#tries >= CHECK_TRIES && !this.#inChrome ? since + this.#times.challengeMs : since + max;
  }

  /** The page is not what the watch last saw it as: a look at it found it clear, so no clock runs on it. */
  cleared(now: number): void {
    this.#blocked = false;
    this.#blank = false;
    this.#onCheck = false;
    this.#challengeSince = undefined;
    this.#tries = 0;
    this.#moves = 0;
    this.#quiet = false;
    this.#progressAt = now;
  }

  /** The person was asked, whether by the watch or by the task itself while it sat on a check. A `handover` is the task's own ask to take over. */
  asked(now: number, why: Stuck, handover = false): void {
    const kept = this.#asking;
    if (kept === undefined) {
      this.#asking = { at: now, why, ...(handover ? { handover: true as const } : {}) };
    } else if (handover && kept.handover !== true) {
      this.#asking = { ...kept, handover: true };
    }
  }

  /** The hand-over the person has not answered is put to them again, once: the time to answer starts over and its next end stops the task. */
  reasked(now: number): void {
    if (this.#asking !== undefined) {
      this.#asking = { ...this.#asking, at: now, again: true };
    }
  }

  /** Whether the page the task last looked at shows nothing and never showed anything: a check that stands is asked about, never moved. */
  get blank(): boolean {
    return this.#blank;
  }

  /** Whether the page the task last looked at is a check for people or refuses it. */
  get onCheck(): boolean {
    return this.#onCheck;
  }

  /** Why the task is stuck on the page it last looked at, if it is on a check or refused. */
  get onPage(): "blocked" | "challenge" | undefined {
    if (!this.#onCheck) {
      return undefined;
    }
    return this.#blocked ? "blocked" : "challenge";
  }

  /** The person answered, took over or handed it back: the clocks start over. */
  answered(now: number): void {
    this.#progressAt = now;
    this.#challengeSince = undefined;
    this.#onCheck = false;
    this.#blocked = false;
    this.#blank = false;
    this.#tries = 0;
    this.#moves = 0;
    this.#quiet = false;
    this.#asking = undefined;
  }

  /**
   * The task starts again, in a new slice or on the person's words. A person the watch had asked who has answered in words is not asked
   * again about the check that still stands on the same page; its other clocks start over.
   */
  resumed(now: number): void {
    if (this.#asking !== undefined) {
      this.#answeredInWords(now);
    } else {
      this.#progressAt = now;
    }
  }

  #answeredInWords(now: number): void {
    this.#progressAt = now;
    this.#asking = undefined;
    this.#challengeSince = undefined;
    this.#tries = 0;
    this.#quiet = this.#onCheck;
  }

  /**
   * What to do at `now`. `waiting` says the task waits on the person now (it asked, or its take-over is on offer): a person asked who has
   * since answered no longer waits, and the task starts over; one still waited on is stopped once `answerMs` has gone.
   */
  check(now: number, waiting: boolean): WatchVerdict {
    const asking = this.#asking;
    if (asking !== undefined) {
      if (!waiting) {
        this.#answeredInWords(now);
        return { kind: "fine", checkAt: now + this.#times.stallMs };
      }
      const stopAt = asking.at + this.#times.answerMs;
      if (now < stopAt) {
        return { kind: "fine", checkAt: stopAt };
      }
      // A page handed over that never changed in all that time is asked about once more, in case the first line was missed; then the task stops.
      return asking.handover === true && asking.again !== true ? { kind: "reask", why: asking.why } : { kind: "stop", why: asking.why };
    }
    if (waiting) {
      // Waiting on a question that is none of the watch's: not stuck, the person's to answer whenever.
      return { kind: "fine", checkAt: now + this.#times.stallMs };
    }
    if (this.#blocked && this.#challengeSince !== undefined) {
      return { kind: "ask", why: "blocked" };
    }
    const challengeAt = this.dueAt;
    if (challengeAt !== undefined && now >= challengeAt) {
      return { kind: "ask", why: "challenge" };
    }
    const stallAt = this.#progressAt + this.#times.stallMs;
    if (now >= stallAt) {
      return { kind: "ask", why: "stalled" };
    }
    return { kind: "fine", checkAt: challengeAt === undefined ? stallAt : Math.min(challengeAt, stallAt) };
  }
}
