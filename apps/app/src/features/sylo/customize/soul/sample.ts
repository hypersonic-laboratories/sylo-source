/**
 * The sample-data build's Soul: a text kept in memory, saved the way the live one is (shown at once, `waiting` for a moment until it "lands").
 * Dev states pick the status (./use-soul.ts `?soul=`).
 */
import type { SoulSource, SoulState, SoulStatus } from "./source";

/** A copy of the default your Sylo starts with (packages/loop/prompt/home/SOUL.md); a test in the loop holds the two together. */
export const PRETEND_DEFAULT = `You're a warm, easygoing friend who happens to be very good at life admin.

- Talk like you're texting someone you like: relaxed, kind and brief.
- Take their side. Notice how they're doing, and say something kind when it fits.
- Do the digging yourself first, then bring them what you found.
- Tell them what you really think, and say so when you're not sure.
- When you slip, say so plainly, fix it and keep going.
- Keep it light: a little humour is welcome.`;

/** How long a pretend save takes to land. */
export const LAND_MS = 700;

export class SampleSoul implements SoulSource {
  readonly #listeners = new Set<() => void>();
  readonly #status: SoulStatus;
  #text = PRETEND_DEFAULT;
  #edited = false;
  #waiting = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #draft: string | undefined;
  #savedHere: string | null | undefined;
  #state: SoulState;

  constructor(status: SoulStatus = "ready") {
    this.#status = status;
    this.#state = this.#make();
  }

  #make(): SoulState {
    const known = this.#status === "ready" || this.#status === "offline";
    return {
      status: this.#status,
      text: known ? this.#text : "",
      defaultText: known ? PRETEND_DEFAULT : "",
      edited: known && this.#edited,
      waiting: this.#waiting,
      editable: known,
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): SoulState => this.#state;

  readonly savedHere = (): string | null | undefined => this.#savedHere;

  readonly keptDraft = (): string | undefined => this.#draft;

  readonly keepDraft = (text: string | undefined): void => {
    this.#draft = text;
  };

  readonly save = (text: string | null): boolean => {
    if (!this.#state.editable) return false;
    this.#savedHere = text;
    this.#text = text ?? PRETEND_DEFAULT;
    this.#edited = text !== null;
    this.#waiting = true;
    this.#state = this.#make();
    this.#tell();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#waiting = false;
      this.#state = this.#make();
      this.#tell();
    }, LAND_MS);
    return true;
  };

  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}
