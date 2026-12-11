/**
 * The composer's draft, in a store of its own (the way Sylo RS keeps it): a keystroke wakes nothing but the components that draw from a fact about
 * the words (`useDraftFact`: "are there words"), and the field itself is uncontrolled (./use-field-text.ts), so typing is not a React commit.
 * The draft used to live in the chat store, where each key ran every mounted row's selector and drew the composer.
 *
 * In memory only, one draft for the chat on screen (a side chat parks and restores it, ../sidechats/store.ts); a thread of another kind keeps one of its own. Emptying it without a send lets go
 * of a to-do's armed words (../things/prefill.ts).
 */
import { useSyncExternalStore } from "react";
import { dropPrefill } from "../things/prefill";

/** One draft: its words, and who is listening. A thread of another kind has one of its own (./thread-scope `draft`), so words typed to your Sylo never show in it. */
export interface Draft {
  /** The words in the composer now. */
  get(): string;
  /**
   * Puts words in the composer (a function gets the words there now). Nothing wakes when they are the same.
   * `focus`: the field takes focus with the words, the cursor at their end, even when it was not focused (the field follows the draft one
   * microtask later, so a `focus()` asked beside this would come before the words; ./use-field-text.ts).
   */
  set(next: string | ((prev: string) => string), opts?: { focus?: boolean }): void;
  /** Whether words were put in with a request for focus since this was last asked; asking lets it go. */
  takeFocusAsked(): boolean;
  /**
   * Says the words now in the composer are what the block `blockKey` offered, unedited (a no-op when they are not exactly those words): a quick reply some message of your Sylo's
   * offered into it (a draft button; ../things/handoff.ts). Only while the field holds exactly those words: an edit, a clear or a restore of other words lets go of it.
   */
  markOffered(blockKey: string, text: string): void;
  /**
   * The block whose offered words the composer still holds untouched, or undefined when they are anyone's own (typed, edited, joined to a draft). Words someone else wrote and the
   * person sent as they stand are a tap and not their own (client protocol, rule 269), which is how they go out. Read before a send empties the field.
   */
  tappedOn(): string | undefined;
  /** Calls `l` after the words change (not for the same words again). Returns the way to stop. */
  subscribe(l: () => void): () => void;
  /** For the tests: how many components are listening. */
  listeners(): number;
}

/** A draft of its own. `emptied` runs when it is set to nothing (Chat's: a to-do's armed words are let go). */
export function createDraft(emptied?: () => void): Draft {
  let value = "";
  /** Words put in with a request that the field take focus (a recording written down): the field follows it once, when it puts the words in. */
  let focusAsked = false;
  let offered: { readonly blockKey: string; readonly text: string } | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next, opts) {
      const text = typeof next === "function" ? next(value) : next;
      if (text.trim() === "") emptied?.();
      if (offered !== null && text.trim() !== offered.text.trim()) offered = null;
      if (text === value) return;
      value = text;
      if (opts?.focus) focusAsked = true;
      for (const l of listeners) l();
    },
    markOffered(blockKey, text) {
      offered = value.trim() === text.trim() && text.trim() !== "" ? { blockKey, text } : null;
    },
    tappedOn() {
      return offered !== null && offered.text.trim() === value.trim() ? offered.blockKey : undefined;
    },
    takeFocusAsked() {
      const asked = focusAsked;
      focusAsked = false;
      return asked;
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    listeners: () => listeners.size,
  };
}

/** The draft of the chat on screen: Chat's own, which every thread without one of its own writes. */
export const chatDraft: Draft = createDraft(dropPrefill);

/** The words in Chat's composer now. */
export function getDraft(): string {
  return chatDraft.get();
}

/** Puts words in Chat's composer (see `Draft.set`). */
export function setDraft(next: string | ((prev: string) => string), opts?: { focus?: boolean }): void {
  chatDraft.set(next, opts);
}

/** Says the words now in Chat's composer are what the block `blockKey` offered, unedited (see `Draft.markOffered`). */
export function markDraftOffered(blockKey: string, text: string): void {
  chatDraft.markOffered(blockKey, text);
}

/** The block whose offered words Chat's composer still holds untouched, or undefined when they are anyone's own (see `Draft.tappedOn`). */
export function draftTappedOn(): string | undefined {
  return chatDraft.tappedOn();
}

/** Whether words were put in Chat's composer with a request for focus since this was last asked; asking lets it go. */
export function takeFocusAsked(): boolean {
  return chatDraft.takeFocusAsked();
}

/** Calls `l` after the words in Chat's composer change (not for the same words again). Returns the way to stop. */
export function subscribeDraft(l: () => void): () => void {
  return chatDraft.subscribe(l);
}

/**
 * One fact about the words in the composer (a boolean, a number): the component that calls this draws again when that fact changes, never for a
 * keystroke that leaves it as it was. The composer reads "are there words" this way, so typing is not a React commit. `draft`: the thread's own,
 * Chat's when none is given.
 */
export function useDraftFact<T extends string | number | boolean>(pick: (text: string) => T, draft: Draft = chatDraft): T {
  return useSyncExternalStore(
    draft.subscribe,
    () => pick(draft.get()),
    () => pick(draft.get()),
  );
}

/** For the tests: how many components are listening to Chat's draft. */
export function draftListeners(): number {
  return chatDraft.listeners();
}
