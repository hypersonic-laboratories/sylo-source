/**
 * The move back to the cloud without the computer (client protocol, rule 997), from the press on Pod to the signing: the press only opens its
 * warning (core/home/copy.ts `dropWarning`); its accept goes on to the presence check and the signing, and Not now signs nothing. Pure: the
 * signing is given (drop-ask.test.ts).
 *
 *   const ask = dropAsker(() => devices?.dropHome(HOME_WORDS.dropPrompt));
 *   ask.press();          ask.snapshot()   { asking: true, busy: false }
 *   void ask.accept();                     { asking: false, busy: true } until the check and the signing end
 */
import type { Removed } from "../../../core/devices/removal.ts";

/** Where the drop stands on this device. */
export interface DropAsk {
  /** The warning is open: nothing is signed while it shows. */
  readonly asking: boolean;
  /** Accepted: the presence check and the signing are under way. */
  readonly busy: boolean;
  /** Why the last one stopped short, other than the person's no at the check. */
  readonly refused?: string;
}

export interface DropAsker {
  /** Opens the warning, unless a drop is under way. */
  press(): void;
  /** Closes the warning: nothing is signed. */
  cancel(): void;
  /** Closes the warning and goes on to the presence check and the signing; only from the warning, once. */
  accept(): Promise<void>;
  snapshot(): DropAsk;
  subscribe(listener: () => void): () => void;
}

const IDLE: DropAsk = { asking: false, busy: false };

/** `drop` asks for the person's presence and signs; it is undefined where this device can't, and accepting then closes the warning only. */
export function dropAsker(drop: () => Promise<Removed> | undefined, start: DropAsk = IDLE): DropAsker {
  let state = start;
  const listeners = new Set<() => void>();
  const set = (next: DropAsk) => {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    press() {
      if (state.asking || state.busy) {
        return;
      }
      set({ asking: true, busy: false });
    },
    cancel() {
      if (state.asking) {
        set({ ...state, asking: false });
      }
    },
    async accept() {
      if (!state.asking) {
        return;
      }
      const dropping = drop();
      if (dropping === undefined) {
        set(IDLE);
        return;
      }
      set({ asking: false, busy: true });
      const dropped = await dropping.catch((): Removed => ({ ok: false, code: "failed" }));
      // the person's no at the check, or dismissing it, is no failure to show
      const quiet = dropped.ok || dropped.code === "cancelled" || dropped.code === "declined";
      set(quiet ? IDLE : { ...IDLE, refused: dropped.code });
    },
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
