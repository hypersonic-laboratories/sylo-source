/**
 * Join, on a device the account doesn't list yet, in the Emergency Kit's place: the person types the 24 words they saved and this device
 * joins the account with them. What the screen holds and does, apart from how it looks (Join.tsx draws it on the Kit's design). It drives
 * src/core's Recovery as src/core's entry screen does (core/recovery/recovery-entry-screen.tsx): `join(text)` with the text as typed, the
 * same lines for the same problems, words completed from their first letters with core/recovery/words.ts.
 *
 * One addition: the account's words are asked about first (`status()`), so an account that has none is told so before anyone types 24
 * words, with the way src/core offers (sign in with another email, or make words on a device on the account and check again).
 *
 * Where the phone has a credential store (core/recovery/kit-store.ts) and an Emergency Kit saved there for this account, the screen offers it
 * first ("I found your Emergency Kit. Use it?"): one tap joins with those words, which are held privately here and never put in the view;
 * "Type my words" shows the 24-word field. Words the backend says don't open the account (a mismatch, or an account with no words) are never
 * deleted from the store, whatever the backend answered: a backend bug, a restored database or the wrong environment must not wipe the only copy.
 * The person is told the saved Kit may be out of date and chooses: try it again, or type their words. A Kit saved for another account is never
 * found: the store is asked for this session's account alone.
 *
 * The typed words are held only in the view while the screen is up, and `leave()` drops them; a line never quotes a word but the one typed
 * wrong, as src/core's never does.
 */
import { plural, t } from "@lingui/core/macro";
import type { JoinProblem, Recovery } from "../../../core/recovery/recovery";
import { completed, partialWord, suggestions, tokensOf, withWord } from "../../../core/recovery/words";

export const JOIN_LINES = Object.freeze({
  get cannot(): string {
    return t`This device can't join an account. Try another browser or device.`;
  },
  get noWords(): string {
    return t`Your account has no recovery words yet. On a device that's on your account, open Settings, then Recovery words, to make them.`;
  },
  /** The backend says the saved Kit does not open the account. All it knows is that: the Kit stays where it is, and the person chooses. */
  get stale(): string {
    return t`This saved Emergency Kit didn't open your account. It may be out of date. Try it again, or type your 24 words.`;
  },
});

/** What the person reads for each way joining can fail: src/core's own lines, never a code, never the words but the one typed wrong. */
export function joinLine(problem: JoinProblem): string {
  switch (problem.kind) {
    case "count":
      return plural(problem.count, {
        one: "You've entered # word. Your recovery words are 24.",
        other: "You've entered # words. Your recovery words are 24.",
      });
    case "unknown": {
      const position = problem.index;
      const word = problem.word;
      return t`Word ${position}, “${word}”, isn't one of the recovery words. Check its spelling.`;
    }
    case "mismatch":
      return t`These words don't match your account. Check each word and its order.`;
    case "no-words":
      return JOIN_LINES.noWords;
    case "network":
      return t`Can't reach Sylo right now. Check your connection and try again.`;
    case "refused":
      return t`Something went wrong. Try again.`;
  }
}

export type JoinPhase = "checking" | "found" | "entry" | "no-words" | "cannot";

export interface JoinView {
  readonly phase: JoinPhase;
  readonly text: string;
  readonly busy: boolean;
  readonly problem: string | null;
}

export const JOIN_START: JoinView = { phase: "checking", text: "", busy: false, problem: null };

/** How many words are typed, and the words the one being typed may be. */
export function entryHelp(text: string): { readonly count: number; readonly offered: readonly string[] } {
  const partial = partialWord(text);
  return { count: tokensOf(text).length, offered: partial !== "" && completed(partial) !== partial ? suggestions(partial) : [] };
}

export class JoinFlow {
  #view: JoinView;
  readonly #recovery: () => Recovery | undefined;
  readonly #listeners = new Set<() => void>();
  #gen = 0;
  #joined = false;
  /** The Kit saved for this account, while it is offered: never in the view. */
  #found: string | undefined;
  #declined = false;

  constructor(recovery: () => Recovery | undefined, seed: Partial<JoinView> = {}) {
    this.#recovery = recovery;
    this.#view = { ...JOIN_START, ...seed };
  }

  get view(): JoinView {
    return this.#view;
  }

  getView = (): JoinView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<JoinView>) {
    this.#view = { ...this.#view, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** Whether this device can join, and whether the account has words to join with. A backend that can't say leaves the words to try. */
  async start(): Promise<void> {
    if (this.#joined || this.#view.busy) return;
    return this.#read();
  }

  /**
   * "Check again", on an account with no words yet: the account read once more, the button busy until it answers. A press while it reads
   * does nothing (each one used to start the read over, and the page didn't change at all while it went).
   */
  async recheck(): Promise<void> {
    if (this.#joined || this.#view.busy) return;
    this.#set({ busy: true });
    try {
      await this.#read();
    } finally {
      if (this.#view.busy) this.#set({ busy: false });
    }
  }

  async #read(): Promise<void> {
    const gen = ++this.#gen;
    const recovery = this.#recovery();
    if (recovery === undefined) {
      this.#set({ phase: "cannot", problem: null });
      return;
    }
    const status = await recovery.status().catch(() => ({ kind: "unknown" }) as const);
    if (gen !== this.#gen) return;
    if (status.kind === "none") {
      this.#found = undefined;
      this.#set({ phase: "no-words", problem: null });
      return;
    }
    // an account's saved Kit is offered once a visit: not after "Not now", and not over words being typed or a join under way
    const found = this.#declined || this.#view.text !== "" ? undefined : await recovery.kit?.find().catch(() => undefined);
    if (gen !== this.#gen) return;
    this.#found = found;
    this.#set({ phase: found === undefined ? "entry" : "found", problem: null });
  }

  /** "Use it": joins with the saved Kit's words. If the backend says they are not the account's, the Kit is left where it is and the person chooses. */
  async openWithFound(): Promise<boolean> {
    const recovery = this.#recovery();
    const found = this.#found;
    if (recovery === undefined || found === undefined || this.#view.busy || this.#view.phase !== "found" || this.#joined) return false;
    const gen = this.#gen;
    this.#set({ busy: true, problem: null });
    const joined = await recovery.join(found).catch((): { readonly ok: false; readonly problem: JoinProblem } => ({ ok: false, problem: { kind: "refused" } }));
    if (gen !== this.#gen) return joined.ok;
    if (joined.ok) {
      this.#joined = true;
      this.#found = undefined;
      return true;
    }
    const kind = joined.problem.kind;
    // a mismatch or "no words" is a backend's answer, not proof the Kit is wrong, and a synced Kit is every Apple device's copy: never deleted
    this.#set({ busy: false, problem: kind === "mismatch" || kind === "no-words" ? JOIN_LINES.stale : joinLine(joined.problem) });
    return false;
  }

  /** "Type my words": the 24-word field, the saved Kit left where it is. */
  notNow() {
    if (this.#view.busy || this.#view.phase !== "found") return;
    this.#declined = true;
    this.#found = undefined;
    this.#set({ phase: "entry", problem: null });
  }

  type(text: string) {
    if (this.#view.busy) return;
    this.#set({ text, problem: null });
  }

  /** A suggestion picked: it replaces the word being typed. */
  pick(word: string) {
    if (this.#view.busy) return;
    this.#set({ text: withWord(this.#view.text, word), problem: null });
  }

  /** Joins with the words as typed. Joined, the screen stays busy: the session goes on from here. */
  async join(): Promise<boolean> {
    const recovery = this.#recovery();
    if (recovery === undefined || this.#view.busy || this.#view.phase !== "entry" || this.#joined) return false;
    const gen = this.#gen;
    this.#set({ busy: true, problem: null });
    const joined = await recovery
      .join(this.#view.text)
      .catch((): { readonly ok: false; readonly problem: JoinProblem } => ({ ok: false, problem: { kind: "refused" } }));
    if (gen !== this.#gen) return joined.ok;
    if (joined.ok) {
      this.#joined = true;
      // the words have done their work: they go from the screen now, before the session moves it on
      this.#set({ text: "" });
      return true;
    }
    this.#set({
      busy: false,
      problem: joinLine(joined.problem),
      ...(joined.problem.kind === "no-words" ? { phase: "no-words" as const } : null),
    });
    return false;
  }

  /** The screen left: the typed words go with it. */
  leave() {
    this.#gen += 1;
    this.#found = undefined;
    this.#set({ text: "", busy: false, problem: null });
  }
}
