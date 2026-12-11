// The acts a run must not make because the turn it carries on already made them, and the acts a run made itself, for the turn that follows it.
//   Barred: the acts a chat turn went on without when it moved to a background task (a send, a payment, a booking, an app's action, a task started that was still
//   running or whose end nobody had read: `InFlightCommands.actsInFlight`), and every act a turn made or may have made that earned a follow-up
//   (`ActsMade.made`, carried by the follow-up's checkpoint). The run cannot know whether they happened, or reads them only as words, so it must not make them a
//   second time: the `sylo` tool checks the bar at the act, before the handler, whatever the model was told. The bar is code at one boundary; no prompt holds it.
//   Made: the acts of this run's own calls that did not fail, from the moment their handler starts (a call still going may yet send), so a turn that earns a
//   follow-up hands them on whatever its reply said. Saved with the run, so a restart keeps both.
import { type Act, decodeAct, encodeAct, likeness, type SameAct } from "./act.ts";

/** The judge of a run that has none: it can never tell, so a pair the forms leave open is taken as a repeat. */
const CANNOT_TELL: SameAct = async () => undefined;

/** The most acts a run is barred from: the newest. */
export const MOST_KEPT = 200;

/** What a run saved of its bar (`ActsMade.checkpoint`). */
export interface ActsSaved {
  /** The acts (`encodeAct`) made, or possibly made, before this run began, by the run it carries on: it must not make them again. */
  readonly barred: readonly string[];
  /** The acts (`encodeAct`) this run's own calls made, or may have made (not those that failed). */
  readonly made?: readonly string[];
  /** The presses and typing in a page or on a screen that this run's calls made and that did not fail (`pressOf`), by action, each once. */
  readonly pressed?: readonly string[];
}

/** One of the run's own acts: its canonical form, and whether the call that made it failed. */
interface Made {
  readonly text: string;
  failed: boolean;
}

export class ActsMade {
  readonly #barred: Act[];
  readonly #saved: string[];
  readonly #judge: SameAct;
  readonly #made: Made[];
  readonly #pressed: Set<string>;

  /** `judge` decides a pair whose canonical forms leave it open (`likeness` "unsure"); without one such a pair is taken as the same act. */
  constructor(saved?: Partial<ActsSaved>, judge?: SameAct) {
    const barred = (saved?.barred ?? []).flatMap((each) => {
      const act = decodeAct(each);
      return act === undefined ? [] : [{ act, text: each }];
    });
    this.#barred = barred.map((each) => each.act);
    this.#saved = barred.map((each) => each.text);
    this.#judge = judge ?? CANNOT_TELL;
    this.#made = (saved?.made ?? []).filter((each) => decodeAct(each) !== undefined).map((text) => ({ text, failed: false }));
    this.#pressed = new Set(saved?.pressed ?? []);
  }

  /** Notes that a call of the run pressed or typed in a page or on a screen (`pressOf`) and did not fail: never an act to bar, only a record of what the run ran. */
  press(action: string): void {
    this.#pressed.add(action);
  }

  /** The presses and typing in a page or on a screen the run made (`press`), by action, each once in the order first made. */
  pressed(): string[] {
    return [...this.#pressed];
  }

  /**
   * Notes that a call of the run is about to make `act`, and returns what that call tells if it fails: a call that failed did nothing, so it is no act of the
   * turn. That is the trade-off `InFlightCommands.rest` makes for a task: an error is taken as nothing done, even where the provider may have taken the act before
   * it timed out; the refusal of a retry would be worse where the first really failed. A call whose save threw after its handler ran is not told as failed.
   */
  begin(act: Act): () => void {
    const one: Made = { text: encodeAct(act), failed: false };
    this.#made.push(one);
    this.#made.splice(0, this.#made.length - 2 * MOST_KEPT);
    return () => {
      one.failed = true;
    };
  }

  /** From now on the run is barred from the acts it made so far as well: a continuation of the run cannot make one again. Idempotent. */
  barMade(): void {
    for (const text of this.made()) {
      const act = decodeAct(text);
      if (act !== undefined && !this.#saved.includes(text)) {
        this.#barred.push(act);
        this.#saved.push(text);
      }
    }
  }

  /** The acts (`encodeAct`) the run made, or may have made, each once and at most `MOST_KEPT`, the newest: what a follow-up of its turn must not make again. */
  made(): string[] {
    // Each once, at the place it was made last, so an act made again late is not the one cut.
    const kept = [
      ...new Set(
        this.#made
          .filter((each) => !each.failed)
          .map((each) => each.text)
          .reverse(),
      ),
    ].reverse();
    return kept.slice(-MOST_KEPT);
  }

  /**
   * Whether `act` repeats one this run is barred from. An act in another action or to something else is not; one in the same words to the same thing is; one
   * between is decided by the judge, and taken as a repeat when it cannot tell (an act made twice is worse than one refused, which the person can ask again).
   */
  async refuses(act: Act, signal: AbortSignal): Promise<boolean> {
    for (const barred of this.#barred) {
      const alike = likeness(barred, act);
      if (alike === "same") {
        return true;
      }
      if (alike === "unsure" && (await this.#repeats(barred, act, signal))) {
        return true;
      }
    }
    return false;
  }

  async #repeats(barred: Act, act: Act, signal: AbortSignal): Promise<boolean> {
    try {
      return (await this.#judge(barred, act, signal)) !== false;
    } catch {
      return true;
    }
  }

  checkpoint(): ActsSaved {
    const made = this.made();
    const pressed = this.pressed();
    return { barred: this.#saved.slice(-MOST_KEPT), ...(made.length === 0 ? {} : { made }), ...(pressed.length === 0 ? {} : { pressed }) };
  }
}
