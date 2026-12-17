// "Remove and lock out" on a device's page, step by step: what it costs, who confirms it, the wait, and what came of it. The flow decides
// only what is shown next; whether this device may do it, and every signature, are the core's (src/core/rotation). The screen
// (LockOut.tsx) draws what `getSnapshot()` says.
import { readWords } from "@/core/recovery/words";
import type { LockedOut, LockOutChoice } from "@/core/rotation/lock-out";
import type { LockOutStanding } from "@/core/rotation/standing";
import { lockOutLine, waitLine, wordsProblemLine } from "@/core/rotation/words";

/**
 * `closed`: the row alone. `asking`: the cost, before anything else. `confirming`: who confirms, and the words. `working`: signed and on
 * its way. `done`: over, with new recovery words to show once when the rotation made them.
 */
export type LockOutStep = "closed" | "asking" | "confirming" | "working" | "done";

export interface LockOutSnapshot {
  readonly step: LockOutStep;
  /** Unknown until the device has said. */
  readonly standing: LockOutStanding | undefined;
  /** The words as typed so far; never kept past the flow. */
  readonly text: string;
  /** The person can't give their words: new ones are made in the same change. */
  readonly makesNew: boolean;
  /** Why the last try didn't go, as a sentence. */
  readonly problem?: string;
  /** How it ended, and the new words to show once. */
  readonly result?: {
    readonly state: "done" | "pending" | "unfinished";
    readonly words?: readonly string[];
    /** New words were made and the app stopped before it could show them: they are made again, from Recovery words. */
    readonly wordsLost?: true;
  };
}

export interface LockOutCalls {
  standing(): Promise<LockOutStanding>;
  lockOut(choice: LockOutChoice): Promise<LockedOut>;
  /** The person has the new recovery words that were on screen. */
  seenWords(): void;
}

/** The codes after which this device's standing is no longer what the flow opened on. */
const REREAD: ReadonlySet<string> = new Set(["home_elsewhere", "no_signer", "keys_moving", "invalidated"]);

const CLOSED: LockOutSnapshot = Object.freeze({ step: "closed", standing: undefined, text: "", makesNew: false });

/** Whether the words are typed at this step: the committed words sign, or a biometric rotation asks for them and the person has them. */
export function asksWords(snapshot: Pick<LockOutSnapshot, "standing" | "makesNew">): boolean {
  const { standing } = snapshot;
  return standing?.can === true && (standing.way === "words" || (standing.words === "ask" && !snapshot.makesNew));
}

/**
 * The item a device's page shows: the one listed; or, once "Remove and lock out" removed it from the list, the one last shown, for as
 * long as the flow is open, so its result and any new recovery words are read before the page leaves. Undefined lets the page go.
 */
export function heldItem<T>(listed: T | undefined, last: T | undefined, isHeld: boolean): T | undefined {
  return listed ?? (isHeld ? last : undefined);
}

export class LockOutFlow {
  readonly #calls: () => LockOutCalls;
  readonly #listeners = new Set<() => void>();
  #snapshot: LockOutSnapshot = CLOSED;

  constructor(calls: () => LockOutCalls) {
    this.#calls = calls;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): LockOutSnapshot => this.#snapshot;

  /** Reads whether this device can do it, for the row: a device that can't says why and offers no button. */
  async read(): Promise<void> {
    const standing = await this.#calls()
      .standing()
      .catch((): LockOutStanding => ({ can: false, why: "unavailable" }));
    this.#set({ standing });
  }

  /** Opens on the cost; nothing is asked of the device yet. */
  open(): void {
    if (this.#snapshot.step === "closed" && this.#snapshot.standing?.can === true) {
      this.#set({ step: "asking", problem: undefined });
    }
  }

  /** From the cost to who confirms. */
  next(): void {
    if (this.#snapshot.step === "asking") {
      this.#set({ step: "confirming" });
    }
  }

  type(text: string): void {
    this.#set({ text, problem: undefined });
  }

  /** The person can't give their words (new ones are made), or can after all. Only where a biometric key signs. */
  makeNew(makesNew: boolean): void {
    const { standing } = this.#snapshot;
    if (standing?.can === true && standing.way === "biometric") {
      this.#set({ makesNew, text: "", problem: undefined });
    }
  }

  /**
   * Drops the words and goes back to the row; a rotation already on its way is not stopped. Closing on new recovery words says the person
   * has them. Leaving the page without closing says nothing: the words stay with the device list, which shows them until they do.
   */
  close(): void {
    if (this.#snapshot.step !== "working") {
      if (this.#snapshot.result?.words !== undefined) {
        this.#calls().seenWords();
      }
      this.#snapshot = { ...CLOSED, standing: this.#snapshot.standing };
      this.#tell();
    }
  }

  /** Confirms: the words are read first, so a mistyped word is said before any check is shown. */
  async confirm(): Promise<void> {
    const { standing, step } = this.#snapshot;
    if (step !== "confirming" || standing?.can !== true) {
      return;
    }
    let choice: LockOutChoice = { way: standing.way };
    if (asksWords(this.#snapshot)) {
      const read = readWords(this.#snapshot.text);
      if (!read.ok) {
        this.#set({ problem: wordsProblemLine(read.problem) });
        return;
      }
      choice = { way: standing.way, words: read.words };
    } else if (this.#snapshot.makesNew) {
      choice = { way: "biometric", newWords: true };
    }
    this.#set({ step: "working", problem: undefined });
    const result = await this.#calls()
      .lockOut(choice)
      .catch((): LockedOut => ({ ok: false, code: "failed_here" }));
    if (result.ok) {
      // the typed words go as soon as they aren't needed
      const words = result.words === undefined ? {} : { words: result.words.split(" ") };
      this.#set({ step: "done", text: "", result: { state: result.state, ...words, ...(result.wordsLost === true ? { wordsLost: true } : {}) } });
      return;
    }
    const line = lockOutLine(result.code, result.kept === true, standing.on);
    this.#set({ step: "confirming", problem: result.retryAfter === undefined ? line : `${line} ${waitLine(result.retryAfter)}` });
    if (REREAD.has(result.code)) {
      // what the device says now is not what the row said: read again, so the step asks for what can still sign (the recovery words once
      // the biometric key is ended), or the row says why and offers nothing it can't do
      this.#set({ makesNew: false });
      await this.read();
      if (this.#snapshot.standing?.can !== true) {
        this.#set({ step: "closed", text: "" });
      }
    }
  }

  #set(change: Partial<LockOutSnapshot>): void {
    const next: Record<string, unknown> = { ...this.#snapshot };
    for (const [name, value] of Object.entries(change)) {
      if (value === undefined) {
        delete next[name];
      } else {
        next[name] = value;
      }
    }
    this.#snapshot = { standing: undefined, ...next } as LockOutSnapshot;
    this.#tell();
  }

  #tell(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
