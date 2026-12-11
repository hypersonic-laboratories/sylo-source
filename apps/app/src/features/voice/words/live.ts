/**
 * A signed-in build's custom words: the person's list, read and changed over the chat's own connection (client protocol, rules 538 to 545).
 * Your Sylo keeps it, sealed, and carries it in its profile; this turns what the chat's session reads into what the screen draws, and
 * carries each save. It opens no connection and keeps nothing on the device.
 *
 *   const words = new LiveWords();
 *   words.link(chat);        // for as long as that chat is the session's
 *
 * WHAT IT WILL NOT DO
 * - Show a list as kept that your Sylo hasn't shown: a saved list is drawn at once and marked `waiting`, and goes on being sent (the
 *   session keeps it and sends it again after each sync) until the profile shows it.
 * - Take a change where custom words don't exist: a Sylo from before them has none to change, and an unread list is nothing to edit.
 */
import type { CustomWord } from "@sylo/protocol/client/voice";

import type { ChatSnapshot, ChatStore } from "@/core/chat/store";

import { sameWords } from "./model";
import type { WordsSource, WordsState, WordsStatus } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type WordsLink = Pick<ChatStore, "words" | "setWords" | "takesVoice" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen" | "status" | "profile">;
};

/** Lost, and not just between a restart's quick reconnects. */
function isOffline(snapshot: Pick<ChatSnapshot, "isOpen" | "status">): boolean {
  if (snapshot.isOpen) return false;
  const status = snapshot.status;
  switch (status.kind) {
    case "no_credentials":
    case "wrong_protocol":
      return true;
    case "retrying":
      return status.attempt >= 2;
    case "connecting":
      return status.attempt >= 3;
    default:
      return false;
  }
}

const NONE: readonly CustomWord[] = [];
const LOADING: WordsState = { status: "loading", words: NONE, waiting: false, editable: false };

export class LiveWords implements WordsSource {
  readonly #listeners = new Set<() => void>();
  #chat: WordsLink | undefined;
  #unwatch: (() => void) | undefined;
  /** The list last saved here, until the profile shows it. */
  #pending: readonly CustomWord[] | undefined;
  #state: WordsState = LOADING;

  link(chat: WordsLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#chat = chat;
    this.#unwatch = chat.subscribe(() => this.#update());
    this.#update();
  }

  unlink(chat?: WordsLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unwatch?.();
    this.#unwatch = undefined;
    this.#chat = undefined;
    this.#pending = undefined;
    this.#update();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): WordsState => this.#state;

  readonly save = (words: readonly CustomWord[]): boolean => {
    const chat = this.#chat;
    if (chat === undefined || !this.#state.editable) return false;
    if (!chat.setWords(words)) return false;
    this.#pending = words;
    this.#update();
    return true;
  };

  #update(): void {
    const next = this.#compute();
    const was = this.#state;
    if (was.status === next.status && was.waiting === next.waiting && was.editable === next.editable && was.words === next.words) return;
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }

  #compute(): WordsState {
    const chat = this.#chat;
    if (chat === undefined) return LOADING;
    const snapshot = chat.getSnapshot();
    const told = chat.words;
    if (this.#pending !== undefined && sameWords(this.#pending, told)) this.#pending = undefined;
    const known = snapshot.profile !== undefined;
    const offline = isOffline(snapshot);
    const status: WordsStatus = snapshot.isOpen && !chat.takesVoice ? "older" : !known ? (offline ? "offline" : "loading") : offline ? "offline" : "ready";
    if (status === "older" || status === "loading") return { status, words: NONE, waiting: false, editable: false };
    if (!known) return { status, words: NONE, waiting: false, editable: false };
    // the same array while nothing changed, so a screen reading it doesn't redraw
    const words = this.#pending ?? this.#same(told);
    return { status, words, waiting: this.#pending !== undefined, editable: true };
  }

  #last: readonly CustomWord[] = NONE;
  #same(told: readonly CustomWord[]): readonly CustomWord[] {
    if (!sameWords(this.#last, told)) this.#last = told;
    return this.#last;
  }
}

export const liveWords = new LiveWords();
