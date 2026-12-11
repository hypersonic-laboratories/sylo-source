/**
 * The sample-data build's "Rebuild Mepedia": no Sylo writes anything, so it answers as one would after a moment: started the first
 * time, running after.
 */
import type { RebuildSource, RebuildState } from "./source";

export const SAMPLE_REBUILD_MS = 700;

export class SampleRebuild implements RebuildSource {
  readonly #listeners = new Set<() => void>();
  #state: RebuildState = { status: "idle" };
  #begun = false;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): RebuildState => this.#state;

  available = (): boolean => true;

  start = (): void => {
    if (this.#state.status === "asking") return;
    this.#publish({ status: "asking" });
    setTimeout(() => {
      const again = this.#begun;
      this.#begun = true;
      this.#publish(again ? { status: "running" } : { status: "started", pages: 24 });
    }, SAMPLE_REBUILD_MS);
  };

  refresh = (): void => undefined;

  settle = (): void => {
    if (this.#state.status !== "asking") this.#publish({ status: "idle" });
  };

  #publish(next: RebuildState): void {
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }
}
