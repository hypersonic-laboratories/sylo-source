/**
 * The sample-data build's cards: two pretend ones that are answered at once, as a Sylo would settle them.
 */
import { t } from "@lingui/core/macro";

import type { DreamCard, DreamsSource, DreamsState } from "./source";

/** A function, so the words are read in the language on screen when the sample is made. */
export const sampleCards = (): readonly DreamCard[] => [
  { id: "sample-page", kind: "page", title: t`A page for Maple Street Clinic`, detail: t`From 3 things noted`, status: "open" },
  { id: "sample-link", kind: "link", title: t`Link Dana Reyes and Northside Climbing`, detail: t`From 4 things noted`, status: "open" },
];

export class SampleDreams implements DreamsSource {
  readonly #listeners = new Set<() => void>();
  #state: DreamsState = { cards: sampleCards() };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): DreamsState => this.#state;

  answer = (id: string, keep: boolean): void => {
    if (!this.#state.cards.some((card) => card.id === id)) return;
    this.#state = { cards: this.#state.cards.filter((card) => card.id !== id), last: { outcome: keep ? "kept" : "dropped" } };
    for (const listener of [...this.#listeners]) listener();
  };
}
