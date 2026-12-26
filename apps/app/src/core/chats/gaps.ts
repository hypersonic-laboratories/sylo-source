// The growing gaps between one try and the next, for everything of the chats that asks a server again. A server that is down is asked ever more seldom, up to
// once a minute, and phones that lost it in the same moment don't all come back in the same moment.

import { randomFraction } from "../platform/random.ts";

const GAPS_MS: readonly number[] = [500, 1000, 2000, 4000, 8000, 15_000, 30_000, 60_000];

export class Gaps {
  readonly #gaps: readonly number[];
  #tries = 0;

  constructor(gaps = GAPS_MS) {
    this.#gaps = gaps;
  }

  /** How long to wait before the next try: at least half of the gap that is due, or as long as the server said. */
  next(saidMs = 0): number {
    const gap = this.#gaps[this.#tries] ?? this.#gaps.at(-1) ?? 0;
    this.#tries += 1;
    return Math.max(saidMs, gap / 2 + (randomFraction() * gap) / 2);
  }

  /** Something came of it: the next failure is the first again. */
  reset(): void {
    this.#tries = 0;
  }
}

/** One thing to do later, at most: a newer one takes its place. */
export class Later {
  #timer: ReturnType<typeof setTimeout> | undefined;

  in(ms: number, run: () => void): void {
    this.cancel();
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      run();
    }, ms);
  }

  get isSet(): boolean {
    return this.#timer !== undefined;
  }

  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
