/**
 * Where the cards of the nightly tidy come from: one small interface, and whoever fills it.
 *
 *   live     a build with a backend: the cards are receipts your Sylo sends (./live), and keeping or dropping one is a frame back
 *   sample   the sample-data build: two pretend cards (./sample)
 *
 * The group reads a `DreamsState` and calls `answer`; it never asks which one it was handed. Only open cards are in the state.
 */

/** What a card is about: a page to make, a link between two subjects, or a pattern worth keeping as a fact (client protocol, rule 1019). */
export type DreamKind = "page" | "link" | "habit";

/**
 * `open`: waiting for the person. `answering`: the answer is on its way. `gone`: your Sylo says it is no longer open. `offline`: this
 * device isn't connected, so nothing was sent. `older`: the Sylo reached doesn't take it.
 */
export type DreamStatus = "open" | "answering" | "gone" | "offline" | "older";

export type DreamCard = {
  readonly id: string;
  readonly kind: DreamKind;
  /** The words your Sylo built for the card: "A page for X", "Link X and Y", or the pattern's sentence. */
  readonly title: string;
  /** A count of the facts it rests on, in words. */
  readonly detail: string;
  readonly status: DreamStatus;
};

export type DreamsState = {
  readonly cards: readonly DreamCard[];
  /** The last answer that landed, so it can be said once; absent before one. */
  readonly last?: { readonly outcome: "kept" | "dropped" };
};

export interface DreamsSource {
  subscribe(listener: () => void): () => void;
  getState(): DreamsState;
  /** Keeps (`keep` true) or drops the card `id`. Does nothing for a card that is not open or is already being answered. */
  answer(id: string, keep: boolean): void;
}
