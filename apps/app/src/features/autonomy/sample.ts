/**
 * The sample-data build's autonomy level: the one its scripted chat follows (onboarding/autonomy/promise.ts), kept on the device in the
 * onboarding store, behind the interface the signed-in build's level fills (./source). No Sylo reads it, and nothing of this file is in a
 * build with a backend. A change is made at once, since there is nobody to ask.
 *
 *   new SampleAutonomy({ get, set, subscribe })
 */
import type { Autonomy } from "@/state/onboarding";

import type { AutonomyDoes, AutonomySaid, AutonomyShown, AutonomySource, AutonomyState } from "./source";

/** The sample level, as whoever keeps it hands it over. */
export type SampleLevel = {
  get(): Autonomy;
  set(level: Autonomy): void;
  subscribe(listener: () => void): () => void;
};

export class SampleAutonomy implements AutonomySource {
  readonly #level: SampleLevel;
  readonly #listeners = new Set<() => void>();
  #unwatch: (() => void) | undefined;
  #drawn: { shown: AutonomyShown; state: AutonomyState } | undefined;
  #said: AutonomySaid | undefined;
  #seq = 0;

  constructor(level: SampleLevel) {
    this.#level = level;
  }

  #look(): { shown: AutonomyShown; state: AutonomyState } {
    const level = this.#level.get();
    if (this.#drawn === undefined || this.#drawn.shown.level !== level) {
      const shown: AutonomyShown = { level };
      this.#drawn = { shown, state: { status: "ready", shown, ...(this.#said === undefined ? {} : { said: this.#said }) } };
    }
    return this.#drawn;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    this.#unwatch ??= this.#level.subscribe(() => this.#publish());
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) {
        this.#unwatch?.();
        this.#unwatch = undefined;
      }
    };
  };

  readonly getState = (): AutonomyState => this.#look().state;

  readonly does: AutonomyDoes = {
    choose: (shown, level) => {
      if (shown !== this.#drawn?.shown) return;
      this.#said = { seq: ++this.#seq, kind: "done", level };
      this.#drawn = undefined;
      this.#level.set(level);
      this.#publish();
    },
    settle: () => undefined,
  };

  #publish(): void {
    this.#drawn = undefined;
    this.#look();
    for (const listener of [...this.#listeners]) listener();
  }
}
