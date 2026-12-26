// What the chats ask of the pin keeper (./pin-keeper.ts, `follow`), held over the keeper there is now. A keeper is of one connection's chat with the person's
// Sylo and ends with it; what is asked before there is one, or outlives it, is asked of the next.
import type { FollowAnswer, LineReach, PinKeeper } from "./pin-keeper.ts";

interface Ask {
  readonly account: string;
  readonly reach: LineReach;
  readonly says: (answer: FollowAnswer) => void;
  /** Takes it back from the keeper it was asked of. */
  stop: (() => void) | undefined;
}

export class PinFollows {
  readonly #asks = new Set<Ask>();
  #keeper: Pick<PinKeeper, "follow"> | undefined;

  readonly follow = (account: string, reach: LineReach, says: (answer: FollowAnswer) => void): (() => void) => {
    const ask: Ask = {
      account,
      reach,
      says: (answer) => {
        if (answer === "kept") {
          this.#asks.delete(ask);
        }
        says(answer);
      },
      stop: undefined,
    };
    this.#asks.add(ask);
    this.#put(ask);
    return () => {
      this.#asks.delete(ask);
      ask.stop?.();
    };
  };

  /** From here on `keeper` is asked, until what this gives is called. */
  over(keeper: Pick<PinKeeper, "follow">): () => void {
    this.#keeper = keeper;
    for (const ask of this.#asks) {
      this.#put(ask);
    }
    return () => {
      if (this.#keeper === keeper) {
        this.#keeper = undefined;
      }
    };
  }

  #put(ask: Ask): void {
    ask.stop?.();
    ask.stop = this.#keeper?.follow(ask.account, ask.reach, ask.says);
  }
}
