// Pages `sylo web read` reads in the person's browser box (the browser-box spec, rules 64 to 66): the box brought up for the read when none
// runs, on its idle tail and without the person's logins, then one `read` call, which waits behind a browser task's calls at most its own
// budget. Everything per person lives in this instance and the box's own; the module holds no state.
import { CommandError } from "@sylo/cli/command";
import { type BrowserAnswer, type BrowserReads, type HostCallOptions, NEEDS_BROWSER } from "@sylo/cli/context";
import { SLICE_ROOM_MS, type Work } from "@sylo/loop/hosts";
import { BUDGET_GRACE_MS, boxCallBudgetMs } from "@sylo/protocol/box/ops";
import type { BoxBridge } from "../box-host.ts";
import type { Log } from "../log.ts";
import type { RunWork } from "../run-work.ts";
import type { BoxStatus } from "./life.ts";

/** How long a read waits for a box to come up: most cold starts take 4 to 33 seconds, and a start that takes longer goes on for the next. */
export const READ_START_WAIT_MS = 40_000;

export interface BoxReadsParts {
  readonly box: { readStarted(app?: string): Promise<BoxStatus> };
  readonly bridge: Pick<BoxBridge, "browser" | "ended">;
  readonly log: Log;
  now(): number;
  /** How long a read waits for the box to come up; `READ_START_WAIT_MS` when absent. */
  readonly startWaitMs?: number;
  /** A read's budget, from when it is made; the op's base budget when absent. */
  readonly budgetMs?: number;
}

/** Where a read is made: a turn or a run, and the end of the slice it runs in, which its call must end before. */
export interface ReadPlace {
  readonly origin: Work["origin"];
  /** The work of the run that makes the read; none for a turn's, which is the person's own. The read is a hold of the box for its tail, the work's app's when it has one (`BoxLife.readStarted`). */
  readonly work?: Pick<RunWork, "app">;
  sliceEndsAt(): number | undefined;
}

export class BoxReads {
  readonly #parts: BoxReadsParts;
  #reads = 0;

  constructor(parts: BoxReadsParts) {
    this.#parts = parts;
  }

  /** The reads a turn or a run makes. */
  reads(place: ReadPlace): BrowserReads {
    return { read: (url, options) => this.#read(url, place, options) };
  }

  async #read(url: string, place: ReadPlace, options: HostCallOptions): Promise<BrowserAnswer> {
    const startedAt = this.#parts.now();
    const status = await this.#boxUp(options.signal, place.work?.app);
    if (status.state !== "running") {
      this.#parts.log("box.read", { outcome: status.state === "failed" ? status.code : status.state, ms: this.#parts.now() - startedAt });
      // No box where this Sylo runs, or not yet: answered as a host without a box answers, which `sylo web read` tells apart.
      throw status.state === "failed" ? unreachable() : new CommandError(NEEDS_BROWSER);
    }
    this.#reads += 1;
    const madeAt = this.#parts.now();
    const budgetMs = this.#parts.budgetMs ?? boxCallBudgetMs("read", {}) ?? 0;
    // The call's budget runs from now, as the box counts a wait in its own line: one that waits behind a task's calls is sent with what's
    // left, or not at all past it.
    const work: Work = {
      id: `box-read-${this.#reads}`,
      origin: place.origin,
      sliceEndsAt: () => Math.min(place.sliceEndsAt() ?? Number.POSITIVE_INFINITY, madeAt + budgetMs + SLICE_ROOM_MS),
      asking: () => undefined,
    };
    const late = AbortSignal.timeout(budgetMs + BUDGET_GRACE_MS);
    try {
      const answer = await this.#parts.bridge
        .browser(work)
        .call({ op: "read", args: { url } }, { ...options, signal: AbortSignal.any([options.signal, late]) });
      this.#parts.log("box.read", {
        outcome: answer.outcome,
        ...(answer.outcome === "refused" || answer.outcome === "failed" ? { code: answer.code } : {}),
        ms: this.#parts.now() - startedAt,
      });
      return answer;
    } catch (error) {
      if (late.aborted && !options.signal.aborted) {
        this.#parts.log("box.read", { outcome: "busy", ms: this.#parts.now() - startedAt });
        throw busy();
      }
      throw error;
    } finally {
      this.#parts.bridge.ended(work.id);
    }
  }

  // The box up, started for the read when none runs; a start that takes too long goes on for the next read, and this one says so.
  async #boxUp(signal: AbortSignal, app: string | undefined): Promise<BoxStatus> {
    signal.throwIfAborted();
    const gaveUp = Promise.withResolvers<"starting">();
    const timer = setTimeout(() => gaveUp.resolve("starting"), this.#parts.startWaitMs ?? READ_START_WAIT_MS);
    const stopped = (): void => gaveUp.reject(signal.reason);
    signal.addEventListener("abort", stopped, { once: true });
    try {
      const waited = await Promise.race([this.#parts.box.readStarted(app), gaveUp.promise]);
      if (waited === "starting") {
        this.#parts.log("box.read", { outcome: "starting" });
        throw starting();
      }
      return waited;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
    }
  }
}

// The read's failures, in words that hold whatever the page went to the box for, and with no hint: `sylo web read` gives where it goes instead.

/** The person's browser couldn't be started or didn't come up well. */
function unreachable(): CommandError {
  return new CommandError({ code: "browser_unreachable", message: "The browser couldn't be started, so the page wasn't read." });
}

function starting(): CommandError {
  return new CommandError({ code: "unavailable", message: "The browser is still starting, so the page wasn't read." });
}

function busy(): CommandError {
  return new CommandError({ code: "unavailable", message: "The browser was busy with a task, so the page wasn't read." });
}
