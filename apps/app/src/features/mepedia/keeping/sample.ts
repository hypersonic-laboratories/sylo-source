/**
 * The sample-data build's "What Sylo keeps": the choices its scripted chat and its sample import follow, behind the interface the
 * signed-in build's setting fills (./source). They are kept on the device by whoever hands them in (../noted/use-noted, from the sample
 * store), which is the only place they exist: no Sylo reads them, and nothing of this file is in a build with a backend.
 *
 *   new SampleKeeping({ get, set, subscribe })
 *
 * A change is made at once, since there is nobody to ask, and held to the same checks a real one is (./change), so the screen's
 * limits and refusals read the same on samples.
 */
import { type KeepingSetting, sameKeeping } from "@sylo/protocol/client/keeping";

import { settingAfter } from "./change";
import type { KeepingDoes, KeepingSaid, KeepingShown, KeepingSource, KeepingState } from "./source";

/** The sample choices, as whoever keeps them hands them over. */
export type SampleChoices = {
  get(): KeepingSetting;
  set(setting: KeepingSetting): void;
  subscribe(listener: () => void): () => void;
};

export class SampleKeeping implements KeepingSource {
  readonly #choices: SampleChoices;
  readonly #listeners = new Set<() => void>();
  #unwatch: (() => void) | undefined;
  /** What is drawn, once anything is: until the page is looked at the choices are not read at all. */
  #drawn: { shown: KeepingShown; state: KeepingState } | undefined;
  #failed: KeepingState["failed"];
  #said: KeepingSaid | undefined;
  #seq = 0;

  /**
   * Reads nothing: whoever picks the app's sources makes one of these in every build (../noted/use-noted), and a build with a backend
   * must not read the choices kept on the device just by starting.
   */
  constructor(choices: SampleChoices) {
    this.#choices = choices;
  }

  /** The choices as drawn, read for the first time when the page is first looked at. */
  #look(): { shown: KeepingShown; state: KeepingState } {
    if (this.#drawn === undefined) {
      const shown: KeepingShown = { setting: this.#choices.get() };
      this.#drawn = { shown, state: { status: "ready", shown } };
    }
    return this.#drawn;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    // the sample chat's dev states change the choices too: read them again while anyone is looking
    this.#unwatch ??= this.#choices.subscribe(() => this.#publish());
    this.#publish(false);
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) {
        this.#unwatch?.();
        this.#unwatch = undefined;
      }
    };
  };

  readonly getState = (): KeepingState => this.#look().state;

  readonly does: KeepingDoes = {
    change: (shown, change) => {
      // only on the choices as drawn: with nothing drawn yet there is nothing a press could have been made on
      if (shown !== this.#drawn?.shown || change.kind === "again") return;
      const after = settingAfter(shown.setting, change);
      if (after === undefined) return;
      if ("problem" in after) {
        this.#failed = { change, why: after.problem };
        this.#publish();
        return;
      }
      this.#failed = undefined;
      this.#said = { seq: ++this.#seq, kind: "done", change };
      this.#choices.set(after.setting);
      this.#publish();
    },
    settle: () => {
      if (this.#failed === undefined) return;
      this.#failed = undefined;
      this.#publish();
    },
  };

  #publish(tell = true): void {
    const drawn = this.#look();
    const setting = this.#choices.get();
    const shown = sameKeeping(drawn.shown.setting, setting) ? drawn.shown : { setting };
    const state: KeepingState = {
      status: "ready",
      shown,
      ...(this.#failed === undefined ? {} : { failed: this.#failed }),
      ...(this.#said === undefined ? {} : { said: this.#said }),
    };
    const moved = state.shown !== drawn.state.shown || state.failed !== drawn.state.failed || state.said !== drawn.state.said;
    if (!moved) return;
    this.#drawn = { shown, state };
    if (tell) for (const listener of [...this.#listeners]) listener();
  }
}
