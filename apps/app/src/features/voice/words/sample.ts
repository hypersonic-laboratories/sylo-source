/**
 * The sample-data build's custom words: a list kept in memory with a few pretend entries, saved the way the live one is (shown at once,
 * `waiting` for a moment until it "lands"). Dev states pick the status and the list (./use-words.ts `?words=`).
 */
import type { CustomWord } from "@sylo/protocol/client/voice";

import type { WordsSource, WordsState, WordsStatus } from "./source";

export const PRETEND_WORDS: readonly CustomWord[] = [
  { word: "Sylo", heard: ["silo", "sigh low"] },
  { word: "Mepedia", heard: ["me pedia", "memphedia"] },
  { word: "Kubernetes" },
  { word: "Priya Raghunathan", heard: ["pria rag a nathan"] },
  { word: "Ørsted" },
];

/** How long a pretend save takes to land. */
export const LAND_MS = 700;

export class SampleWords implements WordsSource {
  readonly #listeners = new Set<() => void>();
  readonly #status: WordsStatus;
  #words: readonly CustomWord[];
  #waiting = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: WordsState;

  constructor(words: readonly CustomWord[] = PRETEND_WORDS, status: WordsStatus = "ready") {
    this.#words = words;
    this.#status = status;
    this.#state = this.#make();
  }

  #make(): WordsState {
    const known = this.#status === "ready" || this.#status === "offline";
    return { status: this.#status, words: known ? this.#words : [], waiting: this.#waiting, editable: known };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): WordsState => this.#state;

  readonly save = (words: readonly CustomWord[]): boolean => {
    if (!this.#state.editable) return false;
    this.#words = words;
    this.#waiting = true;
    this.#publish();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#waiting = this.#status === "offline";
      this.#publish();
    }, LAND_MS);
    return true;
  };

  #publish(): void {
    this.#state = this.#make();
    for (const listener of [...this.#listeners]) listener();
  }
}
