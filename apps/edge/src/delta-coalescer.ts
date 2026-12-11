import type { DeltaFrame, ServerFrame } from "@sylo/protocol/client/frames";

/** The longest a delta waits so that the ones after it can ride with it: 25 ms is 40 frames a second at most for one message. */
export const DELTA_WINDOW_MS = 25;

/** What decides that two deltas are for one message and may be joined: everything of the frame but its text. */
function sameMessage(a: DeltaFrame, b: DeltaFrame): boolean {
  const { text: _a, ...restA } = a;
  const { text: _b, ...restB } = b;
  const keys = Object.keys(restA);
  return keys.length === Object.keys(restB).length && keys.every((key) => (restA as Record<string, unknown>)[key] === (restB as Record<string, unknown>)[key]);
}

/**
 * Joins the `delta` frames of a streamed reply that follow each other closely into one, so a fast model's dozens of tokens a second reach a
 * client as at most 40 frames a second (the client protocol, rule 22: a delta appends its text, so a joined one reads the same). The first
 * delta after a quiet moment goes out at once, so the first word is not held. Any other frame sends what waits first, so the order of frames
 * is the order they were made in.
 *
 * What waits is sent by the next delta that comes after the window, and by a timer for the last words of a burst. The timer is only a help: a
 * timer set in one event of a Durable Object may be dropped when that event ends, so nothing depends on it firing.
 */
export class DeltaCoalescer {
  readonly #emit: (frame: ServerFrame, gated: boolean) => void;
  readonly #windowMs: number;
  readonly #failed: ((error: unknown) => void) | undefined;
  readonly #now: () => number;
  #pending: DeltaFrame | undefined;
  /** Whether what waits is of a gated reply (`ReplyTarget.send`'s `gated`): only a connection that can take it back is sent it. Deltas of one message are all gated or none. */
  #pendingGated = false;
  #sentAt = Number.NEGATIVE_INFINITY;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #armedAt = 0;

  constructor(emit: (frame: ServerFrame, gated: boolean) => void, windowMs = DELTA_WINDOW_MS, failed?: (error: unknown) => void, now: () => number = Date.now) {
    this.#emit = emit;
    this.#windowMs = windowMs;
    this.#failed = failed;
    this.#now = now;
  }

  /**
   * Sends `frame`, or holds it with the deltas before it when it is one. A delta that replaces (`replace`, capability `delta_replace`) is never joined with another: what waits is
   * sent first, then it, at once.
   */
  send(frame: ServerFrame, gated = false): void {
    if (frame.type !== "delta" || frame.replace === true) {
      this.flush();
      this.#emit(frame, gated);
      return;
    }
    if (this.#pending !== undefined && (!sameMessage(this.#pending, frame) || this.#pendingGated !== gated)) {
      this.flush();
    }
    const joined = this.#pending === undefined ? frame : { ...this.#pending, text: this.#pending.text + frame.text };
    const now = this.#now();
    if (now - this.#sentAt >= this.#windowMs) {
      this.#pending = undefined;
      this.#sentAt = now;
      this.#emit(joined, gated);
      return;
    }
    this.#pending = joined;
    this.#pendingGated = gated;
    this.#arm(now);
  }

  /** Sends what waits. Called before anything reads what has been said, such as a sync. */
  flush(): void {
    const pending = this.#pending;
    if (pending === undefined) {
      return;
    }
    this.#pending = undefined;
    this.#sentAt = this.#now();
    this.#emit(pending, this.#pendingGated);
  }

  /** Sends what waits and drops the timer. */
  close(): void {
    this.flush();
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }

  /** Sets the timer for the words that wait; one that was set long ago and has not fired is taken for dropped and set again. */
  #arm(now: number): void {
    if (this.#timer !== undefined) {
      if (now - this.#armedAt <= this.#windowMs * 4) {
        return;
      }
      clearTimeout(this.#timer);
    }
    this.#armedAt = now;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      // This runs from a timer, where a throw would be lost: it is reported.
      try {
        this.flush();
      } catch (error) {
        this.#failed?.(error);
      }
    }, this.#windowMs);
  }
}
